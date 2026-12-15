import { describe, expect, it } from 'vitest';
import {
  daaToApproxDuration,
  decodeBuildShare,
  encodeBuildShare,
  lockStory,
  opcodeStudioMap,
  rulesInSource,
} from '../buildStory.js';

const SIGNED = `pragma silverscript ^0.1.0;

contract Signed() {
    entry spend(sig s, pubkey owner) {
        require(checkSig(s, owner));
    }
}
`;

describe('buildStory', () => {
  it('reads a one-signature contract as a lock story', () => {
    const story = lockStory(SIGNED);
    expect(story.headline).toBe('One signature');
    expect(rulesInSource(SIGNED).map((fn) => fn.id)).toContain('signature');
  });

  it('maps CheckSig to a Studio Sign control', () => {
    const map = opcodeStudioMap(SIGNED);
    expect(map.some((row) => row.opcode === 'OpCheckSig' && row.studio === 'Sign')).toBe(true);
  });

  it('round-trips a build share token', () => {
    const token = encodeBuildShare(SIGNED);
    expect(decodeBuildShare(token).trim()).toBe(SIGNED.trim());
  });

  it('names 864000 DAA as about one day', () => {
    expect(daaToApproxDuration(864000)).toContain('1 day');
  });
});
