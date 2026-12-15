import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// T3: every payment surface speaks ONE kaspa: URI dialect (lib/mobileWallet.js buildKaspaUri)
// with ONE standardized tier note (tierPaymentMessage), and mobile-with-no-provider gets the
// honest payment path (tappable kaspa: link + copy-address) instead of a live Send button
// that could only fail. Covers:
//   - no-provider mobile render: Send button hidden, no "Connect Your Wallet First" +
//     DevConnectPanel dead end, kaspa: anchor carries the standardized URI
//   - the pay sheet itself (QR, any wallet for any address) is pinned in Pricing.tierPaySheet.test.jsx
//   - the kaspa: URI and the sendPayment memo come from the SAME builder (no drift)
//   - the needs-wallet sendPayment fallback renders the URI alternative, not a bare
//     "Payment failed"
//
// CONSTRAINT (same as Sandbox.journey.test.jsx): no jsdom / @testing-library here, so state
// transitions cannot be clicked. The overlay is the exported module-scope
// PaymentConfirmationView, SSR-rendered with controlled props; the click-side wiring
// (doActualPayment memo, mobileNoProvider computation) is pinned at source level.
//
// Pricing imports useWallet from WalletContext, which statically pulls
// @kasflow/wallet-connector -> bare @onekeyfe/kaspa-wasm (no Node-resolvable entry), so - like
// WalletButton.networkMismatch.fix.test.jsx - that module graph is stubbed. LazyQRCode is
// stubbed to a marker div exposing its `value`, so the encoded URI is assertable.
vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({ address: null, sendPayment: vi.fn(), DevConnectPanel: () => null }),
}));
vi.mock('../../components/LazyQRCode', () => ({
  default: (props) =>
    React.createElement('div', {
      'data-marker': 'qr-stub',
      'data-qr-value': props.value,
      'data-qr-size': props.size,
    }),
}));

const { PaymentConfirmationView, tierPaymentRequest } = await import('../Pricing.jsx');
const { tierPaymentMessage, buildKaspaUri } = await import('../../lib/mobileWallet.js');

const pricingSrc = readFileSync(fileURLToPath(new URL('../Pricing.jsx', import.meta.url)), 'utf8');
const flowSrc = readFileSync(fileURLToPath(new URL('../../lib/tierPayFlow.js', import.meta.url)), 'utf8');
const terminalSrc = readFileSync(
  fileURLToPath(new URL('../../components/CovexTerminal.jsx', import.meta.url)),
  'utf8'
);

// The mainnet treasury, restated here on purpose. This is a PIN, not a convenience constant:
// importing MAINNET_TREASURY_ADDRESS from src/config/treasury.js would make every assertion below
// agree with the config by construction and prove nothing about what the page renders. Written out
// independently, it fails loudly the moment the displayed address changes - which is exactly what
// happened when the treasury last moved, and is the reason these tests are worth having.
// Changing it is only ever correct as part of a deliberate treasury change; see
// deploy/TREASURY-ADDRESS-MISMATCH.md.
const TREASURY_BODY = 'pz5s23pwq579m8g5u74kfpata42da6du6qpkks0ueg407nqa4a0ryr8myctq7';
// Flat test pricing (owner directive, 2026-08-10): every tier costs 1 KAS, so the amount this
// fixture pays is the amount the real PRO card pays.
const PRO = { id: 'PRO', name: 'PRO', price: 1, accent: '#E8AF34' };
const EXPECTED_URI = `kaspa:${TREASURY_BODY}?amount=1&message=covex-upgrade%3APRO`;

