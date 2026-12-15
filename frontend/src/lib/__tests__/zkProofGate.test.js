import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ZK_COMMENT_REFUSAL,
  ZK_DUMMY_REFUSAL,
  ZK_OPCODE_REFUSAL,
  ZK_SUBMITTED_REFUSAL,
  isEmptyOrDummyProof,
  scriptExecutesZkPrecompile,
  sourceHasProofCheck,
  sourceWithoutProofCheck,
  zkSuccessRefusal,
} from '../zkProofGate.js';
import { isExecVerified } from '../execVerify.js';

const at = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const text = (rel) => readFileSync(at(rel), 'utf8');

describe('zk proof refusal', () => {
  it('classifies empty and dummy proofs, and still refuses a long hex', () => {
    for (const sample of ['', '   ', null, undefined, '00', '0x00', 'dummy', 'aa', 'deadbeef', '00'.repeat(40), 'aa'.repeat(40)]) {
      expect(isEmptyOrDummyProof(sample), String(sample)).toBe(true);
    }
    for (const sample of ['', '   ', null, '00', '0x00', 'dummy', 'aa', 'deadbeef', '00'.repeat(40), 'aa'.repeat(40)]) {
      expect(zkSuccessRefusal({ proof: sample }), String(sample)).toBe(ZK_DUMMY_REFUSAL);
    }
    expect(zkSuccessRefusal({})).toBe(null);
    const long = 'ab'.repeat(40);
    expect(isEmptyOrDummyProof(long)).toBe(false);
    expect(zkSuccessRefusal({ proof: long })).toBe(ZK_SUBMITTED_REFUSAL);
    expect(ZK_SUBMITTED_REFUSAL).not.toContain('empty proof');
  });

  it('refuses a comment-only proof check and an executed 0xa6, and leaves a normal script alone', () => {
    expect(sourceHasProofCheck('// ZkKey: abcd\ncontract P() {}\n')).toBe(true);
    expect(sourceHasProofCheck('Covenant P {\n  ;; Verifier: cafe\n}\n')).toBe(true);
    expect(zkSuccessRefusal({ source: '// ZkKey: 00\n' })).toBe(ZK_COMMENT_REFUSAL);
    expect(sourceWithoutProofCheck('// ZkKey: abcd\ncontract P() {}\n')).toBe('contract P() {}\n');
    expect(sourceWithoutProofCheck('Covenant P {\n  ;; Verifier: cafe\n}\n')).toBe('Covenant P {\n}\n');
    expect(scriptExecutesZkPrecompile('a6')).toBe(true);
    expect(scriptExecutesZkPrecompile('01a6')).toBe(false);
    expect(scriptExecutesZkPrecompile('01a6a6')).toBe(true);
    expect(zkSuccessRefusal({ scriptHex: 'a6' })).toBe(ZK_OPCODE_REFUSAL);
    expect(zkSuccessRefusal({
      source: 'pragma silverscript ^0.1.0;\ncontract Owned() { entry spend() { require(true); } }\n',
      scriptHex: '51',
    })).toBe(null);
  });

  it('never stamps a refused body as exec-verified', () => {
    const refused = {
      success: false,
      exec_verified: false,
      verification: 'unchecked',
      error: zkSuccessRefusal({ proof: '' }),
    };
    expect(isExecVerified(refused)).toBe(false);
    expect(refused.error).not.toMatch(/ZK ready|ZK live/i);
  });

  it('shows the proof refusal only when a verifying-key comment is in the source', () => {
    const sandbox = text('../../pages/Sandbox.jsx');
    expect(sandbox).toContain('Remove the verifying-key comment');
    expect(sandbox).toContain('{ZK_COMMENT_REFUSAL}');
    expect(sandbox).toContain('{zkComment ? (');
    expect(sandbox).not.toContain('The switch stays off.');
    expect(sandbox).not.toContain('Proof check is unavailable for this source');
    expect(sandbox).not.toContain('title="Proof check"');
    expect(sandbox).not.toContain('A constructed proof is required');
    expect(text('../zkProofGate.js')).not.toContain('A constructed proof is required');
    expect(sandbox).not.toMatch(/ZK ready|ZK live/i);
    const terminal = text('../../components/SilverTerminal.jsx');
    expect(terminal).toContain('zkSuccessRefusal');
    const job = text('../../pages/ZkMarketJob.jsx');
    expect(job).not.toContain('Proof accepted');
  });
});
