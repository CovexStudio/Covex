import { blake2b } from '@noble/hashes/blake2b';
import { encodeKaspaAddress } from '../multiparty/kaspaAddress.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  kitTextFromPublished,
  liveLockId,
  liveLockRecord,
  pageKitLockedKas,
  pageLockAddress,
  lockIsEmpty,
  mergeLiveLockTheme,
  nextRoundReady,
  preferNewerKit,
  publishLiveLock,
  reuseFamily,
  waitForWalletUtxos,
} from '../covenantReuse.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('covenant reuse', () => {
  it('names raffle, deadman, and static-script families', () => {
    expect(reuseFamily('raffle_ten')).toBe('raffle');
    expect(reuseFamily('raffle_lucky')).toBe('raffle');
    expect(reuseFamily('deadman:571985470')).toBe('deadman');
    expect(reuseFamily('binary_oracle_select')).toBe('script');
    expect(reuseFamily('timelock')).toBe('script');
    expect(reuseFamily('parimutuel_bid')).toBe('');
    expect(reuseFamily('keep')).toBe('');
  });

  it('reads the hopped lock address and kit figure for a raffle page', () => {
    const cov = {
      address: 'kaspa:genesis',
      current_balance_kas: 0,
      custom_ui_config: {
        theme: {
          live_lock: { address: 'kaspa:livehop', tx_id: 'ab'.repeat(32) },
          raffle_kit: { seedSompi: 200000000, slots: [1, 1, 1, 1, ...Array(46).fill(null)] },
        },
      },
    };
    expect(pageLockAddress(cov)).toBe('kaspa:livehop');
    expect(pageKitLockedKas(cov)).toBe(6);
  });

  it('treats a spent or zero-balance coin as empty', () => {
    expect(lockIsEmpty(null)).toBe(true);
    expect(lockIsEmpty({ current_balance_kas: 2 })).toBe(false);
    expect(lockIsEmpty({ current_balance_kas: 0 })).toBe(true);
    expect(lockIsEmpty({ spent_tx_id: 'aa'.repeat(32), current_balance_kas: 2 })).toBe(true);
  });

  it('opens the next raffle round after a full draw or a refund', () => {
    expect(nextRoundReady({ live: true, filled: 10, tickets: 10, tipNow: 1 })).toBe(false);
    expect(nextRoundReady({ live: false, filled: 10, tickets: 10, tipNow: 1 })).toBe(true);
    expect(nextRoundReady({ live: false, filled: 3, tickets: 10, refunded: true, tipNow: 1 })).toBe(true);
    expect(nextRoundReady({ live: false, filled: 3, tickets: 10, tipNow: 1 })).toBe(false);
    expect(nextRoundReady({ live: false, filled: 10, tickets: 10, tipNow: 0 })).toBe(false);
    expect(nextRoundReady({ live: false, filled: 10, tickets: 10, tipNow: 1, pending: true })).toBe(false);
  });

  it('keeps the newer published kit so the same page follows the next board', () => {
    const first = kitTextFromPublished({
      creator: 'aa'.repeat(32),
      commitment: '11'.repeat(32),
      refundAfter: '100',
      slots: [],
    });
    const second = kitTextFromPublished({
      creator: 'aa'.repeat(32),
      commitment: '22'.repeat(32),
      refundAfter: '200',
      slots: [],
    });
    expect(preferNewerKit(first, second)).toBe(second);
    expect(preferNewerKit(second, first)).toBe(second);
    expect(preferNewerKit(second, second)).toBe(second);
  });

  it('keeps the more filled board when the commitment is the same draw', () => {
    const empty = kitTextFromPublished({
      creator: 'aa'.repeat(32),
      commitment: '11'.repeat(32),
      refundAfter: '100',
      slots: [null, null],
    });
    const filled = kitTextFromPublished({
      creator: 'aa'.repeat(32),
      commitment: '11'.repeat(32),
      refundAfter: '100',
      slots: [{ owner: 'bb'.repeat(32), secretHash: 'cc'.repeat(32) }, null],
    });
    expect(preferNewerKit(empty, filled)).toBe(filled);
    expect(preferNewerKit(filled, empty)).toBe(filled);
  });

  it('waits until the wallet lists enough sompi for the returned seed', async () => {
    const fetchUtxos = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ amountSompi: '200000000' }]);
    const sleep = vi.fn(async () => {});
    const rows = await waitForWalletUtxos('kaspa:qtest', 200000000n, {
      fetchUtxos,
      attempts: 4,
      delayMs: 10,
      sleep,
    });
    expect(fetchUtxos).toHaveBeenCalledTimes(2);
    expect(rows[0].amountSompi).toBe('200000000');
  });

  it('merges live_lock into the existing theme and publishes only that slice', async () => {
    const liveLock = liveLockRecord({
      txId: 'ab'.repeat(32),
      address: encodeKaspaAddress(blake2b(Uint8Array.of(0x51, 1), { dkLen: 32 }), { version: 8 }),
      redeemHex: '5101',
      redeemKind: 'raffle_ten',
      kit: { commitment: '33'.repeat(32), slots: [] },
    });
    const theme = mergeLiveLockTheme({ accent: '#49eacb', linked_covenants: [] }, liveLock);
    expect(theme.accent).toBe('#49eacb');
    expect(theme.live_lock.tx_id).toBe('ab'.repeat(32));
    expect(theme.raffle_kit.commitment).toBe('33'.repeat(32));
    expect(liveLockId({ custom_ui_config: { theme } })).toBe('ab'.repeat(32));

    const signMessage = vi.fn(async () => 'sig');
    const fetchImpl = vi.fn(async (url, opts) => {
      if (String(url).includes('terminal-config-challenge')) {
        const digest = new URL(String(url), 'https://covex.studio').searchParams.get('digest');
        const revision = new URL(String(url), 'https://covex.studio').searchParams.get('revision');
        return {
          ok: true,
          json: async () => ({
            nonce: 'n1',
            message: `covex-config-v2:${'cd'.repeat(32)}:${revision}:${digest}:n1`,
            version: 2,
          }),
        };
      }
      if (!opts || opts.method === 'GET') {
        return {
          ok: true,
          json: async () => ({ success: true, revision: 2, config: { name: 'Raffle King', theme: { accent: '#49eacb' } } }),
        };
      }
      return { ok: true, json: async () => ({ success: true, revision: 3, content_digest: JSON.parse(opts.body).content_digest }) };
    });
    vi.stubGlobal('fetch', fetchImpl);
    await publishLiveLock({
      covenantId: 'cd'.repeat(32),
      address: 'kaspa:qcreator',
      signMessage,
      liveLock,
      fetchImpl,
      toUrl: (path) => `https://covex.studio/api${path}`,
    });
    const postedCall = fetchImpl.mock.calls.find((call) => call[1] && call[1].method === 'POST');
    const posted = JSON.parse(postedCall[1].body);
    expect(posted.theme.accent).toBe('#49eacb');
    expect(posted.theme.live_lock.tx_id).toBe('ab'.repeat(32));
    expect(posted.signer_address).toBe('kaspa:qcreator');
    expect(posted.puck_data).toBeUndefined();
  });
});
