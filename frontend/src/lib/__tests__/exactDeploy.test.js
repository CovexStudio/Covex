import { describe, expect, it } from 'vitest';
import { buildDeploySpec } from '../deployLocks.js';
import { lockedSompiFromKas } from '../deployQuote.js';
import { isNowDaaUsable, readNowDaaFromStatus } from '../composer/nowDaa.js';

const net = 'mainnet';
function status(info = {}, extra = {}) {
  return { network: net, node_connected: true, node_sync: { [net]: {
    connected: true, stalled: false, last_ok_age_secs: 5, tip_daa: 210, ...info,
  } }, ...extra };
}

describe('exact quantities crossing deploy boundaries', () => {
  it.each(['1.00000000000000001', '8e3', '0x10', true, [123]])('requires a whole decimal DAA, received %j', (lock_daa) => {
    expect(() => buildDeploySpec('timelock', { lock_daa })).toThrow(/DAA/);
    expect(() => buildDeploySpec('relative_timelock', { lock_daa })).toThrow(/blocks/);
  });
  it('refuses to truncate funds to eight decimal places', () => {
    expect(lockedSompiFromKas('99.123456789')).toBeNull();
    expect(lockedSompiFromKas('3.000000001')).toBeNull();
    expect(lockedSompiFromKas('90071992.54740993')).toBe(9007199254740993n);
  });
  it.each([true, ['200'], 1.5, '2e3', '0x10', '2.00000000000001', '9007199254740993', 9007199254740992])('rejects a lossy chain reading %j', (tip_daa) => {
    expect(readNowDaaFromStatus(status({ tip_daa }), net, 5).state).toBe('unavailable');
  });
  it.each([status({}, { network: 'testnet-12' }), status({}, { node_connected: false }),
    status({ last_ok_age_secs: 121 }), status({ last_ok_age_secs: -1 }), status({ stalled: null })])('rejects contradictory or stale readings', (payload) => {
    expect(readNowDaaFromStatus(payload, net, 5).state).toBe('unavailable');
  });
  it('counts source age, respects mainnet aliases and refuses time reversal', () => {
    const read = readNowDaaFromStatus(status({ last_ok_age_secs: 118 }, { network: 'mainnet-1' }), net, 1_000_000);
    expect(isNowDaaUsable(read, 1_000_000)).toBe(true);
    expect(isNowDaaUsable(read, 1_002_001)).toBe(false);
    expect(isNowDaaUsable(read, 999_999)).toBe(false);
  });
});
