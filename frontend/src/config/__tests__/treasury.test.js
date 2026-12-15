import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The storefront half of the treasury-address guard, as a test rather than a shell gate, so
// `npm test` alone catches the thing that cost real money on 2026-08-05: the site displaying one
// mainnet address while the backend payment verifier monitored another.
//
// scripts/check-treasury-address-agreement.sh checks the same invariants in CI, and
// backend/src/dev_wallets.rs carries the mirror of the cross-side comparison in `cargo test`.
// Three independent red lights for one silent failure is deliberate: this one is the cheapest to
// run and the hardest to skip.
import { MAINNET_TREASURY_ADDRESS } from '../treasury.js';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const exists = (rel) => existsSync(fileURLToPath(new URL(rel, import.meta.url)));

// Every surface that shows a customer where to send KAS.
const DISPLAY_SURFACES = [
  '../../pages/Pricing.jsx',
  '../../pages/Treasury.jsx',
  '../../components/CovexTerminal.jsx',
];

describe('mainnet treasury address (the one customers are told to pay)', () => {
  it('is the committed address file, not a value typed into a module', () => {
    const fromFile = read('../mainnet-treasury.address').trim();
    expect(MAINNET_TREASURY_ADDRESS).toBe(fromFile);
    expect(fromFile).toMatch(/^kaspa:[qp][0-9a-z]{50,}$/);
    // Exactly one line: both sides embed this file verbatim, so a second line would silently
    // become part of the address.
    expect(read('../mainnet-treasury.address').split('\n').filter((l) => l.trim()).length).toBe(1);
  });

  it('is the same address the backend payment verifier monitors', () => {
    const backendFile = '../../../../backend/src/mainnet_treasury.address';
    // A missing file fails rather than skipping: a comparison that cannot find one of its two
    // sides has proven nothing, and "proved nothing" must never read as "agreed".
    expect(
      exists(backendFile),
      'CANNOT VERIFY: backend/src/mainnet_treasury.address was not found, so the address the site ' +
        'displays cannot be compared with the address the payment verifier monitors.'
    ).toBe(true);
    const watched = read(backendFile).trim();
    expect(
      MAINNET_TREASURY_ADDRESS,
      `TREASURY ADDRESS DISAGREEMENT: the site would display ${MAINNET_TREASURY_ADDRESS} while the ` +
        `payment verifier monitors ${watched}. Customers would pay an address nobody is watching. ` +
        `Which address is authoritative is an owner decision about funds: see ` +
        `deploy/TREASURY-ADDRESS-MISMATCH.md.`
    ).toBe(watched);
  });

  it('is not pasted as a literal into any display surface', () => {
    // Non-vacuity: assert the files are actually there and readable before concluding anything
    // from the absence of a match.
    expect(DISPLAY_SURFACES.every((f) => exists(f))).toBe(true);
    for (const rel of DISPLAY_SURFACES) {
      const src = read(rel);
      expect(src, `${rel} must not hardcode a mainnet address`).not.toMatch(/kaspa:q[0-9a-z]{50,}/);
      expect(src, `${rel} must import MAINNET_TREASURY_ADDRESS`).toMatch(
        /MAINNET_TREASURY_ADDRESS/
      );
    }
  });
});