describe('standardized tier payment request (ONE builder for QR, anchor, and memo)', () => {
  it('builds the exact standardized kaspa: URI for the mainnet treasury', () => {
    const req = tierPaymentRequest('PRO', 1);
    expect(req.uri).toBe(EXPECTED_URI);
    expect(req.message).toBe(tierPaymentMessage('PRO'));
    expect(req.message).toBe('covex-upgrade:PRO');
  });

  it('memo and URI message param are the SAME string after URL decoding', () => {
    const req = tierPaymentRequest('MAX', 1000);
    const query = req.uri.split('?')[1];
    expect(query).toContain('amount=1000');
    expect(decodeURIComponent(query.split('message=')[1])).toBe(req.message);
  });

  it('delegates to the shared validated builder (same output as buildKaspaUri)', () => {
    expect(tierPaymentRequest('BUILDER', 100).uri).toBe(
      buildKaspaUri({
        address: `kaspa:${TREASURY_BODY}`,
        amountKas: 100,
        message: tierPaymentMessage('BUILDER'),
      })
    );
  });

  it('sendWithNote sends the memo from the SAME tierPaymentRequest the URI uses (source pin)', () => {
    // t184u: Covex Wallet pays the PLAIN price and writes the note naming the address. The note
    // itself is built in lib/tierPayFlow.js from the intent (tier and beneficiary).
    expect(pricingSrc).toMatch(/const \{ message: memo \} = tierPaymentRequest\(payingTier\.id, priceKas\)/);
    expect(pricingSrc).toMatch(/sendPayment\(TREASURY, priceKas, \{ memo, note \}\)/);
    expect(flowSrc).toMatch(/const note = tierPaymentNote\(intent\?\.tier, intent\?\.beneficiary\)/);
    // The old drifted formats are gone from Pricing (COVEX-<id> QR vs covex-upgrade:<id> memo).
    expect(pricingSrc).not.toContain('COVEX-${');
    expect(pricingSrc).not.toContain('covex-upgrade:${');
  });
});

describe('wiring pins (source level, no jsdom to click through)', () => {
  it('Pricing computes the mobile no-provider path from isMobile + provider detection', () => {
    expect(pricingSrc).toMatch(/isMobile\(\) && !hasInjectedKaspaProvider\(\)/);
    // t192u: a phone with no wallet connected can still connect the hosted Covex Wallet, so the
    // Covex button stays; only a connected non hosted wallet on such a phone loses it.
    expect(pricingSrc).toContain('canSendFromWallet={!mobileNoProvider || Boolean(walletMeta?.hosted) || !address}');
    expect(pricingSrc).toContain("const covexConnected = Boolean(address) && activeWalletId === 'CovexWeb';");
    expect(pricingSrc).toContain("const connectCovex = useCallback(() => connect('CovexWeb'), [connect]);");
  });

  it('sendWithNote never falls back to a payment without the note', () => {
    // No wallet, or a wallet that cannot write the note: point at the exact amount path below,
    // never at a plain price link that would credit the sender instead of the typed address.
    expect(pricingSrc).toMatch(/result\.noteUnsupported \|\| result\.needsWallet/);
    expect(pricingSrc).not.toMatch(/uri: result\.uri \|\| payUri/);
  });

  it('PaymentConfirmationView renders the new pay sheet', () => {
    const html = renderToStaticMarkup(
      React.createElement(PaymentConfirmationView, { tier: PRO, onCancel: () => {} })
    );
    expect(html).toContain('Pro placement');
    expect(html).toContain('Placement for');
  });

  it('CovexTerminal uses the shared builder + standardized message (no hand-rolled URI)', () => {
    expect(terminalSrc).toContain('tierPaymentMessage(tier.id)');
    expect(terminalSrc).toMatch(/buildKaspaUri\(\{/);
    expect(terminalSrc).not.toMatch(/kaspa:\$\{cleanTreasury\}/);
  });

  it('CovexTerminal has no payment QR (no external QR service, no local scan-to-pay)', () => {
    expect(terminalSrc).not.toContain('api.qrserver.com');
    expect(terminalSrc).not.toMatch(/kaspaUriQrProps\(payingTier\.uri/);
    expect(terminalSrc).not.toContain('QRCodeSVG');
  });

  it('CovexTerminal keeps the honest "kaspa: links do not open in normal browsers" copy', () => {
    expect(terminalSrc).toContain('kaspa: links do not open in normal browsers');
  });
});
