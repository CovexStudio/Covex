import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { p2shLockHex } from './kaspaScript.js';
import {
  BROADCAST_BINDING_REFUSAL,
  COIN_MOVED_REFUSAL,
  allowedEntrypoints,
  broadcastRoute,
  decodeRecordState,
  driveRecord,
  emptyStore,
  encodeArg,
  exportStore,
  importStore,
  layoutHash,
  nextStateHex,
  normalizeRecord,
  planMatchesCoin,
  presentationFor,
  presentationsAllowed,
  recordFromCompile,
} from './covenantDriver.js';

// Pinned silverc 1548bbdd442ae3bc, contract Counter(int start) { int count = start; entry bump(int by) },
// constructor start = 7. Portable artifact, schema_version 1.
const COUNTER_HEX = '6b0807000000000000006c760445d62dba8763757882599f69757800a069757551676a68';
const COUNTER_ABI = {
  schema_version: 1,
  compiler_version: '0.1.0',
  structs: {},
  contracts: {
    Counter: {
      source_path: 'sil/Counter.sil',
      runtime_state: { source: 'State', fields: [{ name: 'count', type: { kind: 'int' } }] },
      entries: { bump: { dispatch_tag: '45d62dba', params: [{ name: 'by', type: { kind: 'int' } }] } },
      compiled: { state_span: { offset: 1, len: 9 } },
    },
  },
};
const ID = 'cd'.repeat(32);
const TX = 'ab'.repeat(32);

function bytesOf(hex) {
  return Uint8Array.from(hex.match(/../g), (p) => Number.parseInt(p, 16));
}

function counter() {
  const made = recordFromCompile({ result: { script_hex: COUNTER_HEX, abi: COUNTER_ABI }, covenantId: ID });
  expect(made.ok).toBe(true);
  return made.record;
}

function liveCoin(record) {
  return {
    live: true,
    covenantId: ID,
    utxo: { txid: TX, index: 0, amountSompi: '100000000', scriptHex: p2shLockHex(bytesOf(record.redeemHex)) },
    revealedScript: record.redeemHex,
    amountSompi: '100000000',
    transactionId: '',
  };
}

