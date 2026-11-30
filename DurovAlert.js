require('dotenv').config();
const { Telegraf }       = require('telegraf');
const WebSocket          = require('ws');
const axios              = require('axios');
const PersistentStorage  = require('./persistentStorage');
const { formatAction, linkPreviewOptions } = require('./actions');
const { getTonscanAddressbook, fetchNftNameFromUri, fetchNftUriFromChain } = require('./utils');

// ── Config ────────────────────────────────────────────────
const bot     = new Telegraf(process.env.BOT_TOKEN);
const storage = new PersistentStorage('transactions.json');

// Comma-separated raw addresses: old wallet, Telegram Wallet
const DUROV_WALLETS = (process.env.DUROV_WALLET || '')
  .split(',').map(s => s.trim()).filter(Boolean);
// Fixed names for Durov's own wallets, shown instead of address-book names
const WALLET_LABELS = {
  '0:D8CD999FB2B1B384E6CA254C3883375E23111A8B78C015B886286C31BF11E29D': 'Old Durov Wallet',
  '0:455024810CAEF5D106159C1A1C7DECC336F3BBC7198BAC97409CB13CC1C88C17': 'Durov Telegram Wallet',
};
const CHANNEL_ID   = process.env.CHANNEL_ID;
const ADMIN_ID     = 336163;
const API_KEY      = process.env.TONCENTER_API_KEY;
const API_URL      = process.env.TON_API_URL || 'https://toncenter.com/api/v3/actions';
const WS_URL       = 'wss://toncenter.com/api/streaming/v2/ws';

const POLL_INTERVAL    = 60_000;
const POLL_INTERVAL_FB = 30_000;

let tonscanAddressbook = {};
let ws = null;
let reconnectAttempts  = 0;
let reconnectTimer     = null;
let pingTimer          = null;
let pollTimer          = null;
let streaming          = false;
let pollingInFlight    = false;

// ── Rate Limiter (for REST requests) ──────────────────────
const rateLimiter = {
  lastTime: 0,
  async throttle() {
    const wait = 1000 - (Date.now() - this.lastTime);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    this.lastTime = Date.now();
  },
};

// ── NFT Info Cache ────────────────────────────────────────
const nftCache = {};

async function getNftInfo(nftAddress) {
  if (nftCache[nftAddress]) return nftCache[nftAddress];
  let name = null;
  let image = null;
  let uri = null;
  try {
    await rateLimiter.throttle();
    const { data } = await axios.get('https://toncenter.com/api/v3/nft/items', {
      params: { address: nftAddress },
      headers: { 'X-API-Key': API_KEY },
    });
    const meta = data?.metadata || {};
    // API may key metadata by raw or user-friendly form
    // The response also holds the collection's entry, so pick the item's own one
    const isItem = m => m?.token_info?.some(t => t?.type === 'nft_items');
    const entry = meta[nftAddress] || Object.values(meta).find(isItem);
    const ti = entry?.token_info?.find(t => t?.type === 'nft_items') || entry?.token_info?.[0];
    const content = data?.nft_items?.[0]?.content;
    // DNS / username NFTs have no name, only a domain
    name = ti?.name || ti?.extra?.domain || content?.domain || null;
    image = ti?.image || null;
    uri = content?.uri || null;
  } catch (e) {
    console.error(`NFT info error: ${e.message}`);
  }

  // Indexer has no metadata yet: read the name from the content JSON
  if (!name && uri) {
    try { name = await fetchNftNameFromUri(uri); }
    catch (e) { console.error(`NFT content error: ${e.message}`); }
  }

  // Fallback: the indexer gave no name and no URI (a fresh NFT, e.g. a gift
  // just withdrawn from Telegram). Read the URI from the chain itself.
  if (!name && !uri) {
    try {
      await rateLimiter.throttle();
      const chainUri = await fetchNftUriFromChain(nftAddress, API_KEY);
      if (chainUri) name = await fetchNftNameFromUri(chainUri);
    } catch (e) {
      console.error(`NFT chain content error: ${e.message}`);
    }
  }

  if (!name) return { name: null, image: null };
  const result = { name, image };
  nftCache[nftAddress] = result;
  return result;
}

