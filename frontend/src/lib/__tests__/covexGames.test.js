import { encodeKaspaAddress } from '../multiparty/kaspaAddress.js';
import { hexToBytes } from '@noble/hashes/utils';
import { transactionIdFor } from '../../wallet/core/broadcast.js';

// The fixture plans use the same illustrative outpoint. Each independent game needs its own coin.
function withParent(plan, byte) {
  const copy = structuredClone(plan);
  copy.inputs[0].previous_outpoint.transaction_id = byte.repeat(32);
  return copy;
}

function accepted(init) {
  return { submitted: true, accepted: true, transactionId: transactionIdFor(JSON.parse(init.body)) };
}

// covexGames.test.js - rules mirror and the plan -> wallet -> broadcast -> observe path for
// Connect 4, checkers and the dead man's switch. The fixture is a
// set of real plans from the live POST /api/games/connect4/prepare-action (fake coin ids).
import { describe, it, expect, vi } from 'vitest';
import fx from './covexGames.fixture.json';
import {
  boardBytes, c4DropRow, c4LineAt, c4FindLine, checkersMoves, checkersJumpsFrom, mySide, statusText,
  actionBody, keylessBroadcastBody, joinFunding, runCovexAction, isCovexKind,
} from '../covexGames.js';

const G = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const H = 'c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5';

const addressG = encodeKaspaAddress(hexToBytes(G));
const addressH = encodeKaspaAddress(hexToBytes(H));

function checkersStart() {
  const b = new Array(64).fill(0);
  for (let r = 0; r < 8; r += 1) for (let c = 0; c < 8; c += 1) {
    if ((r + c) % 2 === 1) { if (r < 3) b[r * 8 + c] = 1; if (r > 4) b[r * 8 + c] = 3; }
  }
  return b;
}

describe('connect 4 rules', () => {
  it('drops to the lowest free cell and refuses a full column', () => {
    const b = new Array(42).fill(0);
    expect(c4DropRow(b, 3)).toBe(0);
    for (let r = 0; r < 6; r += 1) b[r * 7 + 3] = 1 + (r % 2);
    expect(c4DropRow(b, 3)).toBe(-1);
    expect(c4DropRow(b, 7)).toBe(-1);
  });
  it('finds lines in all four directions', () => {
    const h = new Array(42).fill(0); [0, 1, 2, 3].forEach((c) => { h[c] = 1; });
    expect(c4LineAt(h, 0, 2, 1)).toHaveLength(4);
    const v = new Array(42).fill(0); [0, 1, 2, 3].forEach((r) => { v[r * 7 + 5] = 2; });
    expect(c4FindLine(v)).toEqual(expect.arrayContaining([5, 12, 19, 26]));
    const d = new Array(42).fill(0); [0, 1, 2, 3].forEach((k) => { d[k * 7 + k] = 1; });
    expect(c4LineAt(d, 3, 3, 1)).toHaveLength(4);
    const a = new Array(42).fill(0); [0, 1, 2, 3].forEach((k) => { a[k * 7 + (6 - k)] = 2; });
    expect(c4LineAt(a, 1, 5, 2)).toHaveLength(4);
    expect(c4LineAt(a, 1, 5, 1)).toBeNull();
  });
  it('decodes the live board hex', () => {
    expect(boardBytes(fx.active_row.state.board, 42).every((x) => x === 0)).toBe(true);
  });
});

