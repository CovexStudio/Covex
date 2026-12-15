// CC-POLISH-CHESS storage mass fix (grokbot2): KIP-9 storage mass as the node computes it, the
// chess minimum it gives, the guess pool rule, and the site refusing too heavy transactions
// before the wallet signs.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { storageMass, txStorageMass, assertStorageMass, plurality, MAX_STORAGE_MASS, SAFE_STORAGE_MASS, P2SH_SCRIPT_LEN as S, P2PK_SCRIPT_LEN as K } from '../lib/storageMass.js';
import { stepError, GUESS_PAY_POOL_MIN_SOMPI } from '../sites/siteKinds.js';

const SRC = (p) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const cov = (v) => ({ value: v, scriptLen: S, covenant: true });
const pk = (v) => ({ value: v, scriptLen: K });
const vault = (v) => ({ value: v, scriptLen: S });
const TABLE = 20000000;

/** Every chess step at deposit d with the worst fees the scripts allow. */
function chessSteps(d, change = 20000000, wallet = null) {
  const W = wallet ?? d + 2500000 + change;
  const r = {};
  r.open = storageMass([pk(W), cov(TABLE)], [cov(d), cov(TABLE), pk(W - d - 2500000)]);
  r.openBigCoin = storageMass([pk(100000000000), cov(TABLE)], [cov(d), cov(TABLE), pk(100000000000 - d - 2500000)]);
  r.join = storageMass([cov(d), pk(W)], [cov(2 * d), pk(W - d - 2500000)]);
  r.reveal = storageMass([cov(2 * d)], [cov(2 * d - 5000000)]);
  const G = 2 * d - 9000000;
  r.move = storageMass([cov(G), pk(24500000)], [cov(G), pk(20000000)]);
  r.timeout = storageMass([cov(G + 4000000)], [cov(G)]);
  const F = Math.floor((G * 200) / 10000);
  r.win = storageMass([cov(G)], [vault(F), pk(G - F - 5000000)]);
  const wf = Math.floor(F / 2);
  r.draw = storageMass([cov(G)], [vault(F), pk(Math.floor(G / 2) - wf - 2500000), pk(G - Math.floor(G / 2) - (F - wf) - 2500000)]);
  return r;
}

describe('KIP-9 storage mass', () => {
  it('a covenant coin is two storage units, plain coins one', () => {
    expect(plurality(S, true)).toBe(2);
    expect(plurality(S, false)).toBe(1);
    expect(plurality(K, false)).toBe(1);
  });
  it('matches the node on the refused wallet run 02 create (595,981)', () => {
    expect(storageMass([pk(1966624000), cov(TABLE)], [cov(10000000), cov(TABLE), pk(1954124000)])).toBe(595981);
  });
  it('matches the 1 KAS chess payout built by prepare-payout (238,764)', () => {
    expect(storageMass([cov(197000000)], [vault(3940000), pk(190060000)])).toBe(238764);
  });
  it('reads a signPskt request and refuses before signing', () => {
    const p2pk = `20${'ab'.repeat(32)}ac`;
    const p2sh = `aa20${'cd'.repeat(32)}87`;
    const tx = {
      inputs: [{ utxo: { amount: '1966624000', scriptPublicKey: `0000${p2pk}` } }, { utxo: { amount: '20000000', scriptPublicKey: `0000${p2sh}`, covenantId: 'ee'.repeat(32) } }],
      outputs: [
        { value: '10000000', scriptPublicKey: `0000${p2sh}`, covenant: { authorizingInput: 0, covenantId: 'ff'.repeat(32) } },
        { value: '20000000', scriptPublicKey: `0000${p2sh}`, covenant: { authorizingInput: 1, covenantId: 'ee'.repeat(32) } },
        { value: '1954124000', scriptPublicKey: `0000${p2pk}` },
      ],
    };
    expect(txStorageMass(tx)).toBe(595981);
    expect(() => assertStorageMass(tx, { what: 'Opening this game' })).toThrow(/storage mass is 595,981, over the limit of 500,000.*Nothing was signed or sent/);
    tx.outputs[0].value = '70000000';
    expect(assertStorageMass(tx)).toBeLessThan(MAX_STORAGE_MASS);
  });
});

