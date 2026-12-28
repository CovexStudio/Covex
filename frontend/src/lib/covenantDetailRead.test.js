import { describe, expect, it } from 'vitest';
import { detailKas, readCovenantDetail, readStudioSettings, refreshedFunding } from './covenantDetailRead.js';
import { displayBalanceKas } from './covenantFunding.js';

const response = (status, data) => ({ status, ok: status === 200, json: async () => data });
const fixture = { tx_id: 'a'.repeat(64), funding_state: 'funded', current_balance_kas: 1.12345678 };

describe('covenant detail reads', () => {
  it('keeps the index response status for the public and Studio views', async () => {
    for (const status of [403, 404, 429, 500, 503]) {
      await expect(readCovenantDetail(response(status, {}))).rejects.toMatchObject({ httpStatus: status });
    }
    await expect(readCovenantDetail(response(200, { covenant: fixture }))).resolves.toEqual(fixture);
  });

  it('rejects malformed or partial successes as read failures', async () => {
    for (const payload of [null, {}, { covenant: {} }, { covenant: [] }, { covenant: null },
      { success: false, covenant: fixture }, { covenant: { tx_id: ' ' } }]) {
      await expect(readCovenantDetail(response(200, payload))).rejects.toThrow('incomplete');
    }
    await expect(readCovenantDetail(new Response('<html>'))).rejects.toThrow();
  });

  it('rejects a conflicting network or failure flag even with a complete record', async () => {
    for (const patch of [{network:'testnet'}, {error:'stale'}, {ok:false}, {success:false}]) {
      await expect(readCovenantDetail(response(200, {...patch,covenant:fixture}))).rejects.toThrow();
      await expect(readCovenantDetail(response(200, {covenant:{...fixture,...patch}}))).rejects.toThrow();
    }
    await expect(readCovenantDetail(response(200, {network:'mainnet-1',covenant:fixture}))).resolves.toEqual(fixture);
  });

  it('does not make a missing Studio configuration into a missing covenant', async () => {
    for (const result of [response(404, {}), response(503, {}), response(200, { success: false }),
      response(200, { success: true, config: [] }), response(200, { success: true })]) {
      await expect(readStudioSettings(result)).rejects.toThrow('settings');
      await expect(readStudioSettings(result)).rejects.not.toHaveProperty('httpStatus');
    }
    const empty = { success: true, config: {}, revision: 0 };
    await expect(readStudioSettings(response(200, empty))).resolves.toEqual(empty);
  });

  it('updates funding state and amount together while leaving page edits intact', () => {
    const previous = { funding_state: 'empty', current_balance_kas: 0, custom_ui_html: 'draft' };
    const merged = { ...previous, ...refreshedFunding({ ...fixture, custom_ui_html: 'old' }) };
    expect(merged.custom_ui_html).toBe('draft');
    expect(displayBalanceKas(merged)).toBe(1.12345678);
    expect(detailKas(displayBalanceKas(merged))).toBe('1.12345678');
    expect(detailKas(0.00000001)).toBe('0.00000001');
    expect(detailKas(null)).toBe('N/A');
    expect(displayBalanceKas({ ...merged, ...refreshedFunding({ funding_state: 'unverified' }) })).toBe(null);
  });
});

describe('indexed page origin and settings', () => {
  const tx = 'ab'.repeat(32);
  const row = {tx_id:tx+':7',network:'mainnet',address:'lock'};
  const legacy = {...row,tx_id:tx,outpoint_index:7};
  const get = async () => import('./covenantDetailRead.js');

  it('keeps a bare Studio link pinned to the original output during refresh', async () => {
    const { refreshStudioFunding } = await get();
    const current={...legacy,custom_ui_html:'draft',funding_state:'funded',current_balance_kas:1.12345678};
    for (const patch of [{outpoint_index:8},{tx_id:'8b'.repeat(32)},{network:'testnet'},{txid:'8b'.repeat(32)}]) {
      const stale=refreshStudioFunding(current,{...legacy,...patch,current_balance_kas:9.12},tx);
      expect(displayBalanceKas(stale)).toBeNull();
      expect(stale).toMatchObject({outpoint_index:7,studioStale:true,lastKnownKas:1.12345678,custom_ui_html:'draft'});
      expect(refreshStudioFunding(stale,null,tx)).toBe(stale);
      const recovered=refreshStudioFunding(stale,{...current,current_balance_kas:1.01},tx);
      expect(recovered.studioStale).toBe(false);
      expect(displayBalanceKas(recovered)).toBe(1.01);
    }
    expect(refreshStudioFunding(current,{...legacy,current_balance_kas:1.01},tx+':0').studioStale).toBe(true);
    expect(refreshStudioFunding(null,legacy,tx)).toBeNull();
    expect(refreshStudioFunding(current,{...legacy,current_balance_kas:1.01},tx))
      .toMatchObject({custom_ui_html:'draft',current_balance_kas:1.01});
  });

  it('keeps exact configuration reads isolated and permits a proven bare storage key', async () => {
    const { readIndexedStudioSettings } = await get();
    const seen = [];
    const read = async path => {
      seen.push(path);
      return path.endsWith('%3A7') ? {revision:0,config:{}} : {revision:3,config:{name:'Legacy'}};
    };
    expect((await readIndexedStudioSettings(row,tx+':7',read)).revision).toBe(0);
    expect(seen).toEqual(['/terminal-config/'+tx+'%3A7']);
    expect((await readIndexedStudioSettings(legacy,tx+':7',read)).revision).toBe(3);
    expect(seen.at(-1)).toBe('/terminal-config/'+tx);
    const before = seen.length;
    await expect(readIndexedStudioSettings(legacy,tx+':0',read)).rejects.toThrow();
    expect(seen).toHaveLength(before);
  });

  it('checks the original recovery request even when a fallback candidate uses another spelling', async () => {
    const { recoveryLookupId } = await get();
    expect(recoveryLookupId({covenant:legacy},tx+':7')).toBe(tx+':7');
    expect(recoveryLookupId({covenant:legacy},tx)).toBe(tx+':7');
    expect(recoveryLookupId({covenant:legacy},tx+':0')).toBeNull();
    expect(recoveryLookupId({covenant:row},tx)).toBeNull();
    expect(recoveryLookupId({...row,tx_id:tx+':0'},tx)).toBe(tx+':0');
    expect(recoveryLookupId({txid:tx,address:'lock'},tx+':0')).toBe(tx+':0');
    for (const patch of [{tx_id:tx+':70'},{tx_id:tx+':07'},{txid:'cd'.repeat(32)},
      {outpoint_index:0},{p2sh_address:'other'},{network:'testnet'},{tx_id:null},{address:''}])
      expect(recoveryLookupId({covenant:{...row,...patch}},tx+':7')).toBeNull();
    for (const patch of [{success:false},{ok:false},{error:'partial'},{network:'testnet'}])
      expect(recoveryLookupId({covenant:row,...patch},tx+':7')).toBeNull();
  });
});
