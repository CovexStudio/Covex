import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The Atlas closing sentence links were 17px. min-h-11 makes each row 44px.
const SRC = readFileSync(fileURLToPath(new URL('../Atlas.jsx', import.meta.url)), 'utf8');

function linkBefore(label) {
  const at = SRC.indexOf(label);
  return SRC.slice(SRC.lastIndexOf('<Link', at), at);
}

describe('atlas build links', () => {
  it('keeps the closing sentence links at a 44px row', () => {
    const write = linkBefore('Write a covenant');
    const how = linkBefore('how Covex works');
    expect(write).toContain('to="/sandbox"');
    expect(how).toContain('to="/readme"');
    expect(write).toContain('inline-flex min-h-11 items-center');
    expect(how).toContain('inline-flex min-h-11 items-center');
    expect(SRC.match(/<summary className="min-h-11 py-3\.5 text-xs[^"]*">/g) || []).toHaveLength(2);
  });
});
