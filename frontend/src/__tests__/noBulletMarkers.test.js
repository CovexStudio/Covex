import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Markers are banned in product source. The patterns are built here so this
// file does not itself contain a list marker or the bullet character.
const BULLET = '\u2022';
const DISC = 'list-' + 'disc';
const DECIMAL = 'list-' + 'decimal';
const INSIDE = 'list-' + 'inside';
const SQUARE = 'list-' + 'square';
const CSS_DISC = 'list-style:' + ' disc';
const CSS_DECIMAL = 'list-style:' + ' decimal';

const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIR = new Set(['__tests__', 'node_modules', 'dist']);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) walk(path, out);
    else if (/\.(jsx?|css)$/.test(name) && !/\.test\.(jsx?|mjs)$/.test(name)) out.push(path);
  }
  return out;
}

function hits(text, needle) {
  const lines = [];
  text.split('\n').forEach((line, i) => {
    if (line.includes(needle)) lines.push(i + 1);
  });
  return lines;
}

describe('no bullet markers', () => {
  const files = walk(srcRoot);

  it('finds source to scan', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it('keeps list markers and the bullet character out of product source', () => {
    const problems = [];
    for (const path of files) {
      const text = readFileSync(path, 'utf8');
      const found = [];
      for (const needle of [BULLET, DISC, DECIMAL, INSIDE, SQUARE, CSS_DISC, CSS_DECIMAL]) {
        const lines = hits(text, needle);
        if (lines.length) found.push(`${needle} @ ${lines.join(',')}`);
      }
      if (found.length) problems.push(`${path}: ${found.join('; ')}`);
    }
    expect(problems).toEqual([]);
  });
});
