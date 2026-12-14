const { formatAction, TEMPLATES } = require('./actions');

// ── Test Config ───────────────────────────────────────────
const WALLET = '0:D8CD999FB2B1B384E6CA254C3883375E23111A8B78C015B886286C31BF11E29D';
const OTHER  = '0:1111111111111111111111111111111111111111111111111111111111111111';
const ASSET  = '0:B113A994B5024A16719F69139328EB759596C38A25F59028B146FECDC3621DFE';
const NFT    = '0:E3A797299DC6163CF2000000000000000000000000000000000000000000ABCD';
const WALLET2 = '0:455024810CAEF5D106159C1A1C7DECC336F3BBC7198BAC97409CB13CC1C88C17';
const POOL   = '0:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

const mockMeta = {
  [ASSET]: {
    is_indexed: true,
    token_info: [{ name: 'Tether USD', symbol: 'USDT', extra: { decimals: '6' } }],
  },
  [NFT]: {
    is_indexed: true,
    token_info: [{ name: 'Durov #42', extra: { domain: 'durov.ton' } }],
  },
};

const mockBook = {
  [WALLET]: { user_friendly: 'UQDYzZmfsrGzhObKJUw4gzdeIxEai3jAFbiGKGwxv_HindnQ' },
  [OTHER]:  { user_friendly: 'EQAREREREREREREREREREREREREREREREREREREREREREdkj' },
  [ASSET]:  { user_friendly: 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_jON' },
  [NFT]:    { user_friendly: 'EQCD4nlym5xYWPPIAAAAAAAAAAAAAAAAAAAAAAAAAAAAq80' },
  [POOL]:   { user_friendly: 'EQCqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqIvz' },
};

const baseConfig = {
  durovWallets: [WALLET, WALLET2],
  tonscanAddressbook: {},
  getNftInfo: async () => ({ name: 'Test NFT #1', image: null }),
};

function makeAction(type, details, traceId) {
  return {
    trace_id: traceId || `test-${type}-${Date.now()}`,
    type,
    start_utime: Math.floor(Date.now() / 1000),
    details,
  };
}

function resp(meta, book) {
  return { metadata: meta || mockMeta, address_book: book || mockBook };
}

// ── Templates Existence ───────────────────────────────────
describe('TEMPLATES', () => {
  const expected = [
    'ton_transfer', 'jetton_transfer', 'jetton_mint', 'jetton_burn',
    'jetton_swap', 'nft_transfer', 'nft_mint', 'auction_bid',
    'change_dns', 'renew_dns', 'delete_dns',
    'stake_deposit', 'stake_withdrawal',
    'dex_deposit_liquidity', 'dex_withdraw_liquidity', 'default',
  ];

  test.each(expected)('has template for %s', (type) => {
    expect(TEMPLATES[type]).toBeDefined();
  });
});

// ── Outgoing Filter ──────────────────────────────────────
describe('Outgoing filter — only Durov-initiated actions pass', () => {

  test('ton_transfer: outgoing passes', async () => {
    const action = makeAction('ton_transfer', {
      source: WALLET, destination: OTHER,
      value: '1000000000', comment: null, encrypted: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('1 GRAM');
  });

  test('ton_transfer: incoming is skipped', async () => {
    const action = makeAction('ton_transfer', {
      source: OTHER, destination: WALLET,
      value: '1000000000', comment: null, encrypted: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeFalsy();
  });

  test('jetton_transfer: outgoing passes', async () => {
    const action = makeAction('jetton_transfer', {
      sender: WALLET, receiver: OTHER, asset: ASSET,
      amount: '1000000', comment: null, is_encrypted_comment: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('USDT');
  });

  test('jetton_transfer: incoming is skipped', async () => {
    const action = makeAction('jetton_transfer', {
      sender: OTHER, receiver: WALLET, asset: ASSET,
      amount: '1000000', comment: null, is_encrypted_comment: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeFalsy();
  });

  test('jetton_swap: outgoing passes', async () => {
    const action = makeAction('jetton_swap', {
      sender: WALLET, dex: 'stonfi',
      asset_in: null, asset_out: ASSET,
      dex_incoming_transfer: { amount: '5000000000' },
      dex_outgoing_transfer: { amount: '17500000' },
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('StonFi');
    expect(msg).toContain('GRAM');
    expect(msg).toContain('USDT');
  });

  test('jetton_swap: other sender is skipped', async () => {
    const action = makeAction('jetton_swap', {
      sender: OTHER, dex: 'dedust',
      asset_in: null, asset_out: ASSET,
      dex_incoming_transfer: { amount: '1000000000' },
      dex_outgoing_transfer: { amount: '3500000' },
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeFalsy();
  });

  test('nft_transfer: Durov sends passes', async () => {
    const action = makeAction('nft_transfer', {
      old_owner: WALLET, new_owner: OTHER, nft_item: NFT,
      is_purchase: false, comment: null, is_encrypted_comment: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('Sent');
  });

  test('nft_transfer: random incoming is skipped', async () => {
    const action = makeAction('nft_transfer', {
      old_owner: OTHER, new_owner: WALLET, nft_item: NFT,
      is_purchase: false, comment: null, is_encrypted_comment: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeFalsy();
  });

  test('nft_transfer: purchase by Durov passes', async () => {
    const action = makeAction('nft_transfer', {
      old_owner: OTHER, new_owner: WALLET, nft_item: NFT,
      is_purchase: true, price: '5000000000',
      comment: null, is_encrypted_comment: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('Buy');
    expect(msg).toContain('5 GRAM');
  });

  test('nft_transfer: sale by Durov passes', async () => {
    const action = makeAction('nft_transfer', {
      old_owner: WALLET, new_owner: OTHER, nft_item: NFT,
      is_purchase: true, price: '10000000000',
      comment: null, is_encrypted_comment: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('Sell');
    expect(msg).toContain('10 GRAM');
  });

  test('auction_bid: Durov bids passes', async () => {
    const action = makeAction('auction_bid', {
      bidder: WALLET, nft_item: NFT, amount: '7000000000000',
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('Bid');
    expect(msg).toContain('7 000 GRAM');
  });

  test('auction_bid: other bidder is skipped', async () => {
    const action = makeAction('auction_bid', {
      bidder: OTHER, nft_item: NFT, amount: '1000000000',
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeFalsy();
  });

  test('change_dns: Durov passes', async () => {
    const action = makeAction('change_dns', {
      source: WALLET, asset: NFT,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('Update');
    expect(msg).toContain('durov.ton');
  });

  test('change_dns: other source skipped', async () => {
    const action = makeAction('change_dns', { source: OTHER, asset: NFT });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeFalsy();
  });

  test('renew_dns: Durov passes', async () => {
    const action = makeAction('renew_dns', { source: WALLET, asset: NFT });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('Renew');
  });

  test('delete_dns: Durov passes', async () => {
    const action = makeAction('delete_dns', { source: WALLET, asset: NFT });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('Delete');
  });

  test('stake_deposit: Durov passes', async () => {
    const action = makeAction('stake_deposit', {
      stake_holder: WALLET, pool: POOL, provider: 'Tonstakers',
      amount: '50000000000000',
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('Stake');
    expect(msg).toContain('50 000 GRAM');
    expect(msg).not.toContain('via');
    expect(msg).not.toContain('Tonstakers');
  });

  test('stake_deposit: other holder skipped', async () => {
    const action = makeAction('stake_deposit', {
      stake_holder: OTHER, pool: POOL, provider: 'X', amount: '1000000000',
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeFalsy();
  });

  test('stake_withdrawal: Durov passes', async () => {
    const action = makeAction('stake_withdrawal', {
      stake_holder: WALLET, pool: POOL, provider: 'Tonstakers',
      amount: '25000000000000',
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('Unstake');
    expect(msg).not.toContain('via');
  });

  test('stake_withdrawal: liquid-stake dust rounds to whole GRAM', async () => {
    const action = makeAction('stake_withdrawal', {
      stake_holder: WALLET, pool: POOL, amount: '49999998508064',
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toContain('<b>50 000 GRAM</b>');
  });

  test('stake_deposit: real fraction is kept', async () => {
    const action = makeAction('stake_deposit', {
      stake_holder: WALLET, pool: POOL, amount: '12345500000000',
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toContain('12 345.5 GRAM');
  });

  test('jetton_burn: Durov passes', async () => {
    const action = makeAction('jetton_burn', {
      owner: WALLET, asset: ASSET, amount: '500000000',
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('Burn');
    expect(msg).toContain('500 USDT');
  });

  test('jetton_burn: other owner skipped', async () => {
    const action = makeAction('jetton_burn', {
      owner: OTHER, asset: ASSET, amount: '100000',
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeFalsy();
  });

  test('dex_deposit_liquidity: Durov passes', async () => {
    const action = makeAction('dex_deposit_liquidity', {
      sender: WALLET, dex: 'stonfi',
      asset_1: null, amount_1: '10000000000',
      asset_2: ASSET, amount_2: '35000000',
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('Add liquidity');
    expect(msg).toContain('10 GRAM');
    expect(msg).toContain('35 USDT');
    expect(msg).toContain('StonFi');
  });

  test('dex_withdraw_liquidity: Durov passes', async () => {
    const action = makeAction('dex_withdraw_liquidity', {
      sender: WALLET, dex: 'dedust',
      asset_1: null, amount_1: '5000000000',
      asset_2: ASSET, amount_2: '18000000',
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('Remove liquidity');
    expect(msg).toContain('DeDust');
  });

  test('dex_deposit_liquidity: other sender skipped', async () => {
    const action = makeAction('dex_deposit_liquidity', {
      sender: OTHER, dex: 'stonfi',
      asset_1: null, amount_1: '1000000000',
      asset_2: ASSET, amount_2: '3500000',
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeFalsy();
  });
});

// ── Ignored Types ─────────────────────────────────────────
describe('Ignored action types return null', () => {
  test('call_contract is ignored', async () => {
    const action = makeAction('call_contract', { source: WALLET });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeNull();
  });

  test('tick_tock is ignored', async () => {
    const action = makeAction('tick_tock', {});
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeNull();
  });
});

// ── Unknown Types → admin notification marker ────────────
describe('Unknown types return marker for admin notification', () => {
  test('unknown type returns __unknown marker', async () => {
    const action = makeAction('some_new_type', {});
    const result = await formatAction(action, resp(), baseConfig);
    expect(result).toBeTruthy();
    expect(result.__unknown).toBe(true);
    expect(result.type).toBe('some_new_type');
    expect(result.txLink).toContain('tonscan.org/tx/');
  });
});

// ── Comments ──────────────────────────────────────────────
describe('Comments and encrypted comments', () => {
  test('ton_transfer with plain comment', async () => {
    const action = makeAction('ton_transfer', {
      source: WALLET, destination: OTHER,
      value: '2000000000', comment: 'Hello Durov', encrypted: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toContain('Hello Durov');
  });

  test('ton_transfer with encrypted comment', async () => {
    const action = makeAction('ton_transfer', {
      source: WALLET, destination: OTHER,
      value: '2000000000', comment: 'secret', encrypted: true,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toContain('Encrypted');
  });

  test('jetton_transfer with comment', async () => {
    const action = makeAction('jetton_transfer', {
      sender: WALLET, receiver: OTHER, asset: ASSET,
      amount: '5000000', comment: 'Payment', is_encrypted_comment: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toContain('Payment');
  });
});

// ── Token Formatting ──────────────────────────────────────
describe('Token amount formatting', () => {
  test('USDT 6 decimals', async () => {
    const action = makeAction('jetton_transfer', {
      sender: WALLET, receiver: OTHER, asset: ASSET,
      amount: '1500000', comment: null, is_encrypted_comment: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toContain('1.5 USDT');
  });

  test('TON nano conversion in ton_transfer', async () => {
    const action = makeAction('ton_transfer', {
      source: WALLET, destination: OTHER,
      value: '500000000', comment: null, encrypted: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toContain('0.5 GRAM');
  });
});

// ── HTML Structure ────────────────────────────────────────
describe('Output is valid HTML for Telegram', () => {
  test('contains tonscan tx link', async () => {
    const action = makeAction('ton_transfer', {
      source: WALLET, destination: OTHER,
      value: '1000000000', comment: null, encrypted: false,
    });
    action.trace_id = 'abc123def';
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toContain('https://tonscan.org/tx/abc123def');
    expect(msg).toContain('<a href=');
    expect(msg).toContain('</a>');
  });

  test('contains address link for destination', async () => {
    const action = makeAction('ton_transfer', {
      source: WALLET, destination: OTHER,
      value: '1000000000', comment: null, encrypted: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toContain('https://tonscan.org/address/');
  });
});

// ── Edge Cases ────────────────────────────────────────────
describe('Edge cases', () => {
  test('ton_transfer with value=0 still works', async () => {
    const action = makeAction('ton_transfer', {
      source: WALLET, destination: OTHER,
      value: '0', comment: null, encrypted: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('0 GRAM');
  });

  test('missing metadata gracefully handled', async () => {
    const action = makeAction('jetton_transfer', {
      sender: WALLET, receiver: OTHER,
      asset: '0:UNKNOWN_ASSET', amount: '1000000000',
      comment: null, is_encrypted_comment: false,
    });
    const msg = await formatAction(action, resp({}, mockBook), baseConfig);
    expect(msg).toBeTruthy();
  });

  test('missing address_book gracefully handled', async () => {
    const action = makeAction('ton_transfer', {
      source: WALLET, destination: OTHER,
      value: '1000000000', comment: null, encrypted: false,
    });
    const msg = await formatAction(action, resp(mockMeta, {}), baseConfig);
    expect(msg).toBeTruthy();
  });

  test('jetton_mint has no wallet filter', async () => {
    const action = makeAction('jetton_mint', {
      asset: ASSET, amount: '1000000', receiver: OTHER,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
    expect(msg).toContain('Mint');
  });

  test('nft_mint to own wallet (airdrop) is skipped', async () => {
    const action = makeAction('nft_mint', { nft_item: OTHER, owner: WALLET });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeNull();
  });

  test('jetton_mint to own wallet (airdrop) is skipped', async () => {
    const action = makeAction('jetton_mint', {
      asset: ASSET, amount: '67000000000', receiver: WALLET,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeNull();
  });

  test('getNftInfo failure does not crash nft_transfer', async () => {
    const failConfig = {
      ...baseConfig,
      getNftInfo: async () => { throw new Error('API down'); },
    };
    const action = makeAction('nft_transfer', {
      old_owner: WALLET, new_owner: OTHER, nft_item: NFT,
      is_purchase: false, comment: null, is_encrypted_comment: false,
    });
    const msg = await formatAction(action, resp(), failConfig);
    expect(msg).toBeTruthy();
    // Falls back to the name from metadata
    expect(msg).toContain('Durov #42');
  });

  test('DNS NFT without a name shows its domain', async () => {
    const cfg = { ...baseConfig, getNftInfo: async () => ({ name: null }) };
    const meta = { [NFT]: { is_indexed: true, token_info: [{ type: 'nft_items', extra: { domain: 'tonnel.ton' } }] } };
    for (const [type, extra] of [
      ['nft_transfer', { old_owner: WALLET, new_owner: OTHER, is_purchase: false, comment: null, is_encrypted_comment: false }],
      ['nft_mint',     { owner: OTHER }],
      ['auction_bid',  { bidder: WALLET, amount: '1000000000' }],
    ]) {
      const msg = await formatAction(makeAction(type, { nft_item: NFT, ...extra }), resp({ ...mockMeta, ...meta }), cfg);
      expect(msg).toContain('tonnel.ton');
    }
  });
});

// ── Multiple Wallets ──────────────────────────────────────
describe('Multiple wallets', () => {
  test('outgoing from second wallet passes', async () => {
    const action = makeAction('ton_transfer', {
      source: WALLET2, destination: OTHER,
      value: '2000000000', comment: null, encrypted: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toContain('2 GRAM');
  });

  test('wallet match ignores address case', async () => {
    const action = makeAction('jetton_transfer', {
      sender: WALLET2.toLowerCase(), receiver: OTHER, asset: ASSET,
      amount: '1000000', comment: null, is_encrypted_comment: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
  });

  test('NFT bought by second wallet is a purchase', async () => {
    const action = makeAction('nft_transfer', {
      old_owner: OTHER, new_owner: WALLET2, nft_item: NFT,
      is_purchase: true, price: '5000000000',
      comment: null, is_encrypted_comment: false,
    });
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toContain('Buy');
  });

  test('incoming to second wallet is skipped', async () => {
    const action = makeAction('ton_transfer', {
      source: OTHER, destination: WALLET2,
      value: '1000000000', comment: null, encrypted: false,
    });
    expect(await formatAction(action, resp(), baseConfig)).toBeNull();
  });
});

// ── Wallet Labels ─────────────────────────────────────────
describe('Wallet labels', () => {
  const labelConfig = {
    ...baseConfig,
    walletLabels: { [WALLET]: 'Old Durov Wallet', [WALLET2]: 'Durov Telegram Wallet' },
    // Address book name must lose to own label
    tonscanAddressbook: { 'UQBFUCSBDK710QYVnBocfezDNvO7xxmLrJdAnLE8wciMF3Kc': { name: 'Pavel Durov 1' } },
  };
  const book = {
    ...mockBook,
    [WALLET2]: { user_friendly: 'UQBFUCSBDK710QYVnBocfezDNvO7xxmLrJdAnLE8wciMF3Kc', domain: 'durov.ton' },
  };

  test('transfer old → Telegram Wallet uses own label', async () => {
    const action = makeAction('ton_transfer', {
      source: WALLET, destination: WALLET2,
      value: '1000000000', comment: null, encrypted: false,
    });
    const msg = await formatAction(action, resp(mockMeta, book), labelConfig);
    expect(msg).toContain('Durov Telegram Wallet');
    expect(msg).not.toContain('Pavel Durov 1');
    expect(msg).not.toContain('durov.ton');
  });

  test('transfer Telegram Wallet → old uses own label', async () => {
    const action = makeAction('jetton_transfer', {
      sender: WALLET2, receiver: WALLET, asset: ASSET,
      amount: '1000000', comment: null, is_encrypted_comment: false,
    });
    const msg = await formatAction(action, resp(mockMeta, book), labelConfig);
    expect(msg).toContain('Old Durov Wallet');
  });
});

// ── Failed Actions ────────────────────────────────────────
describe('Failed actions', () => {
  test('failed nft_transfer is skipped', async () => {
    const action = makeAction('nft_transfer', {
      old_owner: WALLET, new_owner: OTHER, nft_item: NFT,
      is_purchase: false, comment: null, is_encrypted_comment: false,
    });
    action.success = false;
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeNull();
  });

  test('successful nft_transfer still posts', async () => {
    const action = makeAction('nft_transfer', {
      old_owner: WALLET, new_owner: OTHER, nft_item: NFT,
      is_purchase: false, comment: null, is_encrypted_comment: false,
    });
    action.success = true;
    const msg = await formatAction(action, resp(), baseConfig);
    expect(msg).toBeTruthy();
  });
});

// ── Telegram Gifts ────────────────────────────────────────
describe('Telegram gift link', () => {
  const { giftLink, linkPreviewOptions } = require('./actions');

  test.each([
    ['Chill Flame #93688', 'https://t.me/nft/ChillFlame-93688'],
    ['Plush Pepe #1',      'https://t.me/nft/PlushPepe-1'],
    ["Durov's Cap #777",   'https://t.me/nft/DurovsCap-777'],
    ['B-Day Candle #42',   'https://t.me/nft/BDayCandle-42'],
    ['Lollipop #9',        'https://t.me/nft/Lollipop-9'],
    ['Jack-in-the-Box #5', 'https://t.me/nft/JackInTheBox-5'],
    ['One Two Three #4',   'https://t.me/nft/OneTwoThree-4'],
  ])('%s → %s', (name, url) => {
    expect(giftLink(name)).toBe(url);
  });

  test.each([
    'Test NFT #1 extra', 'durov.ton', 'Item', 'chill flame #5',
    'Chill Flame', 'Chill Flame #', 'Chill Flame #12a', 'Chill  Flame #5',
    'One Two Three Four Five #4', 'Jack in the Box #5', '#5', 'Chill Flame#5', '',
  ])('%s is not a gift', (name) => {
    expect(giftLink(name)).toBeNull();
  });

  test('gift transfer gets a hidden link and a preview', async () => {
    const action = makeAction('nft_transfer', {
      old_owner: WALLET, new_owner: OTHER, nft_item: NFT,
      is_purchase: false, comment: null, is_encrypted_comment: false,
    });
    const cfg = { ...baseConfig, getNftInfo: async () => ({ name: 'Chill Flame #93688' }) };
    const msg = await formatAction(action, resp(), cfg);
    expect(msg.startsWith('<a href="https://t.me/nft/ChillFlame-93688">&#8203;</a>🖼')).toBe(true);
    expect(linkPreviewOptions(msg)).toEqual({
      url: 'https://t.me/nft/ChillFlame-93688', is_disabled: false, show_above_text: false,
    });
  });

  test('non-gift NFT keeps the preview off', async () => {
    const action = makeAction('nft_transfer', {
      old_owner: WALLET, new_owner: OTHER, nft_item: NFT,
      is_purchase: false, comment: null, is_encrypted_comment: false,
    });
    const cfg = { ...baseConfig, getNftInfo: async () => ({ name: 'durov.ton' }) };
    const msg = await formatAction(action, resp(), cfg);
    expect(msg.startsWith('🖼')).toBe(true);
    expect(linkPreviewOptions(msg)).toEqual({ is_disabled: true });
  });
});

// ── Unresolved NFT Name ───────────────────────────────────
describe('unresolved NFT name', () => {
  const transfer = () => makeAction('nft_transfer', {
    old_owner: WALLET, new_owner: OTHER, nft_item: NFT,
    is_purchase: false, comment: null, is_encrypted_comment: false,
  });

  test('API without a name falls back to metadata', async () => {
    const unresolvedNfts = [];
    const cfg = { ...baseConfig, unresolvedNfts, getNftInfo: async () => ({ name: null }) };
    const msg = await formatAction(transfer(), resp(), cfg);
    expect(msg).toContain('Durov #42');
    expect(unresolvedNfts).toEqual([]);
  });

  test('no name anywhere reports the NFT for a later edit', async () => {
    const unresolvedNfts = [];
    const cfg = { ...baseConfig, unresolvedNfts, getNftInfo: async () => ({ name: null }) };
    const msg = await formatAction(transfer(), resp({ [NFT]: { is_indexed: false } }), cfg);
    expect(msg).toContain('<b>Item</b>');
    expect(unresolvedNfts).toEqual([NFT]);
  });

  test('works without the unresolvedNfts list', async () => {
    const cfg = { ...baseConfig, getNftInfo: async () => ({ name: null }) };
    const msg = await formatAction(transfer(), resp({}), cfg);
    expect(msg).toContain('<b>Item</b>');
  });
});

describe('fetchNftNameFromUri', () => {
  const { fetchNftNameFromUri } = require('./utils');
  const http = (data) => ({ calls: [], get(url) { this.calls.push(url); return Promise.resolve({ data }); } });

  test('reads the name from the content JSON', async () => {
    const h = http({ name: ' Hoarse Horse #7166 ' });
    expect(await fetchNftNameFromUri('https://nft.fragment.com/gift/hoarsehorse-7166.json', h))
      .toBe('Hoarse Horse #7166');
  });

  test('maps ipfs:// to a gateway', async () => {
    const h = http({ name: 'X' });
    await fetchNftNameFromUri('ipfs://bafy/1.json', h);
    expect(h.calls[0]).toBe('https://ipfs.io/ipfs/bafy/1.json');
  });

  test.each([
    'http://example.com/a.json', 'https://127.0.0.1/a.json', 'https://[::1]/a.json',
    'https://localhost/a.json', 'not a url', '', null,
  ])('rejects %p without a request', async (uri) => {
    const h = http({ name: 'X' });
    expect(await fetchNftNameFromUri(uri, h)).toBeNull();
    expect(h.calls).toEqual([]);
  });

  test('returns null when the JSON has no name', async () => {
    expect(await fetchNftNameFromUri('https://example.com/a.json', http({}))).toBeNull();
  });
});

describe('fetchNftUriFromChain', () => {
  const { fetchNftUriFromChain } = require('./utils');
  const http = (data) => ({ calls: [], get(url, opts) { this.calls.push([url, opts]); return Promise.resolve({ data }); } });
  const nft = 'EQBqnP1fZzUj2a6cOhFqRe7_hlA53UQEt-8Urp3EzbtGvZzd';

  test('reads the off-chain URI from getTokenData', async () => {
    const h = http({ ok: true, result: { content: { type: 'offchain', data: 'https://nft.fragment.com/gift/hoarsehorse-9652.json' } } });
    expect(await fetchNftUriFromChain(nft, 'KEY', h)).toBe('https://nft.fragment.com/gift/hoarsehorse-9652.json');
    expect(h.calls[0][0]).toBe('https://toncenter.com/api/v2/getTokenData');
    expect(h.calls[0][1].params).toEqual({ address: nft });
    expect(h.calls[0][1].headers).toEqual({ 'X-API-Key': 'KEY' });
  });

  test('returns null for on-chain content or an error answer', async () => {
    expect(await fetchNftUriFromChain(nft, '', http({ ok: true, result: { content: { type: 'onchain', data: {} } } }))).toBeNull();
    expect(await fetchNftUriFromChain(nft, '', http({ ok: false, error: 'not found' }))).toBeNull();
  });
});
