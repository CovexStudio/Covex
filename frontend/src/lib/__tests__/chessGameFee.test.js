import { describe, expect, it } from 'vitest';
import { chessGameFee } from '../chessGameFee.js';

const hash = '77'.repeat(32);
const vault = 'ab'.repeat(32);
const table = { template_hash: hash, fee: { default_bps: 200 } };
const listed = { ...table, fee: { fixed_bps: 125, listing: { fee_bps: 125, vault_hash_hex: vault } } };
const game = fields => ({ template_hash: hash, state: { fields } });
const unknown = { bps: null, recipient: '', vault: false };

describe('fee reported on the game coin', () => {
  it('distinguishes a selected game fee from the table default and a missing fee', () => {
    expect(chessGameFee(game({}), table)).toEqual(unknown);
    expect(chessGameFee(game({ fee_bps: 0 }), table)).toEqual({ ...unknown, bps: 0 });
    expect(chessGameFee(game({ fee_bps: '150', owner_pk: vault }), table))
      .toEqual({ bps: 150, recipient: vault, vault: false });
    expect(chessGameFee(game({ fee_bps: 150, owner_pk: vault }), null)).toEqual({ ...unknown, bps: 150 });
    expect(chessGameFee({ ...game({ fee_bps: 125 }), fee_bps: 200 }, table)).toEqual(unknown);
  });
  it('binds a vault hash to the reported fee, game and linked table', () => {
    const row = game({ fee_bps: 125, owner_pk: Array(32).fill(171) });
    expect(chessGameFee(row, listed)).toEqual({ bps: 125, recipient: vault, vault: true });
    expect(chessGameFee({ ...row, template_hash: '88'.repeat(32) }, listed)).toEqual(unknown);
    expect(chessGameFee({ ...row, fee_owner_pk: 'ff'.repeat(32) }, listed)).toEqual(unknown);
    expect(chessGameFee(game({ fee_bps: 200, owner_pk: vault }), listed)).toEqual(unknown);
    expect(chessGameFee(game({ fee_bps: 125, owner_pk: '00'.repeat(32) }), listed)).toEqual(unknown);
    expect(chessGameFee(game({ fee_bps: 125, owner_pk: Array(32).fill(427) }), listed)).toEqual(unknown);
  });
  it.each([null, undefined, true, ' ', '1e2', -1, 200.5, 5001, 1e99])('rejects invalid rate %s', value => {
    expect(chessGameFee(game({ fee_bps: value }), table)).toEqual(unknown);
  });
});