describe('checkers rules', () => {
  it('opens with seven steps for each side', () => {
    const b = checkersStart();
    expect(checkersMoves(b, 1)).toHaveLength(7);
    expect(checkersMoves(b, 2)).toHaveLength(7);
    expect(checkersMoves(b, 1).every((m) => m.kind === 'step')).toBe(true);
  });
  it('forces a capture and continues a chain only from chain_sq', () => {
    const b = new Array(64).fill(0);
    b[19] = 1; b[26] = 3; b[17] = 1; b[10] = 1;
    const m = checkersMoves(b, 1);
    expect(m).toEqual([{ from: 17, over: 26, to: 35, kind: 'jump' }, { from: 19, over: 26, to: 33, kind: 'jump' }]);
    expect(checkersMoves(b, 1, 19)).toEqual([{ from: 19, over: 26, to: 33, kind: 'jump' }]);
    expect(checkersMoves(b, 1, 10)).toEqual([]);
    expect(checkersJumpsFrom(b, 26)).toEqual([{ from: 26, over: 19, to: 12 }, { from: 26, over: 17, to: 8 }]);
  });
  it('kings move both ways', () => {
    const b = new Array(64).fill(0);
    b[36] = 4;
    expect(checkersMoves(b, 2).map((x) => x.to).sort((p, q) => p - q)).toEqual([27, 29, 43, 45]);
  });
});

describe('state text', () => {
  it('names the player to move and the viewer', () => {
    const st = fx.active_row.state;
    expect(mySide(st, G)).toBe(1);
    expect(mySide(st, H)).toBe(2);
    expect(statusText('connect4', st, G)).toBe('Player 1 (you) to move.');
    expect(statusText('connect4', { ...st, phase: 2, winner: 3 }, G)).toMatch(/Draw/);
    expect(statusText('dead_switch', { interval: 864000, checkins: 2 }, '')).toMatch(/864,000 DAA \(1 day\)/);
    expect(isCovexKind('checkers')).toBe(true);
    expect(isCovexKind('chess')).toBe(false);
  });
});