describe('chess minimum from storage mass', () => {
  it('0.7 KAS passes every step at least 20% under the limit', () => {
    const r = chessSteps(70000000);
    for (const [k, v] of Object.entries(r)) expect(v, k).toBeLessThanOrEqual(SAFE_STORAGE_MASS);
    expect(r.draw).toBe(383565);
  });
  it('0.1 KAS could never be paid out', () => {
    const r = chessSteps(10000000);
    expect(r.draw).toBeGreaterThan(MAX_STORAGE_MASS * 9);
    expect(r.openBigCoin).toBeGreaterThan(MAX_STORAGE_MASS);
  });
  it('the page uses 0.7, sends after the check, and names the deposit and table coin apart', () => {
    const s = SRC('components/ChessGamePage.jsx');
    expect(s).toMatch(/export const CHESS_MIN_SOMPI = 70000000;/);
    expect(s.match(/useGameRunner\(\{ autoSend: true \}\)/g)).toHaveLength(2);
    expect(s).toMatch(/name: 'Your deposit'/);
    expect(s).toMatch(/name: 'Table coin'/);
    expect(s).toMatch(/feeBps: null/);
    expect(s).not.toMatch(/<span>Game value \{kasText/);
  });
  it('the runner can send right after the engine check; the default still waits', () => {
    const g = SRC('components/GamePlay.jsx');
    expect(g).toMatch(/export function useGameRunner\(\{ autoSend = false \} = \{\}\)/);
    expect(g).toMatch(/if \(autoSend\) \{ await sendNow\(p\); return; \}/);
  });
  it('both signing paths check storage mass', () => {
    expect(SRC('lib/gamePlay.js')).toMatch(/assertStorageMass\(tx, \{ what: 'Opening this game'/);
    expect(SRC('lib/redeemer/v1PlanSigning.js')).toMatch(/assertStorageMass\(tx, \{ what: opts\.massWhat/);
  });
});

describe('other games at their minimums', () => {
  it('guess_pips pay needs a 5 KAS pool with one guess', () => {
    const pay = (poolSompi) => {
      const F = Math.floor((poolSompi / 1000000) * 200 / 10000) * 1000000;
      return storageMass([cov(poolSompi)], [cov(F), pk(poolSompi - F - 5000000)]);
    };
    expect(pay(500000000)).toBeLessThanOrEqual(SAFE_STORAGE_MASS);
    expect(pay(125000000)).toBeGreaterThan(MAX_STORAGE_MASS);
    expect(GUESS_PAY_POOL_MIN_SOMPI).toBe(500000000);
    const form = { stakeKas: '1', initPoolKas: '0.25' };
    expect(stepError('guess_pips', 'setup', form)).toMatch(/at least 5 KAS/);
    expect(stepError('guess_pips', 'setup', { stakeKas: '4.8', initPoolKas: '0.2' })).toBe('');
  });
  it('tic tac toe at 1 KAS each claims under 400,000', () => {
    const G = 200000000 - 3000000;
    expect(storageMass([cov(G)], [vault(4000000), pk(G - 4000000 - 3000000)])).toBeLessThanOrEqual(SAFE_STORAGE_MASS);
    expect(storageMass([cov(G)], [vault(4000000), pk(96000000), pk(96000000)])).toBeLessThanOrEqual(SAFE_STORAGE_MASS);
  });
  it('checkers and connect 4 at 10 KAS, the switch at 20 KAS, raffle steps stay light', () => {
    const G = 2020000000;
    expect(storageMass([cov(G)], [vault(40400000), pk(G - 40400000 - 2000000)])).toBeLessThan(50000);
    expect(storageMass([cov(2009000000)], [vault(40180000), pk(1966620000)])).toBeLessThan(50000);
    expect(storageMass([pk(100000000), cov(TABLE)], [cov(50000000), cov(TABLE), pk(47500000)])).toBeLessThanOrEqual(SAFE_STORAGE_MASS);
  });
});