// Collect addresses from action details that need metadata / address book
function collectActionAddresses(action) {
  const d = action?.details || {};
  const keys = [
    'asset', 'asset_in', 'asset_out', 'asset_1', 'asset_2',
    'nft_item', 'destination', 'receiver', 'new_owner', 'old_owner',
    'source', 'sender', 'pool', 'bidder', 'stake_holder', 'owner',
  ];
  const addrs = new Set();
  for (const k of keys) {
    if (typeof d[k] === 'string' && d[k]) addrs.add(d[k]);
  }
  return [...addrs];
}

async function fetchMetadataAndBook(addresses) {
  if (!addresses.length) return { metadata: {}, address_book: {} };

  const headers = { 'X-API-Key': API_KEY };
  // Toncenter expects repeated address= params (explode), not address[]=
  const qs = addresses.map(a => `address=${encodeURIComponent(a)}`).join('&');

  try {
    await rateLimiter.throttle();
    const [metaRes, bookRes] = await Promise.all([
      axios.get(`https://toncenter.com/api/v3/metadata?${qs}`, { headers }).catch(() => null),
      axios.get(`https://toncenter.com/api/v3/addressBook?${qs}`, { headers }).catch(() => null),
    ]);
    return {
      metadata:     metaRes?.data || {},
      address_book: bookRes?.data || {},
    };
  } catch (e) {
    console.error(`Metadata enrich error: ${e.message}`);
    return { metadata: {}, address_book: {} };
  }
}

async function enrichResponse(actions, fullResponse) {
  const metadata = { ...(fullResponse.metadata || {}) };
  const addressBook = { ...(fullResponse.address_book || {}) };

  const needed = new Set();
  for (const action of actions) {
    for (const addr of collectActionAddresses(action)) {
      const hasMeta = metadata[addr]?.is_indexed || metadata[addr]?.token_info;
      const hasBook = addressBook[addr];
      if (!hasMeta || !hasBook) needed.add(addr);
    }
  }

  if (!needed.size) {
    return { metadata, address_book: addressBook };
  }

  const extra = await fetchMetadataAndBook([...needed]);
  return {
    metadata:     { ...metadata, ...extra.metadata },
    address_book: { ...addressBook, ...extra.address_book },
  };
}

// ── Telegram Sender ───────────────────────────────────────
async function sendMessage(text) {
  const extra = { parse_mode: 'HTML', link_preview_options: linkPreviewOptions(text) };
  try {
    return await bot.telegram.sendMessage(CHANNEL_ID, text, extra);
  } catch (error) {
    if (error.message.includes('429')) {
      const sec = parseInt(error.message.match(/retry after (\d+)/)?.[1] || '35', 10);
      console.log(`Telegram rate-limit, waiting ${sec}s`);
      await new Promise(r => setTimeout(r, sec * 1000));
      return await bot.telegram.sendMessage(CHANNEL_ID, text, extra);
    }
    console.error(`Telegram send error: ${error.message}`);
    return null;
  }
}

// ── Late NFT Name Fix ─────────────────────────────────────
// An alert goes out at once, even when the NFT name is unknown ("Item").
// The bot then asks for the name again and edits the message.
const NAME_FIX_DELAYS = [3, 10, 30, 90, 300, 900, 3600].map(s => s * 1000);

function formatConfig(extra = {}) {
  return {
    durovWallets: DUROV_WALLETS,
    walletLabels: WALLET_LABELS,
    tonscanAddressbook,
    getNftInfo,
    ...extra,
  };
}

function scheduleNameFix(job, attempt = 0) {
  const tag = job.action.trace_id.substring(0, 10);
  if (attempt >= NAME_FIX_DELAYS.length) {
    console.log(`NFT name still unknown, gave up [${tag}]`);
    return;
  }
  setTimeout(async () => {
    let done = false;
    try { done = await fixNftName(job); }
    catch (e) { console.error(`NFT name fix error [${tag}]: ${e.message}`); }
    if (!done) scheduleNameFix(job, attempt + 1);
  }, NAME_FIX_DELAYS[attempt]);
}