describe('transactions', () => {
  it('builds the prepare-action body from the listed row only', () => {
    expect(actionBody(fx.active_row, 'move', { col: 3 })).toEqual({
      action: 'move', covenant_id: '22'.repeat(32), coin_tx_id: '11'.repeat(32), coin_index: 0,
      coin_value_sompi: fx.active_row.current_coin.value_sompi, redeem_hex: fx.active_row.redeem_hex, params: { col: 3 },
    });
  });
  it.each([addressH, 'kaspa:q', undefined])('does not request a signature from a mismatched account (%s)', async address => {
    const fetcher = vi.fn(async () => ({ ok:true, status:200, json:async () => withParent(fx.move, '56') }));
    const sign = vi.fn();
    await expect(runCovexAction('connect4', fx.active_row, 'move', { col:3 }, {
      apiUrl: p => p, fetcher, signTransactionInputs:sign, walletXonly:G, address,
    })).rejects.toThrow(/account/);
    expect(sign).not.toHaveBeenCalled();
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/games/connect4/prepare-action']);
  });
  it('relays a keyless timeout with its relative lock and compute budget', () => {
    const body = keylessBroadcastBody(fx.timeout);
    const inp = body.transaction.inputs[0];
    expect(inp.sequence).toBe(36000);
    expect(inp.computeBudget).toBe(fx.timeout.inputs[0].compute_budget);
    expect(inp.signatureScript).toBe(fx.timeout.inputs[0].signature_script_hex);
    expect(body.transaction.version).toBe(1);
    expect(body.transaction.outputs[0].covenant).toEqual({ authorizingInput: 0, covenantId: '22'.repeat(32) });
    expect(() => keylessBroadcastBody(fx.move)).toThrow(/signature/);
  });
  it('picks joiner coins with the joiner key first and a standard change output', () => {
    const spk = `20${H}ac`;
    const u = (v, i) => ({ outpoint: { transactionId: 'ab'.repeat(32), index: i }, utxoEntry: { amount: String(v), scriptPublicKey: { scriptPublicKey: spk }, blockDaaScore: '5' } });
    const f = joinFunding([u(500000000, 0), u(2000000000, 1), { ...u(9e9, 2), utxoEntry: { amount: '9000000000', scriptPublicKey: { scriptPublicKey: '20ffac' } } }], { joinerXonly: H, address: addressH, addSompi: 1010000000 });
    expect(f.extraInputs).toHaveLength(1);
    expect(f.extraInputs[0].index).toBe(1);
    expect(f.extraInputs[0].utxo.scriptPublicKey).toBe(`0000${spk}`);
    expect(f.extraOutputs[0].value).toBe(String(2000000000 - 1010000000 - 2500000));
    expect(f.signExtra).toEqual([0]);
    expect(() => joinFunding([u(100, 0)], { joinerXonly: H, address: addressH, addSompi: 1010000000 })).toThrow(/enough/);
  });
  it('signs a move through the wallet, relays it and records the successor', async () => {
    const calls = [];
    const fetcher = vi.fn(async (url, init) => {
      calls.push([url, JSON.parse(init.body)]);
      if (url.includes('prepare-action')) return { ok: true, status: 200, json: async () => fx.move };
      if (url.includes('/covenant/broadcast')) return { ok: true, status: 200, json: async () => (accepted(init)) };
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });
    const sign = vi.fn(async (txJson, idx) => {
      expect(JSON.parse(txJson).version).toBe(1);
      expect(idx).toEqual([{ index: 0, sighashType: 1, p2sh: true }]); // audit W-05: the game coin is a script hash coin
      return { signatures: [{ index: 0, signatureHex: 'ee'.repeat(64) }] };
    });
    const out = await runCovexAction('connect4', fx.active_row, 'move', { col: 3 }, {
      apiUrl: (p) => `/api${p}`, fetcher, signTransactionInputs: sign, walletXonly: G, address: addressG,
    });
    expect(out.txId).toBe(transactionIdFor(calls[1][1]));
    expect(calls.map((c) => c[0])).toEqual([
      '/api/games/connect4/prepare-action', '/api/covenant/broadcast', `/api/events/templates/connect4/instances/${'22'.repeat(32)}/observe`,
    ]);
    const tx = calls[1][1].transaction;
    expect(tx.inputs[0].signatureScript).toContain('ee'.repeat(64));
    expect(tx.inputs[0].computeBudget).toBe(14);
    await expect(runCovexAction('connect4', fx.active_row, 'move', { col: 3 }, {
      apiUrl: p => '/api' + p, fetcher, signTransactionInputs: sign, walletXonly: G, address: addressG,
    })).rejects.toThrow(/already in use/);
    expect(calls.filter(([url]) => url.endsWith('/broadcast'))).toHaveLength(1);
    expect(calls[2][1]).toEqual({ tx_id: transactionIdFor(calls[1][1]), index: 0, redeem_hex: fx.move.successor.redeem_hex, value_sompi: fx.move.outputs[0].value_sompi });
  });
  it.each([addressH, 'kaspa:q', undefined])('does not request a signature from a mismatched account (%s)', async address => {
    const fetcher = vi.fn(async () => ({ ok:true, status:200, json:async () => withParent(fx.move, '56') }));
    const sign = vi.fn();
    await expect(runCovexAction('connect4', fx.active_row, 'move', { col:3 }, {
      apiUrl: p => p, fetcher, signTransactionInputs:sign, walletXonly:G, address,
    })).rejects.toThrow(/account/);
    expect(sign).not.toHaveBeenCalled();
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/games/connect4/prepare-action']);
  });
  it('relays a keyless timeout without the wallet', async () => {
    const fetcher = vi.fn(async (url, init) => ({ ok: true, status: 200, json: async () => (url.includes('prepare-action') ? withParent(fx.timeout, '33') : accepted(init)) }));
    const out = await runCovexAction('connect4', fx.active_row, 'timeout', {}, { apiUrl: (p) => p, fetcher });
    expect(out.txId).toBe(transactionIdFor(JSON.parse(fetcher.mock.calls[1][1].body)));
  });
  it('funds a join from the wallet and signs the funding input too', async () => {
    const spk = `20${H}ac`;
    const waiting = { ...fx.active_row, current_coin: { tx_id: '44'.repeat(32), index: 0, value_sompi: fx.create.genesis_value_sompi }, redeem_hex: fx.create.redeem_hex, state: fx.create.state };
    const fetcher = vi.fn(async (url, init) => ({ ok: true, status: 200, json: async () => (url.includes('prepare-action') ? withParent(fx.join, '44') : accepted(init)) }));
    let signed;
    const sign = vi.fn(async (txJson, idx) => { signed = { tx: JSON.parse(txJson), idx }; return { signatures: [{ index: 1, signatureHex: 'aa'.repeat(64) }] }; });
    const utxos = [{ outpoint: { transactionId: 'bc'.repeat(32), index: 2 }, utxoEntry: { amount: '3000000000', scriptPublicKey: { scriptPublicKey: spk }, blockDaaScore: '9' } }];
    await runCovexAction('connect4', waiting, 'join', { joiner_pk: H }, {
      apiUrl: (p) => p, fetcher, signTransactionInputs: sign, walletXonly: H, address: addressH, loadUtxos: async () => utxos,
    });
    expect(signed.idx).toEqual([1]);
    expect(signed.tx.inputs).toHaveLength(2);
    expect(signed.tx.outputs).toHaveLength(2);
    const body = JSON.parse(fetcher.mock.calls[1][1].body);
    expect(body.transaction.inputs[1].signatureScript).toBe(`41${'aa'.repeat(64)}01`);
    expect(body.source_addresses).toEqual(['', addressH]);
  });
});

