import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  TTT_FENCE_NOTE, TttFenceError, UNSAFE_TTT_FENCED, tttSourceRefusal,
  isUnsafeTttCovenant, refuseTttFunding,
} from '../tttFence.js';
import { planFundSeeking, planJoin, planSeatHouse } from '../tttPageSpend.js';
import { intendedDeployRedeemHex } from '../redeemer/intendedDeployRedeem.js';
import { isHouseCovenant } from '../houseCovenants.js';

// Owner t15u to t18u: no real deposit may reach the unfinished grid script.
const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const BANNED = /\b(bet|wager|odds|jackpot|gamble|casino|lottery|pot|gate|winner takes|open a prediction)\b|[\u2013\u2014]/i;

describe('ttt fence', () => {
  it('is on and its note follows the copy rules', () => {
    expect(UNSAFE_TTT_FENCED).toBe(true);
    expect(TTT_FENCE_NOTE).not.toMatch(BANNED);
    expect(() => refuseTttFunding('x')).toThrow(TttFenceError);
  });

  it('recognises the grid kind, and nothing else, and counts as a house covenant', () => {
    expect(isUnsafeTttCovenant({ redeem_kind: 'tictactoe_grid' })).toBe(true);
    expect(isUnsafeTttCovenant({ redeemKind: 'tictactoe_grid' })).toBe(true);
    expect(isUnsafeTttCovenant({ kind: 'tictactoe_grid' })).toBe(true);
    expect(isUnsafeTttCovenant({ redeem_kind: 'timelock' })).toBe(false);
    expect(isUnsafeTttCovenant({ redeem_kind: 'chess_clock' })).toBe(false);
    expect(isHouseCovenant({ tx_id: 'ab'.repeat(32), redeem_kind: 'tictactoe_grid' })).toBe(true);
    expect(isHouseCovenant({ tx_id: 'ab'.repeat(32), kind: 'tictactoe_grid' })).toBe(true);
  });

  it('refuses every new grid deposit plan before any coin is chosen', () => {
    const utxos = [{ transactionId: 'aa'.repeat(32), index: 0, amount: 500000000n, scriptPublicKey: `20${'11'.repeat(32)}ac` }];
    expect(() => planFundSeeking({ utxos, fromAddress: 'kaspa:x', xKey: new Uint8Array(32), stakeSompi: 100000000n, nowDaa: 1 })).toThrow(TttFenceError);
    expect(() => planJoin({ utxos, fromAddress: 'kaspa:x', covenant: {}, redeemHex: '', oKey: new Uint8Array(32), nowDaa: 1 })).toThrow(TttFenceError);
    expect(() => planSeatHouse({ utxos, fromAddress: 'kaspa:x', covenant: {}, redeemHex: '', xKey: new Uint8Array(32), nowDaa: 1 })).toThrow(TttFenceError);
  });

  it('refuses a grid deploy', () => {
    expect(() => intendedDeployRedeemHex({ kind: 'tictactoe_grid' }, '11'.repeat(32))).toThrow(TTT_FENCE_NOTE);
  });

  it('refuses TicTacToe sources and nothing else', () => {
    expect(tttSourceRefusal('pragma silverscript ^0.1.0;\ncontract TicTacToeGrid(pubkey o) { entry spend(sig s) { require(checkSig(s, o)); } }')).toBe(TTT_FENCE_NOTE);
    expect(tttSourceRefusal('contract TicTacToeHall(pubkey o) {}')).toBe(TTT_FENCE_NOTE);
    expect(tttSourceRefusal('contract TicTacToeGame(pubkey o) {}')).toBe(TTT_FENCE_NOTE);
    expect(tttSourceRefusal('contract TicTacToe(pubkey o) {}')).toBe(TTT_FENCE_NOTE);
    expect(tttSourceRefusal('pragma silverscript ^0.1.0;\ncontract Keep(pubkey o) { entry spend(sig s) { require(checkSig(s, o)); } }')).toBe('');
    expect(tttSourceRefusal('// contract TicTacToe(\ncontract Mine(pubkey o) {}')).toBe('');
  });

  it('the hall refuses to open or join before asking for a wallet, and Build refuses the sources', () => {
    const hall = read('../../components/TicTacToeHall.jsx');
    expect(hall).toContain("from '../lib/tttFence.js'");
    expect(hall.match(/if \(UNSAFE_TTT_FENCED\) \{ toast\.error\(TTT_FENCE_NOTE\); return; \}/g)).toHaveLength(2);
    const create = hall.indexOf('const create = async () => {');
    const join = hall.indexOf('const join = async () => {');
    expect(hall.indexOf('UNSAFE_TTT_FENCED', create)).toBeLessThan(hall.indexOf("payer('open a grid table')", create));
    expect(hall.indexOf('UNSAFE_TTT_FENCED', join)).toBeLessThan(hall.indexOf("payer('sit at this grid')", join));
    const build = read('../../components/BuildDeploy.jsx');
    expect(build).toContain('tttSourceRefusal(source)');
  });
});
