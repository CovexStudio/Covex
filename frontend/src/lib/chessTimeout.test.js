import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveSilverc } from './testPinnedBinaries.js';

const SILVERC = resolveSilverc();
const ROOT = join(import.meta.dirname, '../../../covenant/chess');

function compile(name, ctor) {
  const dir = mkdtempSync(join(tmpdir(), 'chess-page-'));
  const source = readFileSync(join(ROOT, name), 'utf8');
  writeFileSync(join(dir, 'source.sil'), source);
  writeFileSync(join(dir, 'ctor.json'), JSON.stringify(ctor));
  try {
    execFileSync(SILVERC, [
      join(dir, 'source.sil'),
      '--constructor-args',
      join(dir, 'ctor.json'),
      '-o',
      join(dir, 'out.json'),
    ], { stdio: 'pipe' });
  } catch (error) {
    return { ok: false, error: `${error.stderr || error.message}` };
  }
  const doc = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
  return { ok: true, doc };
}

const bytes = { kind: 'bytes', value: Array(32).fill(17), data: Array(32).fill(17) };
const int = (value) => ({ kind: 'int', value, data: value });

describe.skipIf(!SILVERC)('checked-in chess sources', () => {
  it('compiles ChessTimeout when the keys are pubkey', () => {
    const result = compile('ChessTimeout.sil', [bytes, int(100), int(900), int(100), bytes]);
    expect(result.ok).toBe(true);
    const bytesOut = result.doc.contracts.ChessTimeout.compiled.bytecode;
    expect(bytesOut.length).toBe(82);
    expect(result.doc.contracts.ChessTimeout.entries.claim.dispatch_tag).toBe('dd9ab092');
  });

  it('compiles the split chess entries', () => {
    const source = readFileSync(join(ROOT, 'ChessMatch.sil'), 'utf8');
    expect(source).not.toContain('tx.daa >= lastDaa + whiteLeft ||');
    const result = compile('ChessMatch.sil', [
      bytes, bytes, bytes, int(1000), int(1), int(18000), int(18000),
    ]);
    expect(result.ok).toBe(true);
    const script = result.doc.contracts.ChessMatch.compiled.bytecode;
    expect(script.length).toBe(519);
    const entries = result.doc.contracts.ChessMatch.entries;
    expect(entries.whiteTimeout.dispatch_tag).toBe('6658071a');
    expect(entries.blackTimeout.dispatch_tag).toBe('b45263f2');
    expect(entries.resign.dispatch_tag).toBe('bd95e36a');
    expect(entries.draw.dispatch_tag).toBe('b5521e65');
  });
});
