import { describe, expect, it } from 'vitest';
import { LINEAGE_SOURCE } from './covenantCatalog.js';
import { lineageCompileBody, lineageReading } from './lineageProgramCheck.js';

describe('710-byte program check', () => {
  it('keeps one entry and does not split or broadcast', () => {
    const body = lineageCompileBody(LINEAGE_SOURCE);
    expect(body.constructor_args.map((row) => row.value)).toEqual([4, 4, 1000]);
    expect(body).not.toHaveProperty('node_url');
    const reading = lineageReading({ success: true, script_hex: 'aa'.repeat(710) }, LINEAGE_SOURCE);
    expect(reading.compiles).toBe(true);
    expect(reading.bytes).toBe(710);
    expect(reading.entries).toBe(1);
    expect(reading.staysOneEntry).toBe(true);
    expect(reading.split).toBe(false);
    expect(reading.workers).toBe(0);
    expect(reading.broadcast).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.reason).toContain('stays one entry');
    expect(reading.reason).toContain('does not split it');
    expect(JSON.stringify(reading)).not.toContain('entry main');
    expect(JSON.stringify(body)).not.toContain('covenant-submit');
  });

  it('discards worker output when the source has two entries', () => {
    const source = 'pragma silverscript ^0.1.0;\n\ncontract Two() {\n    entry a() { require(true); }\n    entry b() { require(true); }\n}\n';
    const reading = lineageReading({ success: true, script_hex: 'aa' }, source);
    expect(reading.entries).toBe(2);
    expect(reading.staysOneEntry).toBe(false);
    expect(reading.split).toBe(false);
    expect(reading.workers).toBe(0);
    expect(reading.reason).toContain('does not split it');
    expect(JSON.stringify(reading)).not.toContain('entry a');
  });
});
