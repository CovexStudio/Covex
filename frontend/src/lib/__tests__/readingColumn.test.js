import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const CSS = readFileSync(join(root, 'covex-instrument.css'), 'utf8');
const SIGHASH = readFileSync(join(root, 'lib/redeemer/spendSighash.js'), 'utf8');
const SIGNER = readFileSync(join(root, 'lib/redeemer/walletSigner.js'), 'utf8');

describe('t76u polish: no reading-column boxes, no stake in the refusal', () => {
  it('does not paint a black or faded column behind page copy', () => {
    expect(CSS).not.toContain('linear-gradient(#000, #000)');
    expect(CSS).not.toContain('linear-gradient(to right, rgba(0, 0, 0, 0), #000 3rem');
    expect(CSS).toContain('t76u: no box behind body copy');
    expect(CSS).toContain('background-image: none');
  });

  it('uses a plain refusal with no stake wording', () => {
    const msg = 'This funding would pay a different covenant than the one you built. Nothing was signed.';
    expect(SIGHASH).toContain(msg);
    expect(SIGNER).toContain(msg);
    expect(SIGHASH).not.toMatch(/locks your stake/);
    expect(SIGNER).not.toMatch(/locks your stake/);
  });
});
