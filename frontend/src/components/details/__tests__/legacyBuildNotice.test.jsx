import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { RegistryBuildNotice } from '../CovenantDetails.jsx';
import { versionsForRow } from '../../../lib/legacySourceMatch.js';

const pinned = '31'.repeat(32);
const rebuilt = '48'.repeat(32);
const historical = {
  source_sha256: '17'.repeat(32), source_url: '/covenant-src/v/' + '17'.repeat(32) + '.sil',
  legacy: true, per_instance: true, verified: false, create_closed: true,
  pin_template_hash: pinned, compiled_template_hash: rebuilt, checks: [{ ok: false }],
};
const current = {
  ...historical, legacy: false, create_closed: false, verified: true,
  compiled_template_hash: pinned, checks: [
    { ok: true, want: historical.source_sha256, got: historical.source_sha256 },
    { ok: true, want: pinned, got: pinned },
  ],
};
const notice = version => renderToStaticMarkup(<RegistryBuildNotice version={version}/>);

describe('Historical build disclosure', () => {
  it('distinguishes registry and compiler digests while preserving independent output inspection', () => {
    const html = notice(historical);
    expect(html).toContain('role="status"');
    expect(html).toContain('Archived build mismatch');
    expect(html).toContain('Registry hash');
    expect(html).toContain(pinned);
    expect(html).toContain('Rebuilt hash');
    expect(html).toContain(rebuilt);
    expect(html).toContain('Check the exact funding output');
    expect(html).not.toContain('Verified source');
  });

  it('discloses a contradictory success flag and distinguishes incomplete evidence', () => {
    expect(notice({ ...historical, verified: true })).toContain('Archived build mismatch');
    expect(notice({ ...historical, pin_template_hash: null })).toContain('Build verification unavailable');
    expect(notice(current)).toBe('');
    expect(notice({ ...current, legacy: true, raw_template_hash: rebuilt })).toBe('');
  });

  it('keeps explicit generations apart in both directions, including unavailable records', () => {
    const versions = [current, historical];
    expect(versionsForRow(versions, { legacy: true })).toEqual([historical]);
    expect(versionsForRow(versions, { legacy: false })).toEqual([current]);
    expect(versionsForRow([current], { legacy: true })).toEqual([]);
    expect(versionsForRow(versions, {})).toEqual(versions);
  });
});
