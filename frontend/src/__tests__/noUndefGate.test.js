import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

// Incident 2026-12-08 163022Z: WalletContext used COVENANT_WALLET_IDS, which was only re-exported
// (`export { X } from ...` creates no local binding). SSR smoke never reached that line because no
// wallet is connected during SSR, so every page with a remembered wallet crashed. This runs the
// same no-undef check the publish gate runs.
describe('no undefined identifiers in src (publish gate check-no-undef)', () => {
  it('passes on the current source', () => {
    const script = path.resolve(__dirname, '../../scripts/check-no-undef.mjs');
    let out = '';
    let failed = false;
    try { out = execFileSync('node', [script], { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8' }); } catch (e) { failed = true; out = String(e.stdout || '') + String(e.stderr || ''); }
    expect(out, out).toContain('check-no-undef: ok');
    expect(failed).toBe(false);
  }, 120000);
});
