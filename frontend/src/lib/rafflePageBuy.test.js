import { describe, expect, it } from 'vitest';
import { encodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';
import {
  raffleBoardView, raffleKindSeatCount, raffleViewFromPublished, walkRaffleLive, normalizeP2shScriptHex,
} from './rafflePageBuy.js';
import { blake2b256, buyBoard, emptyBoard, filledCount, termsFrom } from './luckyKaspian.js';
import { kitAddress, publicKit } from './luckyPlan.js';

function addrFromByte(b) {
  const owner = new Uint8Array(32).fill(b);
  return { owner, address: encodeKaspaAddress(owner, { version: ADDRESS_VERSION.PUBKEY }) };
}

describe('raffle page board', () => {
  it('counts lucky and ten-seat halls', () => {
    expect(raffleKindSeatCount('raffle_lucky')).toBe(50);
    expect(raffleKindSeatCount('raffle_ten')).toBe(10);
    expect(raffleKindSeatCount('deadman')).toBe(0);
  });

  it('marks the connected wallet seat as yours', () => {
    const first = addrFromByte(1);
    const second = addrFromByte(2);
    const board = {
      slots: [
        { owner: first.owner, secretHash: new Uint8Array(32) },
        { owner: second.owner, secretHash: new Uint8Array(32) },
        null, null, null, null, null, null, null, null,
      ],
    };
    const view = raffleBoardView(board, 400000000n, second.address, 100000000n);
    expect(view.filled).toBe(2);
    expect(view.tickets).toBe(10);
    expect(view.yours).toEqual([2]);
    expect(view.seats[1].yours).toBe(true);
    expect(view.seats[0].yours).toBe(false);
    expect(view.seats[1].sold).toBe(true);
    expect(view.lockedKas).toBe(4);
  });

  it('reads a published kit into a board view', () => {
    const owner = addrFromByte(9);
    const kit = {
      creator: '11'.repeat(32),
      feeKey: '22'.repeat(32),
      commitment: '33'.repeat(32),
      refundAfter: '1',
      seedSompi: '200000000',
      slots: Array.from({ length: 50 }, (_, i) => (i === 0 ? {
        owner: [...owner.owner].map((n) => n.toString(16).padStart(2, '0')).join(''),
        secretHash: '44'.repeat(32),
      } : null)),
    };
    const view = raffleViewFromPublished({
      kind: 'raffle_lucky',
      config: { theme: { raffle_kit: kit } },
      viewerAddress: owner.address,
    });
    expect(view.tickets).toBe(50);
    expect(view.filled).toBe(1);
    expect(view.yours).toEqual([1]);
    expect(view.redeemHex).toMatch(/^[0-9a-f]+$/);
    expect(view.address).toMatch(/^kaspa:/);
  });
});

describe('walkRaffleLive spends the funded board, not the seed plus extra hops', () => {
  const key = new Uint8Array(32).fill(7);
  const terms = termsFrom(key, key, blake2b256('secret'), 565768305n);
  const origin = kitAddress(publicKit(terms, emptyBoard()));
  const once = buyBoard(emptyBoard(), new Uint8Array(32).fill(1), new Uint8Array(32).fill(2));
  const twice = buyBoard(once, new Uint8Array(32).fill(3), new Uint8Array(32).fill(4));
  const hop2 = kitAddress(publicKit(terms, twice));
  const kit = publicKit(terms, twice);

  it('follows a purchase from the exact nonzero funding index to output zero', async () => {
    const next = kitAddress(publicKit(terms, once));
    const read = previous => walkRaffleLive({
      kind: 'raffle_lucky', originTxId: 'aa'.repeat(32) + ':3', originAddress: origin.address,
      publishedKit: publicKit(terms, emptyBoard()),
      fetchUtxos: async addr => addr === next.address ? [
        { txid: 'bb'.repeat(32), index: 0, amountSompi: String(next.value), scriptHex: next.scriptHex },
      ] : [],
      fetchTxs: async () => [{
        transaction_id: 'bb'.repeat(32),
        inputs: [{ previous_outpoint_hash: 'aa'.repeat(32), previous_outpoint_index: previous,
          signature_script: '20' + '01'.repeat(32) + '20' + '02'.repeat(32) }],
        outputs: [{ amount: String(next.value), script_public_key_address: next.address }],
      }],
    });
    expect((await read(3)).coin).toMatchObject({ txid: 'bb'.repeat(32), index: 0 });
    await expect(read(0)).rejects.toThrow(/does not list a coin/);
  });

  it('uses a funded published kit without applying the origin hops again', async () => {
    const walked = await walkRaffleLive({
      kind: 'raffle_lucky',
      originTxId: 'aa'.repeat(32),
      originAddress: origin.address,
      publishedKit: kit,
      fetchUtxos: async (addr) => {
        if (addr === hop2.address) {
          return [{ txid: 'bb'.repeat(32), index: 0, amountSompi: '400000000', scriptHex: hop2.scriptHex }];
        }
        return [];
      },
      fetchTxs: async () => {
        throw new Error('must not hop when the published kit is already funded');
      },
    });
    expect(filledCount(walked.board)).toBe(2);
    expect(walked.live.scriptHex).toBe(hop2.scriptHex);
    expect(walked.coin.scriptHex).toBe(hop2.scriptHex);
    expect(walked.address).toBe(hop2.address);
  });

  it('refuses a funded address that does not match the reconstructed lock', async () => {
    await expect(walkRaffleLive({
      kind: 'raffle_lucky',
      originTxId: 'aa'.repeat(32),
      originAddress: origin.address,
      originRedeemHex: undefined,
      publishedKit: publicKit(terms, emptyBoard()),
      fetchUtxos: async (addr) => {
        if (addr === origin.address) {
          return [{ txid: 'cc'.repeat(32), index: 0, amountSompi: '400000000', scriptHex: hop2.scriptHex }];
        }
        return [];
      },
    })).rejects.toThrow(/does not list a coin/);
  });

  it('normalizes a version-prefixed P2SH script', () => {
    expect(normalizeP2shScriptHex(`0000${hop2.scriptHex}`)).toBe(hop2.scriptHex);
  });
});
