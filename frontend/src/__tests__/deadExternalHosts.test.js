import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// A CLICKABLE CARD THAT COULD ONLY EVER OPEN A DNS ERROR PAGE.
//
// /kaspa, "Official Resources & Developer Links", carried an "Official Web Wallet"
// card linking to https://wallet.kaspa.org. It rendered as a full 464x77 clickable
// card. The host does not exist:
//
//   nslookup wallet.kaspa.org 8.8.8.8 -> "can't find wallet.kaspa.org: Non-existent domain"
//   nslookup wallet.kaspa.org 1.1.1.1 -> the same
//   curl https://wallet.kaspa.org     -> exit 6, could not resolve host
//
// and the control in the same shell, kaspa.org, resolves to five addresses, so this
// was the subdomain and not the network. The card is gone.
//
// This test does no DNS: CI must not depend on the network, and a resolver answer
// is not a fact about the source anyway. It pins the outcome of the measurement -
// a host proven dead stays out of the tree - and it scans the WHOLE frontend
// source, because the next copy of a dead link will not be in the file we just
// edited. scripts/check-doc-links.sh covers docs and never looked at JSX hrefs.

const SRC_ROOT = fileURLToPath(new URL('..', import.meta.url));

// Hosts measured as non-resolving, with the date of the measurement. Adding one
// here is a claim that it was checked against at least two public resolvers.
const DEAD_HOSTS = [
  { host: 'wallet.kaspa.org', checked: '2026-08-15' },
];

function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) { out.push(...sourceFiles(full)); continue; }
    if (/\.(jsx?|tsx?|css|html)$/.test(entry)) out.push(full);
  }
  return out;
}

describe('links to hosts that do not resolve', () => {
  const files = sourceFiles(SRC_ROOT);

  it('scans a real file set', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  for (const { host, checked } of DEAD_HOSTS) {
    it(`no link points at ${host} (measured NXDOMAIN ${checked})`, () => {
      const offenders = files
        .filter((f) => f !== fileURLToPath(import.meta.url))
        .filter((f) => new RegExp(`https?://${host.replace(/\./g, '\\.')}`).test(readFileSync(f, 'utf8')))
        .map((f) => f.slice(SRC_ROOT.length));
      expect(offenders).toEqual([]);
    });
  }
});
