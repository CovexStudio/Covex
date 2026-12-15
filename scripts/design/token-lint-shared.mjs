// token-lint-shared.mjs - the scan definition, shared by the gate and its baseline generator.
//
// One definition, two readers. If the gate counted literals one way and the generator another,
// the baseline would describe a scan nobody runs and the gate would grade against fiction.
import { readdirSync } from 'node:fs';
import path from 'node:path';

export const SRC_ROOT = path.join('frontend', 'src');
export const BASELINE_PATH = path.join('scripts', 'design', 'token-lint-baseline.json');

/** Files that define tokens, plus creator-facing content palettes. See the gate for the why. */
export const EXCLUDED = [
  'frontend/src/index.css',
  'frontend/src/lib/designPresets.js',
  'frontend/src/lib/puckConfig.jsx',
  'frontend/src/lib/puckFields.jsx',
  'frontend/src/lib/puckBlocks.jsx',
  'frontend/src/lib/puckShared.jsx',
  'frontend/src/lib/enforcement-palette.js',
  'frontend/src/lib/tierPalette.js',
  'frontend/src/lib/safeColor.js',
  // Starting-point snippets for the Studio code terminal: the file's own header says they are
  // "inserted into the editor and then belong to the creator entirely". The hexes are the
  // TEXT of creator-facing example code, not site chrome - tokenizing them would put
  // unresolvable var() references into snippets creators copy out whole. Same category as
  // designPresets/puckConfig above. Added 2026-08-23 during the baseline repair; flagged for
  // owner countersign in that session's report.
  'frontend/src/lib/terminalExamples.js',
];

export const LITERAL = /#[0-9a-fA-F]{3,8}\b|\brgba?\([^)]*\)|\bhsla?\([^)]*\)|\boklch\([^)]*\)/g;

export const relTo = (root, p) => path.relative(root, p).replace(/\\/g, '/');

export function walkSources(dir, out = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') walkSources(p, out); continue; }
    if (!/\.(jsx?|tsx?|css)$/.test(e.name)) continue;
    if (/__tests__|\.test\.|\.spec\./.test(p)) continue;
    out.push(p);
  }
  return out;
}
