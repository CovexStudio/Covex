import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The rule-group row used to scroll sideways with a hidden bar and a right-edge
// fade. On a phone that hid Who signs and Another way out and cut Choices in half.
const SRC = readFileSync(fileURLToPath(new URL('../Sandbox.jsx', import.meta.url)), 'utf8');

describe('rule group chips', () => {
  it('wraps every group onto the page', () => {
    const start = SRC.indexOf('chipRowRef');
    const end = SRC.indexOf('aria-label="Rule groups"');
    const block = SRC.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(block).toContain('flex-wrap');
    expect(block).not.toContain('overflow-x-auto');
    expect(block).not.toContain('mask-image');
    expect(block).not.toContain('scrollbar-width');
  });
});
