import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Owner rule: these strings must never appear as the visible text of a button.
const BANNED_PHRASE = /\b(Sign and spend|Open event|Open pool|Spend this covenant|Continue to fund)\b/i;
const BANNED_WORD = /(^|[^A-Za-z])(Lock|Settle|Refund)([^A-Za-z]|$)/;

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.') || name.endsWith('.bak') || name.includes('.bak-')) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name === 'node_modules' || name === '__tests__') continue;
      walk(p, out);
    } else if (/\.(js|jsx|ts|tsx)$/.test(name) && !/\.test\./.test(name)) {
      out.push(p);
    }
  }
  return out;
}

function stripTags(s) {
  return s.replace(/<[^>]+>/g, ' ');
}

function literals(inner) {
  const found = [];
  const src = stripTags(inner);
  for (const m of src.matchAll(/['"`]([^'"`]*?)['"`]/g)) found.push(m[1]);
  const plain = src.replace(/\{[\s\S]*?\}/g, ' ').replace(/\s+/g, ' ').trim();
  if (plain) found.push(plain);
  return found;
}

function bannedHit(text) {
  const t = String(text || '').replace(/\$\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (BANNED_PHRASE.test(t)) return t;
  if (BANNED_WORD.test(t)) return t;
  return '';
}

function buttonInners(src) {
  const inners = [];
  const re = /<(button|Button)\b[^>]*>([\s\S]*?)<\/\1>/g;
  let m;
  while ((m = re.exec(src))) inners.push(m[2]);
  return inners;
}

describe('banned button labels', () => {
  it('do not appear in rendered button text anywhere in the site source', () => {
    const files = walk(ROOT);
    const hits = [];
    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      const rel = relative(ROOT, file).replaceAll('\\', '/');
      for (const inner of buttonInners(src)) {
        for (const text of literals(inner)) {
          const hit = bannedHit(text);
          if (hit) hits.push(`${rel} button: ${hit}`);
        }
      }
      for (const m of src.matchAll(/\bbutton:\s*['`]([^'`]*?)['`]/g)) {
        const hit = bannedHit(m[1]);
        if (hit) hits.push(`${rel} button prop: ${hit}`);
      }
      // Action-map labels that buttons render as {b.label}. Form field labels and imports are not buttons.
      if (/(^|\/)(Recover\.jsx|nightReveal\.js|studioOpcodeKit\.js)$/.test(rel) || /KIND_BRANCHES\s*=/.test(src)) {
        for (const m of src.matchAll(/\blabel:\s*'([^']*)'/g)) {
          const hit = bannedHit(m[1]);
          if (hit) hits.push(`${rel} label: ${hit}`);
        }
        for (const m of src.matchAll(/\blabel:\s*`([^`]*)`/g)) {
          const hit = bannedHit(m[1]);
          if (hit) hits.push(`${rel} label: ${hit}`);
        }
      }
    }
    expect(hits, hits.join('\n')).toEqual([]);
  });
});
