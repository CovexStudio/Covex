import { afterEach, describe, expect, it, vi } from 'vitest';
import { claimChoices, handoffMatches, sameClaimTarget, selectClaimCoin } from '../selectClaimCoin.js';
import { challenge, lookupTarget, prove, resolveClaimInput } from '../claimApi.js';
import { ctorArgsFrom, kasOf, p2shAddressOf, parseClaimInput, scriptHashOf } from '../claimModel.js';

const tx = 'ab'.repeat(32);
const other = 'ef'.repeat(32);
const hash = scriptHashOf('51');
const address = p2shAddressOf(hash);
const point = { tx_id: tx, index: 1 };
const coin = { ...point, covenant_id: other, value_sompi: '9007199254740993' };
const second = { tx_id: tx, index: 0, covenant_id: tx, value_sompi: 1 };
const lookup = { ok: true, script_hash: hash, address, on_chain: true, coins: [second, coin], balance_sompi: '9007199254740994' };
const nonce = 'b266a175-2804-4c60-b12b-f688a3c8dbe0';
const message = 'covex-claim-output:' + hash + ':' + tx + ':1:' + nonce;

afterEach(() => vi.unstubAllGlobals());

describe('A claim identifies one unspent output', () => {
  it('displays the exact value and marks an unrepresentable read unknown', () => {
    expect(kasOf(1)).toBe('0.00000001 KAS');
    expect(kasOf(100000000n)).toBe('1 KAS');
    expect(kasOf('123000000')).toBe('1.23 KAS');
    expect(kasOf('9007199254740993')).toBe('90071992.54740993 KAS');
    expect(kasOf('18446744073709551615')).toBe('184467440737.09551615 KAS');
    expect(kasOf(0)).toBe('0 KAS');
    for (const n of [null, undefined, true, '', '2.1', -1, 9007199254740992, '18446744073709551616']) expect(kasOf(n)).toBe('Unknown');
  });
  it('refuses to round constructor integers before checking a source proof', () => {
    expect(() => ctorArgsFrom([{type:'int', name:'amount'}], { amount:'9007199254740993' })).toThrow(/exactly/);
  });
  it('does not turn a single index hit into consent when the address has several outputs', () => {
    const row = { address, outpoint: point };
    expect(claimChoices(lookup, row, false)).toEqual({ choices: [coin], initial: null });
    expect(claimChoices(lookup, row, true).initial).toEqual(coin);
    expect(() => claimChoices(lookup, { ...row, expectedId: tx }, true)).toThrow(/requested output/);
  });
  it('only carries matching metadata, the selected amount and the correct wallet across review', () => {
    const record = { tx_id: tx, index: 0, covenant_id: other };
    const selected = selectClaimCoin({ ...lookup, covex_record: record }, point);
    expect(selected.covex_record).toBe(null);
    const handoff = { address, script_hash: hash, coin: point, claimer_address: 'reviewer' };
    expect(handoffMatches(handoff, selected, 'reviewer')).toBe(true);
    expect(handoffMatches(handoff, selected, 'other')).toBe(false);
    expect(handoffMatches({ ...handoff, coin: second }, selected, 'reviewer')).toBe(false);
    const alternate = { ...selected, selected_coin: { ...coin, value_sompi: '9007199254740992' } };
    expect(sameClaimTarget(selected, alternate)).toBe(false);
    expect(sameClaimTarget(selected, { ...selected, claim: { claimer_address: 'other' } })).toBe(false);
    expect(sameClaimTarget(selected, { ...selected })).toBe(true);
  });
  it('allows the exact uint32 output range and no index overflow', () => {
    expect(parseClaimInput(tx + ':4294967295')).toMatchObject({ kind: 'outpoint', index: 4294967295 });
    expect(parseClaimInput(tx + ':4294967296').kind).toBe('bad');
  });
  it('keeps different outputs even at the same address', async () => {
    const rows = [second, coin].map(c => ({ covenant_id: c.covenant_id, current_coin: { ...c, address } }));
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ templates: [{ instances: { active: rows } }] })));
    expect((await resolveClaimInput(tx)).map(c => c.outpoint.index)).toEqual([0, 1]);
    expect(await resolveClaimInput(tx + ':1')).toMatchObject([{ address, outpoint: point }]);
  });
  it('cannot substitute the first event or an address-wide index for a pasted output', async () => {
    const f = vi.fn(async url => {
      if (url.includes('/events/')) return Response.json({ templates: [{ instances: { active: [
        { genesis_tx_id: tx, current_coin: { tx_id: other, index: 3, address: p2shAddressOf(tx) } },
      ] } }] });
      if (url.includes('/covenants/')) return Response.json({ covenant: { tx_id: tx + ':0', address: p2shAddressOf(tx) } });
      return Response.json({ outputs: [{ index: 0, script_public_key_address: p2shAddressOf(tx) }, { index: 1, script_public_key_address: address }] });
    });
    vi.stubGlobal('fetch', f);
    expect(await resolveClaimInput(tx + ':1')).toMatchObject([{ address, outpoint: point }]);
  });
  it('refuses ambiguity and uses only the selected covenant id', () => {
    expect(() => selectClaimCoin(lookup)).toThrow(/choose/i);
    const result = selectClaimCoin(lookup, point);
    expect(result).toMatchObject({ outpoint: point, selected_coin: coin, covenant_id: other });
    expect(() => selectClaimCoin(lookup, { ...point, index: 2 })).toThrow(/output/i);
    expect(selectClaimCoin({ ...lookup, coins: [coin], balance_sompi: coin.value_sompi })).toMatchObject({ outpoint: point });
    for (const bad of [{ ...coin, index: true }, { ...coin, tx_id: 'broken' }, { ...coin, index: -1 }, { ...coin, value_sompi: 9007199254740992 }, second]) {
      expect(() => selectClaimCoin({ ...lookup, coins: [second, bad] }, point)).toThrow();
    }
  });
  it('refuses inconsistent totals, a changed lock and a contradictory HTTP success', async () => {
    const outcomes = [
      Response.json({ ...lookup, balance_sompi: 1 }),
      Response.json({ ...lookup, script_hash: tx }),
      Response.json({ ...lookup, redeem_hex: '52' }),
      Response.json(lookup, { status: 503 }),
    ];
    vi.stubGlobal('fetch', vi.fn(async () => outcomes.shift()));
    for (let i = 0; i < 4; i++) await expect(lookupTarget(address)).rejects.toThrow();
  });
  it('requests the selected output and refuses unsigned legacy or conflicting prompts', async () => {
    const bad = ['covex-claim:' + hash + ':' + nonce, message.replace(':1:', ':0:'), message + ' ', message.replace(tx, other)];
    const f = vi.fn(async () => Response.json({ ok: true, message: bad.shift() || message, nonce }));
    vi.stubGlobal('fetch', f);
    for (let i = 0; i < 4; i++) await expect(challenge(hash, 'output', point)).rejects.toThrow(/challenge/i);
    await expect(challenge(hash, 'output', point)).resolves.toMatchObject({ nonce, message });
    expect(f.mock.calls.every(([url]) => url.endsWith('?purpose=output&tx_id=' + tx + '&index=1'))).toBe(true);
    await expect(challenge(hash, 'output', { ...point, index: '1' })).rejects.toThrow();
    expect(f).toHaveBeenCalledTimes(5);
  });
  it('preserves site challenges and refuses conflicting proof responses', async () => {
    const f = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, message: 'site', nonce }))
      .mockResolvedValueOnce(Response.json({ ok: true }, { status: 409 }));
    vi.stubGlobal('fetch', f);
    expect((await challenge(hash, 'site', tx)).message).toBe('site');
    expect(f.mock.calls[0][0]).toContain('?purpose=site&digest=' + tx);
    await expect(prove({ target: address, outpoint: point })).rejects.toThrow();
  });
});
