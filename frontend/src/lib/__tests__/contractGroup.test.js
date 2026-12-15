import { describe, expect, it } from 'vitest';
import {
  GROUP_LIMITS, entryButtons, entryReadyToday, memberForRedeem, normalizeGroup,
  reachableRoles, transitions, validateGroup,
} from '../contractGroup.js';

const BANNED = /\b(bet|wager|odds|jackpot|gamble|casino|lottery|pot|gate|winner takes|open a prediction)\b|[\u2013\u2014]/i;
const BANNED_LABELS = ['Sign and spend', 'Lock', 'Settle', 'Refund', 'Open event', 'Open pool', 'Spend this covenant', 'Continue to fund'];

const raw = {
  covenantId: 'ab'.repeat(32),
  start: 'opening',
  members: [
    { role: 'opening', prefixHex: '51', suffixHex: '75', entries: [{ name: 'join', inputs_count: 2, next: ['router'] }, { name: 'cancel' }] },
    { role: 'router', prefixHex: '5252', suffixHex: '7575', entries: [{ name: 'route', args: [{ name: 'selector', type: 'int' }], next: ['step'] }, { name: 'settle', outputs_count: 2 }] },
    { role: 'step', prefixHex: '53', suffixHex: '76', entries: [{ name: 'apply', next: ['router'] }, { name: 'timeout', signer: 'any', next: ['router'] }] },
  ],
};

describe('contract groups', () => {
  it('normalizes and validates a group under one covenant id', () => {
    const g = normalizeGroup(raw);
    expect(g.members.map((m) => m.role)).toEqual(['opening', 'router', 'step']);
    expect(normalizeGroup(g)).toEqual(g);
    const check = validateGroup(g);
    expect(check.errors).toEqual([]);
    expect(check.ok).toBe(true);
    expect(check.warnings.some((w) => /B5, B6/.test(w))).toBe(true);
    expect(check.warnings.some((w) => /R1-G3/.test(w))).toBe(true);
    for (const line of [...check.errors, ...check.warnings]) expect(line).not.toMatch(BANNED);
  });

  it('refuses broken groups with plain reasons', () => {
    const bad = validateGroup({ members: [
      { role: 'a', prefixHex: '5', entries: [{ name: 'x', next: ['nowhere'] }, { name: 'x' }] },
      { role: 'a', redeemHex: '51' },
    ], start: 'b', covenantId: 'zz' });
    expect(bad.ok).toBe(false);
    expect(bad.errors.join(' ')).toMatch(/used twice/);
    expect(bad.errors.join(' ')).toMatch(/not even length hex/);
    expect(bad.errors.join(' ')).toMatch(/nowhere/);
    expect(bad.errors.join(' ')).toMatch(/listed twice/);
    expect(bad.errors.join(' ')).toMatch(/first contract/);
    expect(bad.errors.join(' ')).toMatch(/64 hex/);
    expect(validateGroup({}).ok).toBe(false);
  });

  it('warns at protocol limits and never caps', () => {
    const big = validateGroup({ members: [{ role: 'big', redeemHex: '00'.repeat(GROUP_LIMITS.backendRedeemCap + 1), entries: [{ name: 'go' }] }] });
    expect(big.ok).toBe(true);
    expect(big.warnings.join(' ')).toMatch(/19966/);
    const draft = validateGroup({ members: [{ role: 'only', redeemHex: '51', entries: [{ name: 'go' }] }] });
    expect(draft.ok).toBe(true);
    expect(draft.warnings.join(' ')).toMatch(/R1-G9/);
  });

  it('maps handovers and reachability', () => {
    const g = normalizeGroup(raw);
    expect(transitions(g)).toContainEqual({ from: 'opening', entry: 'join', to: 'router' });
    expect([...reachableRoles(g)].sort()).toEqual(['opening', 'router', 'step']);
    expect([...reachableRoles(g, 'step')].sort()).toEqual(['router', 'step']);
    const orphan = validateGroup({ ...raw, members: [...raw.members, { role: 'lonely', redeemHex: '51', entries: [{ name: 'go' }] }] });
    expect(orphan.warnings.join(' ')).toMatch(/lonely cannot be reached/);
  });

  it('matches a coin to its member by template and returns its state', () => {
    const g = normalizeGroup(raw);
    const hit = memberForRedeem(g, '5252' + '6b0801000000000000006c' + '7575');
    expect(hit.member.role).toBe('router');
    expect(hit.stateHex).toBe('6b0801000000000000006c');
    expect(memberForRedeem(g, 'ff')).toBeNull();
    expect(memberForRedeem(g, 'zz')).toBeNull();
  });

  it('gives every entry a button, disabled with the Build blocker until Covex can send it', () => {
    const g = normalizeGroup(raw);
    const all = g.members.flatMap((m) => entryButtons(g, m.role, { ready: entryReadyToday }));
    expect(all).toHaveLength(6);
    for (const b of all) {
      expect(b.ready).toBe(false);
      expect(b.reason).toMatch(/B5|B6|R1-G3|B7|R1-G1/);
      expect(BANNED_LABELS).not.toContain(b.label);
      expect(b.label).not.toMatch(BANNED);
    }
    expect(all.find((b) => b.id === 'router.settle').label).not.toBe('Settle');
    const ok = entryButtons(g, 'step', { ready: () => ({ ok: true }) });
    expect(ok.every((b) => b.ready && b.reason === '')).toBe(true);
    expect(entryButtons(g, 'missing')).toEqual([]);
  });
});
