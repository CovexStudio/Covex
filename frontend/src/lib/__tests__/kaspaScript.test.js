import { describe, expect, it } from 'vitest';
import { kaspaScriptArtifact, p2shLockHex } from '../kaspaScript.js';

describe('a pasted Kaspa redeem script', () => {
  it('keeps 0xa6 as data and rejects new proof locks', () => {
    expect(kaspaScriptArtifact('a6')).toMatchObject({ ok:false, error:expect.stringMatching(/historical/) });
    const accepted = kaspaScriptArtifact('01a6');
    expect(accepted.ok).toBe(true);
    expect(accepted.result.language).toBe('script');
    expect(accepted.result.script_hex).toBe('01a6');
    expect(accepted.result.exec_verified).toBe(false);
    expect(accepted.result.verification).toBe('unchecked');
    expect(accepted.result.lock_script_hex).toBe(p2shLockHex(new Uint8Array([0x01,0xa6])));
    expect(accepted.result.lock_script_hex.startsWith('aa20')).toBe(true);
    expect(accepted.result.lock_script_hex.endsWith('87')).toBe(true);
    expect(accepted.result.lock_script_hex).toHaveLength(70);
  });

  it('rejects an odd length and a non-hex buffer', () => {
    expect(kaspaScriptArtifact('a').ok).toBe(false);
    expect(kaspaScriptArtifact('pragma silverscript').ok).toBe(false);
    expect(kaspaScriptArtifact('').ok).toBe(false);
  });

  it('strips whitespace and a 0x prefix', () => {
    const accepted = kaspaScriptArtifact('0x51 87');
    expect(accepted.ok).toBe(true);
    expect(accepted.result.script_hex).toBe('5187');
  });
});
