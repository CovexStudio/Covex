import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { puckConfig } from '../puckConfig.jsx';
import { opcodeKit } from '../studioOpcodeKit.js';

vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({ address: '', sendPayment: vi.fn(), buildUri: vi.fn() }),
  getCurrentNetwork: () => 'mainnet',
  NETWORK_LABELS: { mainnet: 'Mainnet' },
}));

const { creatorActionRoute, creatorHtmlForLive, safeCreatorBackdrop, indexedDepositTarget, creatorTransferReview, studioSpendTarget, creatorSpendReview } = await import('../../pages/CovenantInteractive.jsx');

function handlers(node, found = []) {
  if (!node || typeof node !== 'object') return found;
  if (Array.isArray(node)) {
    node.forEach((child) => handlers(child, found));
    return found;
  }
  if (typeof node.props?.onClick === 'function') found.push(node.props.onClick);
  handlers(node.props?.children, found);
  return found;
}

describe('creator page money intents', () => {
  it('routes redeem actions away from the deposit path and rejects unknown actions', () => {
    for (const action of ['spend', 'claim', 'refund', 'reveal', 'owner', 'heir', 'cooperative_close', 'outcome_a', 'outcome_b', 'refresh', 'pay', 'pay_a', 'pay_b', 'now', 'after', 'concede', 'settle']) {
      expect(creatorActionRoute(action)).toBe('recover');
    }
    expect(creatorActionRoute('outcome')).toBe('interact'); // old claim/refund pages used this ambiguous action
    expect(creatorActionRoute('interact')).toBe('interact');
    for (const action of ['stake', 'deposit']) expect(creatorActionRoute(action)).toBe('deposit');
    expect(creatorActionRoute('script_witness')).toBe('script');
    for (const action of ['', 'transfer', null, undefined]) expect(creatorActionRoute(action)).toBe('unsupported');
  });

  it('two-path claim and refund buttons post distinct redeem intents', () => {
    const block = puckConfig.components.DualPathCTA;
    const tree = block.render({ ...block.defaultProps, puck: { metadata: { live: {} } } });
    const clicks = handlers(tree);
    expect(clicks).toHaveLength(2);
    const sent = [];
    const previous = globalThis.window;
    globalThis.window = { parent: { postMessage: (message) => sent.push(message) } };
    try {
      clicks.forEach((click) => click({ preventDefault() {} }));
    } finally {
      if (previous === undefined) delete globalThis.window;
      else globalThis.window = previous;
    }
    expect(sent.map((message) => message.action)).toEqual(['claim', 'refund']);
    expect(sent.every((message) => creatorActionRoute(message.action) === 'recover')).toBe(true);
  });

  it('opens the one spend named by an opcode chip when ticket buying is closed', () => {
    const kit = opcodeKit({
      redeem_script_hex: `20${'11'.repeat(32)}ac`,
      redeem_kind: 'singlesig',
    });
    const live = { opcodeKit: kit, buy_actions_enabled: false };
    const chips = puckConfig.components.OpcodeChipBar.render({ puck: { metadata: { live } } });
    const html = renderToStaticMarkup(chips);
    expect(html).toContain('data-opcode-chip="button"');
    expect(html).toContain('>OpCheckSig<');
    expect(html).not.toContain('Push(32)');
    const bar = puckConfig.components.OpcodeActionBar.render({
      heading: 'Spends this script records',
      emptyText: 'none',
      puck: { metadata: { live } },
    });
    const barHtml = renderToStaticMarkup(bar);
    expect(barHtml).toContain('Review in your wallet');
    expect(barHtml).toContain('OpCheckSig');
    expect(barHtml).toContain('A single committed key must sign');
    const sent = [];
    const previous = globalThis.window;
    globalThis.window = { parent: { postMessage: (message) => sent.push(message) } };
    try {
      handlers(chips).forEach((click) => click({ preventDefault() {} }));
      handlers(bar).forEach((click) => click({ preventDefault() {} }));
    } finally {
      if (previous === undefined) delete globalThis.window;
      else globalThis.window = previous;
    }
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((message) => message.action === 'spend')).toBe(true);
    expect(sent.every((message) => creatorActionRoute(message.action) === 'recover')).toBe(true);
  });

  it('keeps a deposit button silent when ticket buying is closed', () => {
    const block = puckConfig.components.StakeCTA;
    const tree = block.render({
      ...block.defaultProps,
      action: 'deposit',
      amount: '1',
      puck: { metadata: { live: { buy_actions_enabled: false } } },
    });
    const sent = [];
    const previous = globalThis.window;
    globalThis.window = { parent: { postMessage: (message) => sent.push(message) } };
    try {
      handlers(tree).forEach((click) => click({ preventDefault() {} }));
    } finally {
      if (previous === undefined) delete globalThis.window;
      else globalThis.window = previous;
    }
    expect(sent).toEqual([]);
  });

  it('keeps Yes and No closed when the page has no ticket flag', () => {
    const block = puckConfig.components.DualPathCTA;
    const html = renderToStaticMarkup(block.render({
      claimLabel: 'Yes',
      refundLabel: 'No',
      puck: { metadata: { live: { status: 'Active' } } },
    }));
    expect(html).toContain('Yes');
    expect(html).toContain('No');
    expect(html).toContain('disabled');
    expect(html).toContain('New tickets stay closed. This button does not take a side.');
    expect(html).not.toContain('>Active<');
  });

  it('wires Above and Below as spend paths on a conditional outcome', () => {
    const block = puckConfig.components.DualPathCTA;
    const tree = block.render({
      claimLabel: 'Above',
      refundLabel: 'Below',
      puck: { metadata: { live: { redeem_kind: 'binary_oracle_select:309370', status: 'Active' } } },
    });
    const html = renderToStaticMarkup(tree);
    expect(html).toContain('Above');
    expect(html).toContain('Below');
    expect(html).not.toMatch(/\sdisabled[>=]/);
    const sent = [];
    const previous = globalThis.window;
    globalThis.window = { parent: { postMessage: (message) => sent.push(message) } };
    try {
      handlers(tree).forEach((click) => click({ preventDefault() {} }));
    } finally {
      if (previous === undefined) delete globalThis.window;
      else globalThis.window = previous;
    }
    expect(sent.map((message) => message.action)).toEqual(['claim', 'refund']);
    expect(sent.every((message) => creatorActionRoute(message.action) === 'recover')).toBe(true);
  });

  it('keeps a claim path available when the page has no ticket flag', () => {
    const block = puckConfig.components.DualPathCTA;
    const html = renderToStaticMarkup(block.render({
      claimLabel: 'Take the claim path',
      refundLabel: 'Take the refund path',
      puck: { metadata: { live: {} } },
    }));
    expect(html).toContain('Take the claim path');
    expect(html).not.toMatch(/<button[^>]*\sdisabled[\s=>]/);
  });

  it('keeps Yes and No on the page when ticket funding is closed', () => {
    const block = puckConfig.components.DualPathCTA;
    const html = renderToStaticMarkup(block.render({
      claimLabel: 'Yes',
      refundLabel: 'No',
      puck: { metadata: { live: { buy_actions_enabled: false, status: 'Awaiting resolution' } } },
    }));
    expect(html).toContain('Yes');
    expect(html).toContain('No');
    expect(html).toContain('Awaiting resolution');
    expect(html).toContain('disabled');
  });

  it('renders the wallet result on the website under Yes and No', () => {
    const block = puckConfig.components.DualPathCTA;
    const html = renderToStaticMarkup(block.render({
      claimLabel: 'Yes',
      refundLabel: 'No',
      puck: { metadata: { live: { buy_actions_enabled: true, action_note: 'Connect a Kaspa wallet first. The ticket refund key is the connected address.' } } },
    }));
    expect(html).toContain('Yes');
    expect(html).toContain('No');
    expect(html).toContain('Connect a Kaspa wallet first. The ticket refund key is the connected address.');
    expect(html).not.toMatch(/<button[^>]*\sdisabled[\s=>]/);
  });

  it('uses only the indexed lock for deposits, never creator market addresses', () => {
    const covenant = {
      tx_id: '1'.repeat(64), address: 'kaspa:indexed', script_hash: 'indexed-hash',
      custom_ui_config: { theme: { market: {
        yes_address: 'kaspa:creator-yes', no_address: 'kaspa:creator-no',
        yes_script_hash: 'creator-hash', no_script_hash: 'creator-no-hash',
      } } },
    };
    expect(indexedDepositTarget(covenant, 'yes')).toEqual({ dest: 'kaspa:indexed', scriptHash: 'indexed-hash' });
    expect(indexedDepositTarget(covenant, 'no')).toBeNull();
    expect(indexedDepositTarget({ ...covenant, address: '' }, 'yes')).toBeNull();
  });

  it('requires an exact, native review for custom code wallet transfers', () => {
    const recipient = `kaspa:${'q'.repeat(60)}`;
    const review = creatorTransferReview(recipient, 1.25, `kaspa:${'p'.repeat(60)}`);
    expect(review.sompi).toBe(125000000);
    expect(review.message).toContain('1.25000000 KAS');
    expect(review.message).toContain(recipient);
    expect(review.message).toContain('NOT the covenant');
    expect(creatorTransferReview('kaspa:short', 1, '')).toBeNull();
    expect(creatorTransferReview(recipient, Number.POSITIVE_INFINITY, '')).toBeNull();
    const source = readFileSync(new URL('../../pages/CovenantInteractive.jsx', import.meta.url), 'utf8');
    const handler = source.slice(source.indexOf('const handleStudioSend ='), source.indexOf('const handleStudioSpend ='));
    expect(handler.indexOf('window.confirm(review.message)')).toBeGreaterThan(-1);
    expect(handler.indexOf('window.confirm(review.message)')).toBeLessThan(handler.indexOf('sendKaspa(to, review.sompi)'));
  });

  it('binds custom code spends to this page and reviews the prepared output before signing', () => {
    const currentTx = 'a'.repeat(64);
    const unrelatedTx = 'b'.repeat(64);
    const recipient = `kaspa:${'q'.repeat(60)}`;
    const covenant = { tx_id: currentTx, redeem_script_hex: '20abcd' };
    expect(studioSpendTarget(covenant, currentTx)).toBe(currentTx);
    expect(studioSpendTarget(covenant, unrelatedTx)).toBeNull();
    expect(studioSpendTarget(covenant, unrelatedTx, [unrelatedTx])).toBe(unrelatedTx);
    expect(studioSpendTarget({ ...covenant, redeem_script_hex: '' }, currentTx)).toBeNull();
    const nextTx = 'c'.repeat(64);
    const reusable = {
      ...covenant,
      custom_ui_config: {
        theme: { live_lock: { tx_id: nextTx, redeem_script_hex: '51', redeem_kind: 'singlesig' } },
      },
    };
    expect(studioSpendTarget(reusable, nextTx)).toBe(nextTx);
    const plan = {
      input: { transaction_id: currentTx, index: 0, amount_sompi: '200000000' },
      redeem_hex: '20abcd', destination_addr: recipient,
      output_amount_sompi: '199990000', fee_sompi: '10000', branch: 'claim',
    };
    const review = creatorSpendReview(plan, covenant, currentTx, recipient);
    expect(review).toContain(`Source covenant: ${currentTx}`);
    expect(review).toContain('Branch: claim');
    expect(review).toContain('Amount to recipient: 1.99990000 KAS');
    expect(review).toContain(`Full recipient: ${recipient}`);
    expect(creatorSpendReview({ ...plan, input: { ...plan.input, transaction_id: unrelatedTx } }, covenant, currentTx, recipient)).toBeNull();
    expect(creatorSpendReview({ ...plan, input: { ...plan.input, index: 1 } }, covenant, currentTx, recipient)).toBeNull();
    expect(creatorSpendReview(plan, { ...covenant, checkedAmountSompi: '199999999' }, currentTx, recipient)).toBeNull();
    expect(creatorSpendReview({ ...plan, destination_addr: `kaspa:${'p'.repeat(60)}` }, covenant, currentTx, recipient)).toBeNull();
    expect(creatorSpendReview({ ...plan, output_amount_sompi: '199980000' }, covenant, currentTx, recipient)).toBeNull();
    const source = readFileSync(new URL('../../pages/CovenantInteractive.jsx', import.meta.url), 'utf8');
    const handler = source.slice(source.indexOf('const handleStudioSpend ='), source.indexOf('const routeCovenantIntent ='));
    expect(handler.indexOf('studioSpendTarget(covenant, d.deployTxId, followTx ? [followTx] : [])')).toBeGreaterThan(-1);
    expect(handler.indexOf('creatorSpendReview(prep.spend_plan')).toBeGreaterThan(-1);
    expect(handler.indexOf('window.confirm(review)')).toBe(-1);
    expect(handler.indexOf('Approve this spend in your wallet')).toBeGreaterThan(-1);
    expect(handler.indexOf('Approve this spend in your wallet')).toBeLessThan(handler.indexOf('signCovenantSpend(prep.spend_plan'));
    expect(handler.indexOf('describeMissingP2shUtxo')).toBeGreaterThan(-1);
    expect(handler.indexOf('pickSpendOutpoint')).toBeGreaterThan(-1);
    expect(handler.indexOf('outpoint_index')).toBeGreaterThan(-1);
    expect(handler.indexOf('prepareWalletWindow')).toBeLessThan(handler.indexOf('fetchAddressUtxos'));
  });

  it('public creator code resolves live tokens as the Studio preview does', () => {
    expect(creatorHtmlForLive('<h1>{{name}}</h1><p>{{total_locked}}</p>', {
      name: 'Vault', total_locked: '12 KAS',
    })).toBe('<h1>Vault</h1><p>12 KAS</p>');
  });

  it('uses the single Studio entry instead of exposing the legacy Fix template tab', () => {
    const source = readFileSync(new URL('../../pages/CovenantInteractive.jsx', import.meta.url), 'utf8');
    expect(source).not.toContain('data-tab-id="fix"');
    expect(source).toContain("tabParam === 'fix' && isCreator");
    expect(source).toContain('/studio`, { replace: true }');
  });
});

