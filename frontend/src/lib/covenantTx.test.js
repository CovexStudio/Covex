import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LINEAGE_SOURCE } from './covenantCatalog.js';
import { exportProject } from './covenantProjectFile.js';
import { AMOUNT_REDEEM_HEX, unsignedAmountTx } from './covenantTx.js';
import { resolveSilverc } from './testPinnedBinaries.js';

const SILVERC = resolveSilverc();

const AMOUNT_LOCK = 'aa20be1d559d79f2df9040597055373c1ce8a70f0e2ad721d2985b36b60f732ce6db87';

describe.skipIf(!SILVERC)('unsigned amount-state transaction', () => {
  it('matches the pinned compiler redeem and the engine lock', () => {
    const dir = mkdtempSync(join(tmpdir(), 'amount-tx-'));
    writeFileSync(join(dir, 'source.sil'), LINEAGE_SOURCE);
    writeFileSync(join(dir, 'ctor.json'), JSON.stringify([
      { kind: 'int', value: 4, data: 4 },
      { kind: 'int', value: 4, data: 4 },
      { kind: 'int', value: 1000, data: 1000 },
    ]));
    execFileSync(SILVERC, [
      join(dir, 'source.sil'),
      '--constructor-args',
      join(dir, 'ctor.json'),
      '-o',
      join(dir, 'out.json'),
    ], { stdio: 'pipe' });
    const doc = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
    const bytes = doc.contracts.CovenantId.compiled.bytecode;
    expect(Buffer.from(bytes).toString('hex')).toBe(AMOUNT_REDEEM_HEX);
    expect(bytes.length).toBe(710);
  });

  it('builds keep and lower with no signature and refuses 1001 first', () => {
    const keep = unsignedAmountTx(1000);
    const lower = unsignedAmountTx(900);
    expect(keep.ok).toBe(true);
    expect(keep.signed).toBe(false);
    expect(keep.broadcast).toBe(false);
    expect(keep.fundable).toBe(false);
    expect(keep.version).toBe(0);
    expect(keep.covenantId).toBe('07'.repeat(32));
    expect(keep.input.stateAmount).toBe(1000);
    expect(keep.output.stateAmount).toBe(1000);
    expect(keep.input.scriptHex).toBe(AMOUNT_LOCK);
    expect(keep.output.scriptHex).toBe(AMOUNT_LOCK);
    expect(keep.witnessHex).toBe('08e80300000000000004249d2ebf');
    expect(keep.sighashHex).toMatch(/^[0-9a-f]{64}$/);
    expect(lower.ok).toBe(true);
    expect(lower.witnessHex).toBe('08840300000000000004249d2ebf');
    expect(lower.output.stateAmount).toBe(900);
    expect(lower.output.scriptHex).not.toBe(AMOUNT_LOCK);
    expect(lower.sighashHex).toMatch(/^[0-9a-f]{64}$/);
    expect(lower.sighashHex).not.toBe(keep.sighashHex);
    expect(lower.reason).toContain('does not submit it');
    const high = unsignedAmountTx(1001);
    expect(high.ok).toBe(false);
    expect(high.signed).toBe(false);
    expect(high.broadcast).toBe(false);
    expect(high.sighashHex).toBe('');
    expect(high.reason).toContain('above the input state');
    const file = JSON.parse(exportProject([{ title: 'Amount state', source: LINEAGE_SOURCE }]));
    expect(file.deploys).toBe(false);
    expect(file.fundable).toBe(false);
  });
});

describe('amount fixture boundaries', () => {
  it('does not round a fractional string or accept scientific notation as a supported fixture', () => {
    for(const amount of ['900.000000000000001','1e3','900.0','+1000',Number.MAX_SAFE_INTEGER+1]) {
      expect(unsignedAmountTx(amount).ok).toBe(false);
    }
    expect(unsignedAmountTx('900').ok).toBe(true);
    expect(unsignedAmountTx(1000n).ok).toBe(true);
  });
});
