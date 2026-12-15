// Owner (2026-12-09): the Check step of /studio/manage must never send, and the spend form must not
// start on an unrelated entry such as "branch".
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fx from './tableCoins.fixture.json';
import { openedByMe, tableContract, openingCoin } from '../tableCoins.js';
import { planInput, planOutput } from '../platform/covenantKit.js';
import { lockOf, defaultExit, checkBody, CHECK_ONLY_NOTE } from '../platform/manageHelpers.js';
import { cleanPlan, chooseFunding, walletRequest, broadcastBody } from '../platform/txSign.js';

const OPENER = 'f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb';

describe('defaultExit', () => {
  it('picks close for the Kasparov table, never branch', () => {
    expect(defaultExit(['branch', 'close', 'open'])).toBe('close');
  });
  it('picks cancel for a chess opening', () => {
    expect(defaultExit(['cancel', 'forfeit', 'join', 'reveal'])).toBe('cancel');
  });
  it('picks withdraw or refund when that is the only exit', () => {
    expect(defaultExit(['deposit', 'withdraw'])).toBe('withdraw');
    expect(defaultExit(['join', 'refund_all'])).toBe('refund_all');
  });
  it('chooses nothing when no entry is an obvious exit', () => {
    expect(defaultExit(['branch', 'open'])).toBe('');
    expect(defaultExit(['claim', 'merge'])).toBe('');
    expect(defaultExit([])).toBe('');
  });
  it('chooses nothing when two exits are equally likely', () => {
    expect(defaultExit(['cancel_a', 'cancel_b'])).toBe('');
  });
  it('close wins over cancel when both exist by exact name', () => {
    expect(defaultExit(['cancel', 'close'])).toBe('close');
  });
});

function openingRequest(note) {
  const [row] = openedByMe({ templates: [fx.template] }, OPENER);
  const contract = tableContract(fx.family_open);
  const coin = openingCoin(row, { utxoEntry: { amount: '70000000', blockDaaScore: '600000000' } });
  const input = planInput(contract, coin, defaultExit(Object.keys(contract.entries)), {}, { budget: 40, signer: OPENER });
  const plan = cleanPlan({ inputs: [input], outputs: [planOutput(lockOf('me', OPENER), 68000000)] }, OPENER);
  const wallet = [{ txid: 'ab'.repeat(32), index: 0, amount: 2_755_000_000n, daa: '600000000', address: null }];
  const funding = chooseFunding(plan, wallet);
  const req = walletRequest(plan, funding, OPENER, { project: 'Chess', ...(note ? { note } : {}) });
  return { plan, req };
}

describe('the check step', () => {
  it('the opening form starts on cancel', () => {
    const [row] = openedByMe({ templates: [fx.template] }, OPENER);
    expect(defaultExit(Object.keys(tableContract(fx.family_open).entries))).toBe('cancel');
    expect(row).toBeTruthy();
  });
  it('the signature request for a check says it is a check only', () => {
    const { req } = openingRequest(CHECK_ONLY_NOTE);
    expect(req.options.covexReview.args[0].value).toMatch(/check only/);
  });
  it('the signature request for a send carries no check note', () => {
    const { req } = openingRequest('');
    expect(req.options.covexReview.args).toBeUndefined();
  });
  it('a check body always carries check_only and a send body never does', () => {
    const { plan, req } = openingRequest(CHECK_ONLY_NOTE);
    const sig = 'cd'.repeat(64);
    const signed = { signatures: req.options.signInputs.map((s) => ({ index: s.index, signatureHex: sig })) };
    const sendBody = broadcastBody(plan, req, signed, { walletAddress: 'kaspa:q', checkOnly: false });
    expect(sendBody).not.toHaveProperty('check_only');
    expect(checkBody(sendBody).check_only).toBe(true);
    expect(broadcastBody(plan, req, signed, { walletAddress: 'kaspa:q', checkOnly: true }).check_only).toBe(true);
  });
  it('the page builds the check through checkBody and shows no transaction id for a check', () => {
    const src = readFileSync(fileURLToPath(new URL('../../pages/StudioManage.jsx', import.meta.url)), 'utf8');
    expect(src).toMatch(/send \? built : checkBody\(built\)/);
    expect(src).toMatch(/const txid = send \?/);
    expect(src).not.toMatch(/names\[0\]/);
  });
});
