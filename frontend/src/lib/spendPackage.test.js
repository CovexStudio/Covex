import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseSpendPackage, serializeSpendPackage, readJson, SPEND_PACKAGE_LIMIT } from './spendPackage.js';
import { example, exportProject, simulationKeys } from './logicProject.js';
import { buildProjectSpend, assembleSpend } from './logicSpend.js';
import { p2shAddressFromRedeem } from './studio/deadmanScript.js';

const record = {
  format: 'covex.spend.v1',
  network: 'mainnet',
  redeem_hex: '5253935587',
  txid: '12'.repeat(32),
  index: 7,
  covenant_id: null,
  sompi: '9999999999999999',
  source: 'OP_2 OP_3 OP_ADD OP_5 OP_EQUAL',
  language: 'script',
  script_hex: '5253935587',
  abi: { entries: [] },
  constructor_args: ['15', true],
  state: { turn: 2 },
  conditions: ['Demonstration only'],
  dependencies: ['Local execution'],
  software: { reader: '1' },
};
const lock = 'aa206411b99b89fbb5e97d1d6319f86561bc55856d02545548962fff82c7384c3c9887';
const parse = (edit) => parseSpendPackage({ ...record, ...edit });

describe('public spend reconstruction files', () => {
  it('keeps the published record example in sync with the reader and schema', () => {
    const schema = JSON.parse(readFileSync('../docs/spend.schema.json', 'utf8'));
    const guide = readFileSync('../docs/external-projects.md', 'utf8');
    const exampleText = guide.split('```json')[1].split('```')[0].trim();
    expect(parseSpendPackage(exampleText)).toEqual(schema.examples[0]);
    expect(parseSpendPackage(exampleText).script_public_key).toBe(lock);
  });
  it('reads integers and escaped strings without accepting ambiguous plan fields', () => {
    const plan = { inputs: [{ amount: '9007199254740993', index: 0 }], description: '"amount":9' };
    expect(readJson(JSON.stringify(plan))).toEqual(plan);
    for (const text of [
      '{"a":1,"a":2}',
      '{"items":[{"x":0,"\\u0078":1}]}',
      '[1e3]',
      '[1.1]',
      '[9007199254740993]',
      null,
    ])
      expect(() => readJson(text)).toThrow();
  });
  it('round-trips an externally generated record, retaining exact public metadata only', () => {
    const file = serializeSpendPackage(record);
    const parsed = parseSpendPackage(file);
    expect(parsed).toEqual({ ...record, script_public_key: lock });
    expect(JSON.parse(serializeSpendPackage(parsed))).toEqual(parsed);
    expect(parse({ covenant_id: 'aa'.repeat(32) }).covenant_id).toBe('aa'.repeat(32));
    expect(parseSpendPackage(serializeSpendPackage({ network: 'mainnet', redeem_hex: '51' }))).not.toHaveProperty(
      'index',
    );
  });
  it('recomputes the lock with the pinned Kaspa WebAssembly library offline', async () => {
    const { initSync, payToScriptHashScript } = await import('../../node_modules/@onekeyfe/kaspa-wasm/kaspa.js');
    initSync({ module: readFileSync('node_modules/@onekeyfe/kaspa-wasm/kaspa_bg.wasm.bin') });
    const key = payToScriptHashScript(record.redeem_hex);
    try {
      expect(key.version).toBe(0);
      expect(key.script).toBe(parse({}).script_public_key);
    } finally {
      key.free();
    }
  });
  it.each([
    { format: 'covex.spend.v2' },
    { network: 'testnet-12' },
    { txid: '00'.repeat(32) },
    { index: 2 ** 32 },
    { index: '4' },
    { covenant_id: 'aa' },
    { sompi: 2 },
    { sompi: '01' },
    { sompi: '2100000000000000001' },
    { redeem_hex: '4c' },
    { redeem_hex: '5' },
    { script_hex: '52' },
    { source: 'OP_0' },
    { script_public_key: '0000' + lock },
    { state: [] },
    { abi: false },
    { constructor_args: '[]' },
    { dependencies: [{}] },
  ])('rejects invalid public or inconsistent fields %#', (edit) => expect(() => parse(edit)).toThrow());
  it('rejects ambiguity, extreme nesting, huge records and malformed data without echoing values', () => {
    const file = JSON.stringify(record);
    for (const text of [
      file.replace('"index":7', '"\\u0069ndex":4,"index":7'),
      file.replace('"index":7', '"index":7.00000000000000001'),
      ' '.repeat(SPEND_PACKAGE_LIMIT + 1),
      '['.repeat(32) + file + ']'.repeat(32),
      '{"TRACE_ME"',
    ]) {
      expect(() => parseSpendPackage(text)).toThrow(/^(?!.*TRACE_ME).+/);
    }
    const { index, ...missing } = record;
    expect(index).toBe(7);
    expect(() => parseSpendPackage(missing)).toThrow(/index/);
  });
  it('refuses private assignments and nested sensitive fields on both paths', () => {
    for (const edit of [
      { source: '// api_key = hidden', language: 'argent' },
      { witness: [] },
      { state: { unlocking_args: [] } },
      { constructor_args: [{ preimage: 'hidden' }] },
      { abi: { nested: { signatureScript: 'hidden' } } },
      { state: JSON.parse('{"__proto__":{}}') },
      { software: { mnemonic: 'hidden' } },
      { signed_transaction: {} },
    ]) {
      expect(() => parse(edit)).toThrow();
      expect(() => serializeSpendPackage({ ...record, ...edit })).toThrow();
    }
  });
  it('reads historical public outpoints and never guesses a missing index', () => {
    const c = {
      tx_id: record.txid,
      network: 'mainnet',
      redeem_script_hex: record.redeem_hex,
      p2sh_address: p2shAddressFromRedeem(Buffer.from(record.redeem_hex, 'hex')),
      script_hash: lock.slice(4, -2),
    };
    const legacy = { covex_recovery_kit_version: 2, covenant: c };
    expect(parseSpendPackage(legacy)).toEqual({
      format: record.format,
      network: c.network,
      redeem_hex: record.redeem_hex,
      script_public_key: lock,
      funding_txid: record.txid,
    });
    expect(parseSpendPackage({ ...legacy, covenant: { ...c, tx_id: c.tx_id + ':3' } }).index).toBe(3);
    const cold = {
      kind: 'p2sh',
      network: 'mainnet',
      redeem_script_hex: record.redeem_hex,
      funding: { transactionId: record.txid, index: 7, amount: record.sompi },
    };
    expect(parseSpendPackage(cold)).toMatchObject({ txid: record.txid, index: 7, sompi: record.sompi });
    expect(() => parseSpendPackage({ ...cold, preimage_hex: 'hidden' })).toThrow(/offline/);
    for (const edit of [{ p2sh_address: 'other' }, { script_hash: '01'.repeat(32) }, { revealed_secret: 'hidden' }])
      expect(() => parseSpendPackage({ ...legacy, covenant: { ...c, ...edit } })).toThrow();
    expect(() => parseSpendPackage({ format: 'covex-covenant-recovery-v1', covenant_secret: 'hidden' })).toThrow();
  });
  it('rebuilds a historical Logic vault and independently assembles its threshold spend offline', () => {
    const project = example('vault', 'mainnet'),
      keys = simulationKeys();
    expect(() => parseSpendPackage(exportProject(project))).toThrow();
    project.actors.forEach((a) => (a.publicKey = keys.pub[a.id]));
    const file = exportProject(project),
      restored = parseSpendPackage(file);
    expect(() => parseSpendPackage(file.replace('Alice', 'Ali'))).toThrow();
    expect(() => parseSpendPackage(exportProject({ ...project, analysisOnly: true }))).toThrow();
    const publicFile = serializeSpendPackage({ ...restored, txid: record.txid, index: 7, sompi: '100000000' });
    const item = parseSpendPackage(publicFile);
    expect(item.conditions).toHaveLength(2);
    const coin = { txid: item.txid, index: item.index, scriptHex: item.script_public_key, amountSompi: item.sompi };
    const plan = buildProjectSpend({ project, network: item.network, branch: 0, coin, recipient: keys.pub.d });
    expect(() => assembleSpend(plan, { a: keys.sign('a', plan.digest) })).toThrow();
    expect(assembleSpend(plan, { a: keys.sign('a', plan.digest), b: keys.sign('b', plan.digest) }).check_only).toBe(
      true,
    );
    expect(publicFile).not.toContain('signatureScript');
  });
});
