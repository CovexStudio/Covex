// the engine check verdict must match what POST /covenant/broadcast returns.
import { describe, it, expect } from 'vitest';
import { verdictOf } from '../gamePlay.js';

describe('verdictOf', () => {
  it('accepts a check_only pass (checked and may_submit, nothing submitted)', () => {
    const v = verdictOf({ ok: true, status: 200, body: { accepted: false, checked: true, may_submit: true, submitted: false, transactionId: null } });
    expect(v.accepted).toBe(true);
  });
  it('refuses an engine refusal with its reason', () => {
    const v = verdictOf({ ok: false, status: 400, body: { accepted: false, checked: true, may_submit: false, reason: 'script failed: OP_VERIFY' } });
    expect(v.accepted).toBe(false);
    expect(v.reason).toMatch(/OP_VERIFY/);
  });
  it('refuses when the engine did not run (503) or the flag is off', () => {
    expect(verdictOf({ ok: false, status: 503, body: { checked: false, may_submit: false, reason: 'The engine did not check' } }).accepted).toBe(false);
    expect(verdictOf({ ok: true, status: 200, body: { checked: true, may_submit: false } }).accepted).toBe(false);
  });
  it('refuses a body that says may_submit but carries an error, and a missing body', () => {
    expect(verdictOf({ ok: true, body: { checked: true, may_submit: true, error: 'x' } }).accepted).toBe(false);
    expect(verdictOf(null).accepted).toBe(false);
    expect(verdictOf({ ok: true, body: { engine_verdict: 'not accepted' } }).accepted).toBe(false);
  });
});

it.each([{success:false}, {submitted:1}, {isAccepted:true}, {txid:'aa'.repeat(32)}, {status:'pending'}])('refuses check-only contradictions %j', flags => {
  expect(verdictOf({ ok:true, body:{ checked:true, may_submit:true, ...flags } }).accepted).toBe(false);
});
