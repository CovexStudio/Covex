import { describe, it, expect } from 'vitest';
import {
  setResolution,
  declaredKeys,
  declaredThreshold,
  declaredResolution,
  MINIMAL_COVENANT,
} from '../silverSource.js';

// MANY resolvers, ONE proof. The asymmetry is the platform's: the covenant
// config models a multi provider with providers[] and a threshold, and the
// deploy path takes pubkeys_hex[] + required (a real k-of-n), while the proof
// side carries a single circuit and a single verification key end to end.
describe('several resolvers with a quorum', () => {
  it('writes every resolver on ONE Key line, because the parser reads only the first match', () => {
    const src = setResolution(MINIMAL_COVENANT, 'oracle', { keys: ['aa', 'bb', 'cc'], threshold: 2 });
    expect(src.match(/;; Key:/g)).toHaveLength(1);
    expect(declaredKeys(src)).toEqual(['aa', 'bb', 'cc']);
  });

  it('records the quorum and reads it back', () => {
    const src = setResolution(MINIMAL_COVENANT, 'oracle', { keys: ['aa', 'bb', 'cc'], threshold: 2 });
    expect(declaredThreshold(src)).toBe(2);
    expect(src).toContain(';; Threshold: 2');
    expect(declaredResolution(src)).toBe('oracle');
  });

  it('clamps a quorum that could never be met, in both directions', () => {
    const tooBig = setResolution(MINIMAL_COVENANT, 'oracle', { keys: ['aa', 'bb'], threshold: 9 });
    expect(declaredThreshold(tooBig)).toBe(2);
    const tooSmall = setResolution(MINIMAL_COVENANT, 'oracle', { keys: ['aa', 'bb'], threshold: 0 });
    expect(declaredThreshold(tooSmall)).toBe(2); // 0 is not a quorum; falls back to all
  });

  it('omits the threshold for a single resolver, where it would mean nothing', () => {
    const one = setResolution(MINIMAL_COVENANT, 'oracle', { keys: ['aa'], threshold: 1 });
    expect(one).not.toContain(';; Threshold:');
    expect(declaredKeys(one)).toEqual(['aa']);
  });

  it('still accepts a bare string, so existing callers keep working', () => {
    const src = setResolution(MINIMAL_COVENANT, 'oracle', 'deadbeef');
    expect(declaredKeys(src)).toEqual(['deadbeef']);
  });

  it('replaces the whole resolver set rather than stacking directives', () => {
    const first = setResolution(MINIMAL_COVENANT, 'oracle', { keys: ['aa', 'bb'], threshold: 2 });
    const second = setResolution(first, 'oracle', { keys: ['cc'], threshold: 1 });
    expect(declaredKeys(second)).toEqual(['cc']);
    expect(second.match(/;; Key:/g)).toHaveLength(1);
    expect(second).not.toContain(';; Threshold:');
  });

  it('clears keys and threshold together when resolution is removed', () => {
    const on = setResolution(MINIMAL_COVENANT, 'oracle', { keys: ['aa', 'bb'], threshold: 2 });
    const off = setResolution(on, null);
    expect(declaredKeys(off)).toEqual([]);
    expect(declaredThreshold(off)).toBe(null);
    expect(off).toContain('Covenant MyCovenant {');
  });
});

// The proof directive is GONE, on both sides. setResolution had a second mode that wrote
// ';; Verifier:' lines, and this block covered how several of them rode one line. The mode,
// the readers and backend/src/compiler.rs's half of the grammar were all deleted on
// 2026-09-07, so what is worth pinning now is the absence: an old caller passing the proof
// mode must produce a plain oracle directive and no verifier line, never a source that
// declares something the compiler does not read.
describe('the proof directive is gone from the grammar', () => {
  it('writes no Verifier line whatever an old caller passes', () => {
    const many = setResolution(MINIMAL_COVENANT, 'zk', { keys: ['vk1', 'vk2', 'vk3'] });
    expect(many).not.toContain(';; Verifier:');
    expect(many).not.toContain('ZK Proof');
    const bare = setResolution(MINIMAL_COVENANT, 'zk', 'vk1');
    expect(bare).not.toContain(';; Verifier:');
  });

  it('exports no verifier reader at all, so nothing can read a directive back', async () => {
    const mod = await import('../silverSource.js');
    expect(mod.declaredVerifier).toBeUndefined();
    expect(mod.declaredVerifiers).toBeUndefined();
  });
});