// Returns true when every NFT name in the message is resolved
async function fixNftName(job) {
  const extra = await fetchMetadataAndBook(job.nfts);
  const fullResponse = {
    metadata:     { ...job.fullResponse.metadata,     ...extra.metadata },
    address_book: { ...job.fullResponse.address_book, ...extra.address_book },
  };

  const unresolvedNfts = [];
  const text = await formatAction(job.action, fullResponse, formatConfig({ unresolvedNfts }));
  if (typeof text !== 'string') return true;

  if (text !== job.text) {
    await bot.telegram.editMessageText(CHANNEL_ID, job.messageId, undefined, text, {
      parse_mode: 'HTML',
      link_preview_options: linkPreviewOptions(text),
    });
    job.text = text;
    console.log(`NFT name fixed [${job.action.trace_id.substring(0, 10)}]`);
  }
  return unresolvedNfts.length === 0;
}

// ── Dedup Keys ────────────────────────────────────────────
// One trace holds several actions (e.g. call_contract + nft_transfer),
// so each action is deduped on its own key, not on trace_id
function actionKey(action) {
  return `a:${action.action_id || `${action.trace_id}:${action.type}`}`;
}

// Bare trace_id entries were written before per-action dedup
function isProcessed(action) {
  return storage.hasProcessedTx(actionKey(action))
    || storage.hasProcessedTx(action.trace_id);
}

// ── Process One Action ────────────────────────────────────
async function processAction(action, fullResponse) {
  const id = action.trace_id;
  // Claim immediately to close the WS/poll race window before format+send
  if (!id || isProcessed(action)) return;
  storage.markTxProcessed(actionKey(action));

  try {
    const unresolvedNfts = [];
    const message = await formatAction(action, fullResponse, formatConfig({ unresolvedNfts }));

    if (message && message.__unknown) {
      console.log(`Unknown action type: ${message.type} [${id.substring(0, 10)}]`);
      try {
        await bot.telegram.sendMessage(ADMIN_ID,
          `⚠️ Unknown action type: <code>${message.type}</code>\n` +
          `<a href="${message.txLink}">View on Tonscan</a>`,
          { parse_mode: 'HTML', disable_web_page_preview: true },
        );
      } catch (e) {
        console.error(`Admin notify error: ${e.message}`);
      }
    } else if (message) {
      console.log(`Sending: ${action.type} [${id.substring(0, 10)}]`);
      const sent = await sendMessage(message);
      if (sent?.message_id && unresolvedNfts.length) {
        scheduleNameFix({
          action, fullResponse, text: message,
          messageId: sent.message_id, nfts: [...new Set(unresolvedNfts)],
        });
      }
      await new Promise(r => setTimeout(r, 1000));
    }
  } catch (error) {
    console.error(`Action error (${id.substring(0, 10)}): ${error.message}`);
  }
}

// ── Polling ───────────────────────────────────────────────
async function fetchActions(wallet) {
  await rateLimiter.throttle();
  const { data } = await axios.get(API_URL, {
    params: { account: wallet, limit: 20, sort: 'desc' },
    headers: { 'X-API-Key': API_KEY },
  });
  return data;
}

// Mark a newly added wallet's history as processed so it is not posted
async function seedWallet(wallet) {
  try {
    const data = await fetchActions(wallet);
    const ids = (data?.actions || []).filter(a => a.trace_id).map(actionKey);
    storage.markTxsProcessed(ids);
    storage.markWalletSeeded(wallet);
    console.log(`[${ts()}] Seeded ${wallet.substring(0, 10)}: ${ids.length} old action(s) skipped`);
  } catch (e) {
    console.error(`Seed error (${wallet.substring(0, 10)}): ${e.message}`);
  }
}

async function pollTransactions() {
  if (pollingInFlight) return;
  pollingInFlight = true;

  try {
    for (const wallet of DUROV_WALLETS) {
      // Unseeded wallet would flood the channel with its history
      if (!storage.isWalletSeeded(wallet)) await seedWallet(wallet);
      else await pollWallet(wallet);
    }
  } finally {
    pollingInFlight = false;
  }
}

async function pollWallet(wallet) {
  try {
    const data = await fetchActions(wallet);

    if (!data?.actions?.length) return;

    const lastTime = storage.getLastProcessedTime();
    const fresh = data.actions
      .filter(a => a.start_utime > lastTime || !isProcessed(a))
      .sort((a, b) => a.start_utime - b.start_utime);

    if (!fresh.length) return;
    console.log(`Poll: ${fresh.length} new action(s)`);

    const fullResponse = await enrichResponse(fresh, {
      metadata:     data.metadata     || {},
      address_book: data.address_book || {},
    });

    for (const action of fresh) {
      await processAction(action, fullResponse);
    }

    const maxTime = Math.max(...fresh.map(a => a.start_utime));
    if (maxTime > storage.getLastProcessedTime()) {
      storage.setLastProcessedTime(maxTime);
    }
  } catch (error) {
    console.error(`Poll error (${wallet.substring(0, 10)}): ${error.message}`);
  }
}

