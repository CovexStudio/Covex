import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { saveDeployedCovenant, studioSources, saveBuildCompile } from '../studioEntries.js';
import { loadClaimSite } from '../claimSite.js';

// Test fixture for the post-deploy screen: a deploy answer shaped like the
// backend's (deploy_tx_id, p2sh_address, redeem_script_hex) as BuildDeploy maps
// it into its result. Nothing is signed, sent, or fetched.
const FIXTURE_DONE = Object.freeze({
  tx: 'cd'.repeat(32),
  p2sh: 'kaspa:fixture',
  kas: 1,
  stakeSompi: '100000000',
  feeSompi: '2000',
  debitSompi: '100002000',
  redeem_script_hex: '51',
  secret: 'never-stored',
});
const SOURCE = 'pragma silverscript ^0.1.0;\ncontract FixtureLock(pubkey owner) {\n  entry release(sig s) { require(checkSig(s, owner)); }\n}';

function stubStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

beforeEach(() => {
  globalThis.localStorage = stubStorage();
  globalThis.sessionStorage = stubStorage();
});

describe('post-deploy screen opens Studio', () => {
  it('saves the funded covenant with origin deploy, never the secret', () => {
    const row = saveDeployedCovenant(FIXTURE_DONE, SOURCE);
    expect(row.origin).toBe('deploy');
    expect(row.redeemHex).toBe('51');
    expect(row.name).toBe('FixtureLock');
    expect(row.entries.map((e) => e.name)).toEqual(['release']);
    const raw = JSON.stringify(loadClaimSite(FIXTURE_DONE.tx));
    expect(raw).not.toContain('never-stored');
    expect(studioSources().map((r) => r.tx)).toEqual([FIXTURE_DONE.tx]);
  });

  it('a compile alone does not open Studio', () => {
    saveBuildCompile({ result: { script_hex: '51' }, source: SOURCE });
    expect(studioSources()).toEqual([]);
  });

  it('a result with no tx or redeem saves nothing', () => {
    expect(saveDeployedCovenant({ ...FIXTURE_DONE, tx: '' }, SOURCE)).toBeNull();
    expect(saveDeployedCovenant({ ...FIXTURE_DONE, redeem_script_hex: null }, SOURCE)).toBeNull();
    expect(studioSources()).toEqual([]);
  });

  it('BuildDeploy calls it on the deploy result', () => {
    const src = readFileSync(new URL('../../components/BuildDeploy.jsx', import.meta.url), 'utf8');
    expect(src).toContain('saveDeployedCovenant(done, source)');
  });
});
