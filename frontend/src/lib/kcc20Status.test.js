import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { humanizeCovenantType } from './covenantType.js';
import { KCC20_BYTES_ERROR, KCC20_COMPILER_ERROR, kcc20CompareBodies, kcc20CompareReading, kcc20CompileBody, kcc20CompileReading, kcc20Status } from './kcc20Status.js';

const SOURCE = new URL('./fixtures/kcc20/KCC20.sil', import.meta.url);
const SILVERC = process.env.COVEX_SILVERC || '/usr/local/bin/silverc';
// This check runs the pinned compiler. Without it on this machine the compiler half is skipped.
const HAS_SILVERC = existsSync(SILVERC);

function compile(ctor) {
  const dir = mkdtempSync(join(tmpdir(), 'kcc20-'));
  const ctorPath = join(dir, 'ctor.json');
  const outPath = join(dir, 'out.json');
  writeFileSync(ctorPath, JSON.stringify(ctor));
  try {
    execFileSync(SILVERC, [
      SOURCE.pathname,
      '--constructor-args',
      ctorPath,
      '-o',
      outPath,
    ], { stdio: 'pipe' });
    return '';
  } catch (error) {
    return `${error.stdout || ''}${error.stderr || ''}`;
  }
}

describe('KCC-20 reference', () => {
  it.skipIf(!HAS_SILVERC)('records the pinned compiler error and does not offer a token button', () => {
    const zeros = (n) => ({ kind: 'bytes', value: Array(n).fill(0), data: Array(n).fill(0) });
    const int0 = { kind: 'int', value: 0, data: 0 };
    const asInt = compile([zeros(32), int0, zeros(32), int0, int0, zeros(32), zeros(32)]);
    const asBytes = compile([zeros(32), int0, zeros(32), zeros(1), zeros(1), zeros(32), zeros(32)]);
    expect(asInt).toContain(KCC20_COMPILER_ERROR);
    expect(asBytes).toContain(KCC20_BYTES_ERROR);
    const status = kcc20Status();
    expect(status.offersTokenButton).toBe(false);
    expect(status.compiles).toBe(false);
    expect(status.posts).toBe(false);
    expect(status.fundable).toBe(false);
    expect(status.broadcast).toBe(false);
    expect(status.sentence).toContain(KCC20_COMPILER_ERROR);
    expect(status.sentence).toContain('does not offer a token button');
    expect(status.sentence).toContain('KRC-20 stays an indexer record');
    expect(humanizeCovenantType('krc-20')).toBe('KRC-20 Token');
    expect(humanizeCovenantType('krc-20-transfer')).toBe('KRC-20 Transfer');
    const body = kcc20CompileBody('contract KCC20() { entry hold() { require(true); } }');
    expect(body.constructor_args[3]).toEqual({ kind: 'byte', value: 0, data: 0 });
    expect(body.constructor_args[4]).toEqual({ kind: 'byte', value: 0, data: 0 });
    expect(body).not.toHaveProperty('node_url');
    const source = execFileSync('cat', [SOURCE.pathname], { encoding: 'utf8' });
    const accepted = compile(kcc20CompileBody(source).constructor_args);
    expect(accepted).toBe('');
    const reading = kcc20CompileReading({ success: false, compiler_message: KCC20_COMPILER_ERROR });
    expect(reading.compiles).toBe(false);
    expect(reading.byteConstructor).toBe(false);
    expect(reading.offersTokenButton).toBe(false);
    expect(reading.bytesError).toBe(KCC20_BYTES_ERROR);
    expect(reading.reason).toContain('The byte constructor fails.');
    expect(reading.broadcast).toBe(false);
    expect(reading.reason).toContain(KCC20_COMPILER_ERROR);
    expect(reading.reason).toContain('does not offer a token button');
    const ok = kcc20CompileReading({ success: true, script_hex: 'aa'.repeat(4031) });
    expect(ok.compiles).toBe(true);
    expect(ok.bytes).toBe(4031);
    expect(ok.byteConstructor).toBe(true);
    expect(ok.offersTokenButton).toBe(false);
    expect(ok.fundable).toBe(false);
    expect(ok.broadcast).toBe(false);
    expect(ok.reason).toContain('does not offer a token button');
    const compared = kcc20CompareBodies('contract KCC20(byte a, byte b) {}');
    expect(compared.byte.constructor_args[3].kind).toBe('byte');
    expect(compared.int.constructor_args[3].kind).toBe('int');
    expect(compared.bytes.constructor_args[3].kind).toBe('bytes');
    expect(JSON.stringify(compared)).not.toContain('node_url');
    const split = kcc20CompareReading(
      { success: true, script_hex: 'aa'.repeat(4031) },
      { success: false, compiler_message: KCC20_COMPILER_ERROR },
      { success: false, compiler_message: KCC20_BYTES_ERROR },
    );
    expect(split.compiles).toBe(true);
    expect(split.bytes).toBe(4031);
    expect(split.byteConstructor).toBe(true);
    expect(split.intConstructor).toBe(false);
    expect(split.bytesConstructor).toBe(false);
    expect(split.intMessage).toContain('cannot convert artifact int to byte');
    expect(split.bytesMessage).toContain('cannot convert artifact bytes to byte');
    expect(split.offersTokenButton).toBe(false);
    expect(split.fundable).toBe(false);
    expect(split.broadcast).toBe(false);
  });
});