describe('covenant driver', () => {
  it('takes the ABI and the layout from one compile', () => {
    const r = counter();
    expect(r.abi).toEqual([{ name: 'bump', tag: '45d62dba', args: [{ name: 'by', type: 'int' }], when: [] }]);
    expect(r.layout).toEqual([{ name: 'count', offset: 1, size: 8, type: 'int' }]);
    expect(r.layoutHash).toBe(layoutHash(r.layout));
    expect(r.engineTested).toBe(false);
  });

  it('marks only the probe redeem as engine-tested and never trusts the input', () => {
    expect(normalizeRecord({ redeemHex: '760481876f37876375516951676a68' }).record.engineTested).toBe(true);
    expect(normalizeRecord({ redeemHex: COUNTER_HEX, engineTested: true }).record.engineTested).toBe(false);
  });

  it('refuses a record that tries to open extra inputs or carry a transaction id', () => {
    expect(normalizeRecord({ redeemHex: COUNTER_HEX, extra_inputs: true }).ok).toBe(false);
    expect(normalizeRecord({ redeemHex: COUNTER_HEX, transactionId: TX }).ok).toBe(false);
  });

  it('refuses a layout that does not match the state bytes', () => {
    expect(normalizeRecord({ redeemHex: COUNTER_HEX, layout: [{ name: 'count', offset: 2, size: 8, type: 'int' }] }).ok).toBe(false);
    expect(normalizeRecord({ redeemHex: COUNTER_HEX, layout: [{ name: 'count', offset: 1, size: 8, type: 'int' }], layoutHash: '00'.repeat(32) }).ok).toBe(false);
  });

  it('decodes the state through the layout and labels it on-chain', () => {
    const r = counter();
    const d = decodeRecordState(r, r.redeemHex, 'on-chain');
    expect(d.layout).toBe(true);
    expect(d.values).toEqual([expect.objectContaining({ name: 'count', type: 'int', text: '7', source: 'on-chain' })]);
  });

  it('keeps an unknown script a terminal with hex state', () => {
    const r = normalizeRecord({ redeemHex: COUNTER_HEX }).record;
    const d = decodeRecordState(r, r.redeemHex);
    expect(d.layout).toBe(false);
    expect(d.stateHex).toBe('080700000000000000');
    expect(presentationFor({ presentation: 'board' }, r)).toBe('terminal');
    expect(presentationsAllowed({ records: [r] })).not.toContain('board');
  });

  it('lists every entrypoint when the script declares no gate, and says so', () => {
    const r = counter();
    const a = allowedEntrypoints(r, decodeRecordState(r, r.redeemHex));
    expect(a.gated).toBe(false);
    expect(a.entries.map((e) => e.name)).toEqual(['bump']);
  });

  it('shows only gated entrypoints that the state allows', () => {
    const r = normalizeRecord({
      redeemHex: COUNTER_HEX,
      layout: [{ name: 'count', offset: 1, size: 8, type: 'int' }],
      abi: [{ name: 'bump', args: [], when: [{ field: 'count', equals: '7' }] }, { name: 'close', args: [], when: [{ field: 'count', equals: '9' }] }],
    }).record;
    const a = allowedEntrypoints(r, decodeRecordState(r, r.redeemHex));
    expect(a.entries.map((e) => e.name)).toEqual(['bump']);
  });

  it('types arguments and refuses a signature from the page', () => {
    expect(encodeArg('int', '8')).toEqual({ ok: true, hex: '0800000000000000' });
    expect(encodeArg('int', 'x').ok).toBe(false);
    expect(encodeArg('sig', 'aa').ok).toBe(false);
  });

  it('builds the next state with the same push lengths', () => {
    const r = counter();
    const d = decodeRecordState(r, r.redeemHex);
    expect(nextStateHex(r, d, { count: '8' })).toEqual({ ok: true, hex: '080800000000000000' });
    expect(nextStateHex(r, d, { count: 'nine' }).ok).toBe(false);
  });

  it('hands an unsigned successor through handNextOutput and never signs or sends', () => {
    const r = counter();
    const coin = liveCoin(r);
    const out = driveRecord({ record: r, coin, nextHex: '080800000000000000', feeSompi: '20000' });
    expect(out.plan.built).toBe(true);
    expect(out.handoff.handed).toBe(true);
    expect(out.handoff.signed).toBe(false);
    expect(out.handoff.transactionId).toBe('');
    expect(out.broadcast).toBe(false);
    const tx = JSON.parse(out.handoff.request.txJsonString);
    expect(tx.inputs).toHaveLength(1);
    expect(tx.outputs[0].covenant).toEqual({ authorizingInput: 0, covenantId: ID });
    expect(broadcastRoute(out.handoff)).toEqual(expect.objectContaining({ ok: false, reason: BROADCAST_BINDING_REFUSAL, transactionId: '' }));
  });

  it('refuses a plan once the coin moved', () => {
    const r = counter();
    const coin = liveCoin(r);
    const out = driveRecord({ record: r, coin, nextHex: '080800000000000000', feeSompi: '20000' });
    const moved = { ...coin, utxo: { ...coin.utxo, txid: 'ef'.repeat(32) } };
    expect(planMatchesCoin(out.plan, moved)).toEqual({ ok: false, reason: COIN_MOVED_REFUSAL });
  });

  it('does not build for the known spent coin', () => {
    const r = counter();
    const coin = { ...liveCoin(r), covenantId: 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8', utxo: { ...liveCoin(r).utxo, txid: 'b33958b97a87128feb27231dfbf1650b3fdc8aaf5fa794121fa2f443768dde7f' } };
    const out = driveRecord({ record: { ...r, covenantId: '' }, coin, nextHex: '080800000000000000', feeSompi: '20000' });
    expect(out.handoff).toBe(null);
    expect(out.plan.built).toBe(false);
  });

  it('exports and imports the whole device store as one JSON file', () => {
    const store = emptyStore();
    store.sites[0].records.push(counter());
    const text = exportStore(store);
    const back = importStore(text);
    expect(back.ok).toBe(true);
    expect(back.store.sites[0].records[0].layoutHash).toBe(store.sites[0].records[0].layoutHash);
    expect(importStore('{').ok).toBe(false);
    expect(importStore(JSON.stringify({ kind: 'covex-sites', version: 1, sites: [{ records: [{ redeemHex: COUNTER_HEX, extra_inputs: true }] }] })).ok).toBe(false);
  });

  it('does not import a signer, the mux, or the cushion', () => {
    const src = readFileSync(fileURLToPath(new URL('./covenantDriver.js', import.meta.url)), 'utf8');
    expect(src).not.toMatch(/signPskt|schnorr|window\.kasware|muxFamily|cushionMarket|broadcastTransaction|fetch\(/);
    expect(src).not.toMatch(/extra_inputs:\s*true/);
  });
});
