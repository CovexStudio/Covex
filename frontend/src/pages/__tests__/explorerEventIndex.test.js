import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../Explorer.jsx', import.meta.url), 'utf8');

describe('Explorer reviewed event index', () => {
  // R4-G10 (2026-11-23): the event index read is removed. The index stays empty.
  it('reads no event index and no events feed', () => {
    expect(source).not.toContain("apiUrl('/event-index')");
    expect(source).not.toContain("apiUrl('/events')");
    expect(source).toContain('useState(() => buildReviewedEventIndex([]))');
    expect(source).not.toContain('buildReviewedEventIndex(eventRows)');
  });
});
