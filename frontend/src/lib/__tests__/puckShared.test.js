import { describe, expect, it } from 'vitest';
import { liveShown, resolveTokens } from '../puckShared.jsx';

describe('liveShown', () => {
  it('returns the resolved value when the live map has it', () => {
    expect(liveShown('{{total_locked}}', { total_locked: '1 KAS' })).toBe('1 KAS');
    expect(liveShown('Open', { status: 'Active' })).toBe('Open');
  });

  it('hides unresolved tokens instead of printing {{tip_daa}}', () => {
    expect(liveShown('{{tip_daa}}', { name: 'Lock' })).toBe('');
    expect(liveShown('{{tip_daa}}', { tip_daa: '' })).toBe('');
    expect(liveShown('{{tip_daa}}', null)).toBe('');
    expect(resolveTokens('{{tip_daa}}', { tip_daa: '' })).toBe('{{tip_daa}}');
  });
});
