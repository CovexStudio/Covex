import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  CHESS_FENCE_NOTE, ChessFenceError, UNSAFE_CHESS_FENCED, chessSourceRefusal,
  isChessPlyMachineRedeem, isUnsafeChessCovenant, refuseChessFunding,
} from '../chessFence.js';
import { redeemSeeking, redeemJoined, colorCommit } from '../chessMachine.js';
import { planFundSeeking, planJoin } from '../chessPageSpend.js';
import { intendedDeployRedeemHex } from '../redeemer/intendedDeployRedeem.js';
import { isHouseCovenant } from '../houseCovenants.js';

// Owner t15u to t18u: no real deposit may reach the unsafe chess scripts.
const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const KEY_W = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const KEY_B = Uint8Array.from({ length: 32 }, (_, i) => 80 + i);
const KEY_F = Uint8Array.from({ length: 32 }, (_, i) => 160 + (i % 16));
const SECRET = Uint8Array.from({ length: 32 }, (_, i) => 3 + i);
const NONCE = Uint8Array.from({ length: 32 }, (_, i) => 90 + i);
const BANNED = /\b(bet|wager|odds|jackpot|gamble|casino|lottery|pot|gate|winner takes|open a prediction)\b|[\u2013\u2014]/i;

describe('chess fence', () => {
  it('is on and its note follows the copy rules', () => {
    expect(UNSAFE_CHESS_FENCED).toBe(true);
    expect(CHESS_FENCE_NOTE).not.toMatch(BANNED);
    expect(() => refuseChessFunding('x')).toThrow(ChessFenceError);
  });

  it('recognises the ply machine redeem in every phase, and nothing else', () => {
    const opened = redeemSeeking({ whiteKey: KEY_W, feeKey: KEY_F, stakeSompi: 100000000n, nowDaa: 571000000, colorCommit: colorCommit(SECRET) });
    const joined = redeemJoined(opened.state, KEY_B, NONCE, 571000010);
    expect(isChessPlyMachineRedeem(hex(opened.redeem))).toBe(true);
    expect(isChessPlyMachineRedeem(hex(joined.redeem))).toBe(true);
    expect(isUnsafeChessCovenant({ redeem_script_hex: hex(joined.redeem), redeem_kind: 'silverscript' })).toBe(true);
    expect(isChessPlyMachineRedeem(`20${'11'.repeat(32)}ac`)).toBe(false);
    expect(isChessPlyMachineRedeem(hex(opened.redeem).slice(0, -2) + 'ff')).toBe(false);
    expect(isUnsafeChessCovenant({ redeem_kind: 'chess_clock' })).toBe(true);
    expect(isUnsafeChessCovenant({ redeem_kind: 'zk_chess_event' })).toBe(true);
    expect(isUnsafeChessCovenant({ redeem_kind: 'timelock' })).toBe(false);
    expect(isHouseCovenant({ tx_id: 'ab'.repeat(32), redeem_kind: 'silverscript', redeem_script_hex: hex(opened.redeem) })).toBe(true);
  });

  it('refuses every new chess deposit plan before any coin is chosen', () => {
    const utxos = [{ transactionId: 'aa'.repeat(32), index: 0, amount: 500000000n, scriptPublicKey: `20${'11'.repeat(32)}ac` }];
    expect(() => planFundSeeking({ utxos, fromAddress: 'kaspa:x', stakeSompi: 100000000n, nowDaa: 1 })).toThrow(ChessFenceError);
    expect(() => planJoin({ utxos, fromAddress: 'kaspa:x', covenant: {}, redeemHex: '', blackKey: KEY_B, nonce: NONCE, nowDaa: 1 })).toThrow(ChessFenceError);
  });

  it('refuses a chess event deploy', () => {
    const spec = { kind: 'zk_chess_event', p1_pubkey_hex: hex(KEY_W), p2_pubkey_hex: hex(KEY_B), match_id_hex: '33'.repeat(32), stake_sompi: 100000000 };
    expect(() => intendedDeployRedeemHex(spec, hex(KEY_W))).toThrow(CHESS_FENCE_NOTE);
  });

  it('refuses ChessMatch and ChessTimeout sources and nothing else', () => {
    expect(chessSourceRefusal(read('../../../../covenant/chess/ChessMatch.sil'))).toBe(CHESS_FENCE_NOTE);
    expect(chessSourceRefusal(read('../../../../covenant/chess/ChessTimeout.sil'))).toBe(CHESS_FENCE_NOTE);
    expect(chessSourceRefusal('pragma silverscript ^0.1.0;\ncontract Keep(pubkey o) { entry spend(sig s) { require(checkSig(s, o)); } }')).toBe('');
    expect(chessSourceRefusal('// contract ChessMatch(\ncontract Mine(pubkey o) {}')).toBe('');
  });

  it('the hall refuses to open or join before asking for a wallet, and Build refuses the sources', () => {
    const hall = read('../../components/ChessHall.jsx');
    expect(hall).toContain("from '../lib/chessFence.js'");
    expect(hall.match(/if \(UNSAFE_CHESS_FENCED\) \{ toast\.error\(CHESS_FENCE_NOTE\); return; \}/g)).toHaveLength(2);
    const create = hall.indexOf('const create = async () => {');
    const join = hall.indexOf('const join = async () => {');
    expect(hall.indexOf('UNSAFE_CHESS_FENCED', create)).toBeLessThan(hall.indexOf("payer('open a table')", create));
    expect(hall.indexOf('UNSAFE_CHESS_FENCED', join)).toBeLessThan(hall.indexOf("payer('sit at this table')", join));
    const build = read('../../components/BuildDeploy.jsx');
    expect(build).toContain('chessSourceRefusal(source)');
  });
});
