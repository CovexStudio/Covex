// grokbot3 CC-14 claim (owner t99u): the pure parts of the Claim page and claimed sites.
import { describe, expect, it } from 'vitest';
import { addressOfXonly, ctorArgsFrom, ctorValuesFromRecord, decodeState, namedKeys, p2shAddressOf, parseClaimInput, scriptHashOf, siteModel, xonlyOfAddress } from '../claimModel.js';

const G = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const DS = 'kaspa:ppqcxzsnjr5chyzq5fvu9sm692kc4lx6dt597ahe6a3u89ae7rq3wzjp6an27';
const DS_HASH = '41830a1390e98b9040a259c2c37a2aad8afcda6ae85f76f9d763c397b9f0c117';

describe('claim input', () => {
  it('reads a covenant address, a wallet address, a txid and junk', () => {
    expect(parseClaimInput(DS)).toMatchObject({ kind: 'address', hash: DS_HASH });
    expect(parseClaimInput(addressOfXonly(G)).kind).toBe('wallet');
    expect(parseClaimInput('ab'.repeat(32)).kind).toBe('hex64');
    expect(parseClaimInput(`${'ab'.repeat(32)}:1`)).toMatchObject({ kind: 'outpoint', index: 1 });
    expect(parseClaimInput('').kind).toBe('empty');
    expect(parseClaimInput('hello').kind).toBe('bad');
  });
  it('round trips a P2SH address and an x-only wallet key', () => {
    expect(p2shAddressOf(DS_HASH)).toBe(DS);
    expect(xonlyOfAddress(addressOfXonly(G))).toBe(G);
  });
});

describe('script reading', () => {
  const script = `20${G}ac20${'00'.repeat(32)}`;
  it('names only 32 byte pushes that are curve points', () => {
    expect(namedKeys(script).map((k) => k.xonly_hex)).toEqual([G]);
  });
  it('hashes a redeem script to its P2SH', () => {
    expect(scriptHashOf(script)).toMatch(/^[0-9a-f]{64}$/);
  });
  it('decodes state pushes at the compiled span', () => {
    // 0x08 + 8 byte little endian 600, then a 32 byte key
    const st = `08${'5802000000000000'}20${G}`;
    const redeem = `00${st}ac`;
    const out = decodeState(redeem, { offset: 1, len: st.length / 2 }, [{ name: 'interval', type: 'int' }, { name: 'holder_pk', type: 'byte[32]' }]);
    expect(out).toEqual({ interval: '600', holder_pk: G });
  });
});

describe('constructor values', () => {
  const params = [{ name: 'init_interval', type: 'int' }, { name: 'init_holder_pk', type: 'byte[32]' }];
  it('builds silverc args and refuses a missing value', () => {
    const a = ctorArgsFrom(params, { init_interval: '600', init_holder_pk: G });
    expect(a[0]).toMatchObject({ kind: 'int', data: 600 });
    expect(a[1].kind).toBe('bytes');
    expect(() => ctorArgsFrom(params, { init_interval: '600' })).toThrow(/needs a value/);
  });
  it('fills values from a chain record keyed by state field names', () => {
    expect(ctorValuesFromRecord(params, { interval: 600, holder_pk: G })).toEqual({ init_interval: '600', init_holder_pk: G });
  });
});

describe('site model', () => {
  it('turns entries into actions and state into readouts, with the claimer labels', () => {
    const spec = { fields: [{ name: 'interval', type: 'int' }], entries: [{ name: 'check_in', params: [{ type: 'sig', name: 's' }, { type: 'int', name: 'new_interval' }], who: 'the holder', signer_keys: ['holder_pk'] }, { name: 'trigger', params: [], keyless: true }] };
    const m = siteModel({ spec, claim: { site: { entry_labels: { trigger: 'Pay the heir' }, hidden_entries: ['check_in'] } }, state: { interval: '600' } });
    expect(m.readouts).toEqual([expect.objectContaining({ label: 'Interval', value: '600' })]);
    expect(m.actions.map((a) => [a.label, a.hidden])).toEqual([['Check in', true], ['Pay the heir', false]]);
    expect(m.actions[0].args.map((a) => a.control)).toEqual(['sig', 'int']);
  });
});