describe('creator background selectors', () => {
  const hostile = 'aurora"]{background:url(https://invalid.example/collect)}/*';

  it('ignores a stored page preset: the page reads its own tokens', () => {
    const html = renderToStaticMarkup(puckConfig.root.render({
      ...puckConfig.root.defaultProps, backgroundPreset: hostile, children: null,
    }));
    expect(html).not.toContain('data-bg=');
    expect(html).not.toContain('invalid.example');
    expect(html).toContain('--tok-bg:');
  });

  it('paints an uploaded page picture and ignores a linked one', () => {
    const linked = renderToStaticMarkup(puckConfig.root.render({
      ...puckConfig.root.defaultProps, backgroundImage: 'https://invalid.example/collect.png', children: null,
    }));
    expect(linked).not.toContain('invalid.example');
    const uploaded = renderToStaticMarkup(puckConfig.root.render({
      ...puckConfig.root.defaultProps, backgroundImage: 'data:image/png;base64,aaaa', children: null,
    }));
    expect(uploaded).toContain('data:image/png;base64,aaaa');
    expect(puckConfig.root.fields.backgroundImage).toBeTruthy();
    expect(puckConfig.root.fields.backgroundPreset).toBeUndefined();
  });

  it('ignores a stored section preset: a section reads the surface token', () => {
    const html = renderToStaticMarkup(puckConfig.components.SectionBackground.render({
      preset: hostile, rounded: 'yes', puck: { renderDropZone: () => null },
    }));
    expect(html).not.toContain('data-sec=');
    expect(html).not.toContain('invalid.example');
    expect(html).toContain('var(--tok-surface');
  });

  it('rejects remote CSS backgrounds but preserves a validated custom theme', () => {
    expect(safeCreatorBackdrop({ backdrop_css: 'url(https://invalid.example/collect)' })).toBe('');
    const valid = safeCreatorBackdrop({ preset: 'custom-code', accent: '#123456', base: '#101010', mood: 'vivid' });
    expect(valid).toContain('#123456');
    expect(valid).toContain('#101010');
    expect(valid).not.toContain('url(');
  });
});