function startPolling(interval) {
  stopPolling();
  pollTimer = setInterval(async () => {
    try { await pollTransactions(); }
    catch (e) { console.error(`Poll tick error: ${e.message}`); }
  }, interval);
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

// ── WebSocket Streaming ───────────────────────────────────
let wsLoggedOnce = false;

function connectStreaming() {
  if (ws) { try { ws.terminate(); } catch {} }

  ws = new WebSocket(`${WS_URL}?api_key=${API_KEY}`);

  ws.on('open', () => {
    reconnectAttempts = 0;
    streaming = true;

    // Slow backup poll while streaming — early claim prevents duplicates
    stopPolling();
    startPolling(POLL_INTERVAL);

    if (!wsLoggedOnce) {
      console.log(`[${ts()}] Stream connected, polling ${POLL_INTERVAL / 1000}s (backup)`);
      wsLoggedOnce = true;
    }

    ws.send(JSON.stringify({
      operation:             'subscribe',
      id:                    'durov-actions',
      addresses:             DUROV_WALLETS,
      types:                 ['actions'],
      min_finality:          'confirmed',
      include_address_book:  true,
      include_metadata:      true,
    }));

    pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ operation: 'ping', id: `p-${Date.now()}` }));
      }
    }, 15_000);
  });

  ws.on('message', async (raw) => {
    try {
      const event = JSON.parse(raw.toString());
      if (event.status) return;

      if (event.type === 'actions' && Array.isArray(event.actions)) {
        console.log(`[${ts()}] Stream: ${event.actions.length} action(s) [${event.finality}]`);

        const fullResponse = await enrichResponse(event.actions, {
          metadata:     event.metadata     || {},
          address_book: event.address_book || {},
        });

        for (const action of event.actions) {
          await processAction(action, fullResponse);
        }

        const maxTime = Math.max(
          ...event.actions.map(a => a.start_utime || 0),
          storage.getLastProcessedTime(),
        );
        if (maxTime > storage.getLastProcessedTime()) {
          storage.setLastProcessedTime(maxTime);
        }
      }
    } catch (error) {
      console.error(`WS message error: ${error.message}`);
    }
  });

  ws.on('close', () => {
    clearInterval(pingTimer);
    streaming = false;
    scheduleReconnect();
  });

  ws.on('error', () => {});
}

function scheduleReconnect() {
  if (reconnectTimer) clearTimeout(reconnectTimer);

  if (!streaming && !pollTimer) {
    startPolling(POLL_INTERVAL_FB);
    console.log(`[${ts()}] Streaming unavailable, polling every ${POLL_INTERVAL_FB / 1000}s`);
  }

  const delay = Math.min(1000 * Math.pow(2, reconnectAttempts), 60_000);
  reconnectAttempts++;

  reconnectTimer = setTimeout(async () => {
    try { await pollTransactions(); } catch {}
    connectStreaming();
  }, delay);
}

// ── Boot ──────────────────────────────────────────────────
function ts() { return new Date().toISOString(); }

async function startBot() {
  console.log(`[${ts()}] DurovAlert starting...`);
  for (const wallet of DUROV_WALLETS) {
    const label = WALLET_LABELS[wallet.toUpperCase()] || 'no label';
    console.log(`[${ts()}] Tracking ${wallet} (${label})`);
  }

  try {
    tonscanAddressbook = await getTonscanAddressbook();
  } catch (e) {
    console.error(`Addressbook load failed: ${e.message}`);
  }

  await pollTransactions();

  startPolling(POLL_INTERVAL_FB);
  console.log(`[${ts()}] Polling started (${POLL_INTERVAL_FB / 1000}s)`);

  connectStreaming();

  setInterval(async () => {
    try { tonscanAddressbook = await getTonscanAddressbook(); }
    catch (e) { console.error(`Addressbook refresh: ${e.message}`); }
  }, 5 * 60_000);

  console.log(`[${ts()}] DurovAlert running`);
}

startBot();
