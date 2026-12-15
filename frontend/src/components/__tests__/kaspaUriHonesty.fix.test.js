import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Fix 7 (W1 batch): kaspa:/kaspatest: URIs have NO handler in normal desktop or
// mobile browsers - "tapping" one dead-ends on a blank page. The two surfaces
// that present a payment URI must therefore say the honest thing: scan the QR
// (or copy the URI) with a Kaspa wallet APP, never implying an in-browser tap
// will pay. sendPayment's { needsWallet: true, uri } fallback already returns
// the URI instead of opening a dead tab; these pins keep the rendered copy
// equally honest.

const terminalSrc = readFileSync(
  fileURLToPath(new URL('../CovexTerminal.jsx', import.meta.url)),
  'utf8'
);
const interactiveSrc = readFileSync(
  fileURLToPath(new URL('../../pages/CovenantInteractive.jsx', import.meta.url)),
  'utf8'
);

describe('honest kaspa: URI presentation', () => {
  it('CovexTerminal tier payment no longer claims "tap to pay in wallet"', () => {
    expect(terminalSrc).not.toContain('tap to pay in wallet');
  });

  it('CovexTerminal tier payment tells the user to scan with their Kaspa wallet app', () => {
    expect(terminalSrc).toContain('Scan with your Kaspa wallet app');
  });

  it('CovenantInteractive labels the payment URI for the wallet app instead of a bare "URI:" dump', () => {
    expect(interactiveSrc).not.toContain('URI: {deployUri');
    expect(interactiveSrc).toContain('scan or paste it in your Kaspa wallet app');
  });
});
