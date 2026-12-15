// Owner t43u: visitors read the code, never notes about who built it or when. Public sources are
// published without comments, and nothing public or shown in Details names a bot or a dev batch.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { stripSilComments, DEV_NOTE } from '../publicSource.js';

const FE = resolve(__dirname, '../../../..');
const BOTS = /grokbot|covexx|covexstudio(?!@gmail\.com)|covexbot|\bbot\b/i;

function files(dir, ext) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...files(p, ext));
    else if (ext.some((x) => e.name.endsWith(x)) && !/\.bak/.test(e.name)) out.push(p);
  }
  return out;
}

describe('stripSilComments', () => {
  it('takes out line and block comments and keeps the code', () => {
    const src = '// Covex chess (grokbot3, 2026-11-25)\npragma silverscript ^0.1.0;\n\n/* notes\n   more */\ncontract A(int x) { // fee note\n    require(x > 0); /* inline */ require(x < 9);\n}\n';
    const out = stripSilComments(src);
    expect(out).toBe('pragma silverscript ^0.1.0;\n\ncontract A(int x) {\n    require(x > 0);   require(x < 9);\n}\n');
    expect(out).not.toMatch(BOTS);
  });
  it('leaves a // inside a string alone', () => {
    expect(stripSilComments('x = "a//b"; // gone\n')).toBe('x = "a//b";\n');
  });
  it('DEV_NOTE catches bot names and keeps the contact address', () => {
    expect(DEV_NOTE.test('MOVE_FEE (0.03 KAS since the grokbot3 batch)')).toBe(true);
    expect(DEV_NOTE.test('covexx publish')).toBe(true);
    expect(DEV_NOTE.test('mail covexstudio@gmail.com')).toBe(false);
  });
});

describe('public sources and specs carry no dev notes', () => {
  const pub = join(FE, 'public');
  const sil = files(join(pub, 'covenant-src'), ['.sil']);
  const specs = files(join(pub, 'covenant-spec'), ['.json']);
  it('finds the published files', () => {
    expect(sil.length).toBeGreaterThan(5);
    expect(specs.length).toBeGreaterThan(5);
  });
  it('no public source names a bot or holds a comment', () => {
    for (const f of sil) {
      const t = readFileSync(f, 'utf8');
      expect(t, f).not.toMatch(BOTS);
      expect(stripSilComments(t), f).toBe(t.endsWith('\n') ? t : `${t}\n`);
    }
  });
  it('no spec, manifest or public notice names a bot', () => {
    for (const f of [...specs, join(pub, 'covenant-src', 'manifest.json'), join(pub, 'fonts', 'sites', 'OFL-NOTICE.txt'), join(pub, 'sw.js')].filter(existsSync)) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(BOTS);
    }
  });
  it('the Details code never prints a bot name', () => {
    for (const p of ['components/details/DetailsSheet.jsx', 'components/details/CompiledCode.jsx', 'components/details/CovenantDetails.jsx', 'components/details/EventDetails.jsx']) {
      const code = readFileSync(join(FE, 'src', p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(code, p).not.toMatch(BOTS);
    }
  });
});