describe('create', () => {
  it('builds the honest starting states the server lists', async () => {
    const { covexStartState, checkersStartHex, COVEX_FEE_VAULT_HASH } = await import('../covexGames.js');
    const c4 = covexStartState('connect4', { creator: G, stakeSompi: 1000000000 });
    expect(c4.state).toEqual(fx.create.state);
    expect(c4.valueSompi).toBe(fx.create.genesis_value_sompi);
    expect(checkersStartHex().match(/01/g)).toHaveLength(12);
    expect(covexStartState('checkers', { creator: G, stakeSompi: 1000000000, feeBps: 150 }).state.fee_vault).toBe(COVEX_FEE_VAULT_HASH);
    expect(covexStartState('connect4', { creator: G, stakeSompi: 1000000000, feeBps: 50 }).error).toMatch(/1% to 2%/);
    expect(covexStartState('connect4', { creator: G, stakeSompi: 100 }).error).toMatch(/10 KAS/);
    expect(covexStartState('dead_switch', { creator: G, heir: G, depositSompi: 2500000000 }).error).toMatch(/another key/);
    const sw = covexStartState('dead_switch', { creator: G, heir: H, depositSompi: 2500000000, intervalDaa: 864000 });
    expect(sw.state).toEqual({ fee_bps: 200, interval: 864000, checkins: 0, holder_pk: G, heir_pk: H, fee_vault: COVEX_FEE_VAULT_HASH });
  });
  it('createBody gives the three kinds a state body and the games route', async () => {
    const { createBody, groupTemplates, feeSentence } = await import('../covenantGames.js');
    const b = createBody('connect4', { feePercent: '1.5', amountKas: '12' }, { daa: 100, creator: G });
    expect(b.body.state.fee_bps).toBe(150);
    expect(b.body.state.stake).toBe(1200000000);
    expect(b.path).toBe('/games/connect4/prepare-create');
    expect(createBody('dead_switch', { amountKas: '25', heirPk: H, closeInDaa: '864000' }, { daa: 1, creator: G }).body.state.interval).toBe(864000);
    expect(createBody('checkers', { feePercent: '3', amountKas: '12' }, { daa: 1, creator: G }).error).toMatch(/1% to 2%/);
    const g = groupTemplates({ templates: [{ kind: 'connect4', title: 'Connect 4', fee: { default_bps: 200, min_bps: 0, max_bps: 5000 }, instances: { waiting: [], active: [] } }] });
    const c4 = g.find((x) => x.key === 'connect4');
    expect(c4.installed).toBe(true);
    expect(feeSentence(c4.fee)).toBe('Fee 2%. It stays in the covenant.');
  });
});
