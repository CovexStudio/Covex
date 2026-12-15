// CC-COVER (grokbot2): the card image rules Deploy applies before anything is signed, the same
// ones the server's review_cover applies: PNG, JPEG or WebP, at most 600 KB, at least 480 by 240,
// at most 4096 on a side, wider than tall and at most 3 to 1.
import { describe, it, expect } from 'vitest';
import { coverProblem, COVER_MAX, COVER_TYPES } from '../StudioPublish.jsx';

const ok = { type: 'image/png', size: 120_000, width: 1200, height: 600 };

describe('card image rules', () => {
  it('takes a PNG, JPEG or WebP that fits every rule', () => {
    for (const type of COVER_TYPES) expect(coverProblem({ ...ok, type })).toBe('');
    expect(coverProblem({ ...ok, width: 480, height: 240 })).toBe('');
    expect(coverProblem({ ...ok, width: 900, height: 300 })).toBe('');
    expect(coverProblem({ ...ok, size: COVER_MAX })).toBe('');
  });

  it('rejects other file types', () => {
    expect(coverProblem({ ...ok, type: 'image/gif' })).toBe('');
    expect(coverProblem({ ...ok, type: 'image/svg+xml' })).toMatch(/PNG, JPEG, WebP or GIF/);
  });

  it('rejects a file over 600 KB or an empty one', () => {
    expect(COVER_MAX).toBe(600 * 1024);
    expect(coverProblem({ ...ok, size: COVER_MAX + 1 })).toMatch(/at most 600 KB/);
    expect(coverProblem({ ...ok, size: 0 })).toMatch(/at most 600 KB/);
  });

  it('rejects an image below 480 by 240 or above 4096 on a side', () => {
    expect(coverProblem({ ...ok, width: 479, height: 240 })).toMatch(/at least 480 by 240/);
    expect(coverProblem({ ...ok, width: 600, height: 239 })).toMatch(/at least 480 by 240/);
    expect(coverProblem({ ...ok, width: 4097, height: 2000 })).toMatch(/at most 4096/);
  });

  it('rejects a square or tall image and one wider than 3 to 1', () => {
    expect(coverProblem({ ...ok, width: 600, height: 600 })).toMatch(/wider than it is tall/);
    expect(coverProblem({ ...ok, width: 600, height: 800 })).toMatch(/wider than it is tall/);
    expect(coverProblem({ ...ok, width: 901, height: 300 })).toMatch(/three times as wide/);
  });
});
