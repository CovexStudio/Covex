import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ScriptDeployRecord from '../components/ScriptDeployRecord.jsx';
import { PRODUCT_DEPLOY_KINDS } from './productDeployAvailability.js';
import {
  PINNED_SILVERC_PREFIX,
  PINNED_SILVERC_SHA256,
  acceptScriptDeploy,
} from './scriptDeploy.js';
import { resolveSilverc } from './testPinnedBinaries.js';

const SILVERC = resolveSilverc();
const SOURCE = `pragma silverscript ^0.1.0;

contract OneDeploy() {
    entry spend() {
        require(true);
    }
}
`;

function compilePinned() {
  const dir = mkdtempSync(join(tmpdir(), 'script-deploy-'));
  const sourcePath = join(dir, 'source.sil');
  const outPath = join(dir, 'out.json');
  writeFileSync(sourcePath, SOURCE);
  execFileSync(SILVERC, [sourcePath, '-o', outPath], { stdio: 'pipe' });
  return JSON.parse(readFileSync(outPath, 'utf8'));
}

describe.skipIf(!SILVERC)('one script deploy', () => {
  it('accepts pinned SilverScript and a raw redeem as the same unsigned deploy', () => {
    const bin = readFileSync(SILVERC);
    expect(createHash('sha256').update(bin).digest('hex')).toBe(PINNED_SILVERC_SHA256);
    expect(PINNED_SILVERC_SHA256.startsWith(PINNED_SILVERC_PREFIX)).toBe(true);
    const doc = compilePinned();
    const contract = doc.contracts.OneDeploy;
    const redeemHex = Buffer.from(contract.compiled.bytecode).toString('hex');
    const silver = acceptScriptDeploy({
      kind: 'silverscript',
      redeemHex,
      abi: doc,
      compilerRevision: PINNED_SILVERC_SHA256,
    });
    expect(silver.ok).toBe(true);
    expect(silver.deploy.source).toBe('silverscript');
    expect(silver.deploy.compilerRevision).toBe(PINNED_SILVERC_PREFIX);
    expect(silver.deploy.contractName).toBe('OneDeploy');
    expect(silver.deploy.entrypoints.map((entry) => entry.name)).toEqual(['spend']);
    expect(silver.deploy.entrypoints[0].dispatchTag).toMatch(/^[0-9a-f]{8}$/);
    expect(silver.deploy.address.startsWith('kaspa:')).toBe(true);
    expect(silver.deploy.fundable).toBe(false);
    expect(silver.deploy.submit).toBe(false);
    expect(silver.deploy.sendsKas).toBe(false);
    expect(silver.deploy.transactionId).toBe('');
    expect(silver.deploy.exec_verified).toBe(false);
    expect(silver.deploy.sentence).toContain('does not send KAS');
    const prefix = acceptScriptDeploy({
      kind: 'silverscript',
      redeemHex,
      abi: doc,
      compilerRevision: PINNED_SILVERC_PREFIX,
    });
    expect(prefix.ok).toBe(true);
    expect(prefix.deploy.transactionId).toBe('');
    const raw = acceptScriptDeploy({
      kind: 'redeem',
      redeemHex: '51',
      entrypoints: 'spend, refund',
    });
    expect(raw.ok).toBe(true);
    expect(raw.deploy.source).toBe('redeem');
    expect(raw.deploy.compilerRevision).toBe('');
    expect(raw.deploy.entrypoints.map((entry) => entry.name)).toEqual(['spend', 'refund']);
    expect(raw.deploy.fundable).toBe(false);
    expect(raw.deploy.submit).toBe(false);
    expect(raw.deploy.sendsKas).toBe(false);
    expect(raw.deploy.transactionId).toBe('');
    expect(raw.deploy.address.startsWith('kaspa:')).toBe(true);
    expect(Object.keys(silver.deploy).sort()).toEqual(Object.keys(raw.deploy).sort());
    const html = renderToStaticMarkup(createElement(ScriptDeployRecord, { record: raw }));
    expect(html).toContain('data-testid="script-deploy"');
    expect(html).toContain('data-sends-kas="0"');
    expect(html).toContain('does not send KAS');
    expect(html).toContain('data-entrypoint="spend"');
    expect(html).not.toContain('transaction');
    expect(PRODUCT_DEPLOY_KINDS).toHaveLength(15);
    expect(PRODUCT_DEPLOY_KINDS).not.toContain('script_deploy');
  });

  it('refuses a different compiler, a missing revision, a long program, and an invented entry', () => {
    const doc = {
      contracts: {
        OneDeploy: {
          entries: { spend: { dispatch_tag: '18fef14c', params: [] } },
        },
      },
    };
    expect(acceptScriptDeploy({
      kind: 'silverscript',
      redeemHex: '51',
      abi: doc,
      compilerRevision: '',
    }).error).toContain('does not name the compiler revision');
    expect(acceptScriptDeploy({
      kind: 'silverscript',
      redeemHex: '51',
      abi: doc,
      compilerRevision: 'aa'.repeat(32),
    }).error).toContain('different compiler');
    expect(acceptScriptDeploy({
      kind: 'silverscript',
      redeemHex: '51',
      abi: doc,
      compilerRevision: PINNED_SILVERC_PREFIX,
      entrypoints: 'other',
    }).error).toContain('do not match');
    expect(acceptScriptDeploy({
      kind: 'redeem',
      redeemHex: '51',
      entrypoints: '',
    }).error).toContain('does not invent one');
    expect(acceptScriptDeploy({
      kind: 'redeem',
      redeemHex: '51',
      entrypoints: 'spend',
      compilerRevision: PINNED_SILVERC_PREFIX,
    }).error).toContain('does not carry a compiler revision');
    // R1-G4: 520 bytes is no longer a limit. A 521-byte program is accepted;
    // one past the 1,000,000-byte element limit is still refused.
    const past520 = acceptScriptDeploy({
      kind: 'redeem',
      redeemHex: 'ab'.repeat(521),
      entrypoints: 'spend',
      covenantTemplate: true,
    });
    expect(past520.ok).toBe(true);
    const over = acceptScriptDeploy({
      kind: 'redeem',
      redeemHex: 'ab'.repeat(1_000_001),
      entrypoints: 'spend',
      covenantTemplate: true,
    });
    expect(over.ok).toBe(false);
    expect(over.deploy).toBeNull();
    expect(over.error).toContain('does not build that transaction');
    expect(over.error).not.toContain('520-byte pre-activation push');
    const closed = renderToStaticMarkup(createElement(ScriptDeployRecord, { record: over }));
    expect(closed).toContain('data-deploy-open="0"');
    expect(closed).not.toContain('kaspa:');
  });
});