it('requires a whole number of sompi before any creator transfer is displayed or approved', () => {
  const who = 'kaspa:' + 'q'.repeat(60);
  expect(creatorTransferReview(who, '0.00000001', who).message).toContain('0.00000001 KAS');
  expect(creatorTransferReview(who, '90071992.54740991', who).message).toContain('90071992.54740991 KAS');
  for (const bad of ['1e-8', '0.000000009', '0.000000010', '90071992.54740992', ['1'], 9e-9, true]) {
    expect(creatorTransferReview(who, bad, who)).toBeNull();
  }
});

describe('exact origin before resolving page spend sources', () => {
  const tx = 'ab'.repeat(32);
  const next = 'cd'.repeat(32);
  const row = {tx_id:tx,outpoint_index:7,redeem_script_hex:'51'};
  const linked = {...row,custom_ui_config:{theme:{live_lock:{tx_id:next,outpoint_index:3,redeem_script_hex:'52'}}}};

  it('confines the wire transaction hash to the validated source output', () => {
    expect(studioSpendTarget(row,tx+':7')).toBe(tx);
    expect(studioSpendTarget(row,tx)).toBe(tx);
    expect(studioSpendTarget(row,tx+':0')).toBeNull();
    expect(studioSpendTarget(row,tx+':07')).toBeNull();
    expect(studioSpendTarget({...row,tx_id:tx+':8'},tx+':7')).toBeNull();
    expect(studioSpendTarget({...row,network:'testnet'},tx+':7')).toBeNull();
  });

  it('checks a linked or followed lock independently without allowing its sibling', () => {
    expect(studioSpendTarget(linked,next+':3')).toBe(next);
    expect(studioSpendTarget(linked,next+':0')).toBeNull();
    expect(studioSpendTarget(row,next+':3',[next+':3'])).toBe(next);
    expect(studioSpendTarget(row,next+':4',[next+':3'])).toBeNull();
    expect(studioSpendTarget(row,next+':3',[next])).toBeNull();
  });
});
