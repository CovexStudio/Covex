import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import CovenantSiteRail from '../components/CovenantSiteRail.jsx';
import { LINEAGE_SOURCE } from './covenantCatalog.js';
import { classifyRail, isCovenantTemplate } from './covenantRail.js';
import { buildStateFunding } from './genesisCovenant.js';
import { resolveSilverc } from './testPinnedBinaries.js';

const SILVERC = resolveSilverc();

describe.skipIf(!SILVERC)('lineage state program', () => {
  it('compiles past the 520-byte push and stays off the lock', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lineage-'));
    const sourcePath = join(dir, 'source.sil');
    const ctorPath = join(dir, 'ctor.json');
    const outPath = join(dir, 'out.json');
    writeFileSync(sourcePath, LINEAGE_SOURCE);
    writeFileSync(ctorPath, JSON.stringify([
      { kind: 'int', value: 4, data: 4 },
      { kind: 'int', value: 4, data: 4 },
      { kind: 'int', value: 1000, data: 1000 },
    ]));
    execFileSync(SILVERC, [sourcePath, '--constructor-args', ctorPath, '-o', outPath], { stdio: 'pipe' });
    const doc = JSON.parse(readFileSync(outPath, 'utf8'));
    const contract = doc.contracts.CovenantId;
    const bytecode = Uint8Array.from(contract.compiled.bytecode);
    expect(bytecode.length).toBe(710);
    expect(bytecode.length).toBeGreaterThan(520);
    expect(contract.entries.main.dispatch_tag).toBe('249d2ebf');
    expect(isCovenantTemplate(LINEAGE_SOURCE)).toBe(true);
    const rail = classifyRail(LINEAGE_SOURCE, { script_hex: Buffer.from(bytecode).toString('hex') });
    expect(rail.program).toBe('template');
    expect(rail.fundable).toBe(false);
    expect(rail.address).toBe('');
    expect(rail.stateScriptHex).toBe('');
    expect(rail.sentence).toContain('710 bytes');
    expect(rail.sentence).not.toContain('520-byte pre-activation push');
    expect(rail.sentence).toContain('does not build that transaction');
    const redeemHex = Buffer.from(bytecode).toString('hex');
    // The state-output builder now admits this redeem (SCRIPT_ELEMENT_LIMIT is
    // 1,000,000, pinned in genesisCovenant.test.js). The page still stays off
    // the lock: the rail is not fundable and the site rail does not offer funding.
    const html = renderToStaticMarkup(createElement(CovenantSiteRail, {
      source: LINEAGE_SOURCE,
      artifact: { script_hex: redeemHex },
    }));
    expect(html).toContain('data-testid="redeem-too-large"');
    expect(html).toContain('does not fund this redeem');
    expect(html).not.toContain('data-testid="state-funding"');
    expect(html).not.toContain('data-testid="covenant-state-script"');
    expect(html).not.toContain('kaspa:');
  });
});
