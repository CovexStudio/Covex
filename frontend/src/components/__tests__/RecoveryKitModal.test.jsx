import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import RecoveryKitModal from '../RecoveryKitModal.jsx';

// Regression guard for round 4's stale-claim fix. The old modal copy said claim
// support was "in the works"; in reality the in-browser redeemer ships and lives
// on /recover. The new modal links straight to it. This test pins:
//   1. The stale "in the works" string never reappears.
//   2. The "Open the recovery page" link is present and points to /recover with
//      the covenant's tx_id EXACTLY AS STORED, outpoint suffix included.
// 3. The modal exposes the a11y contract the component's effect relies on:
//      role="dialog", aria-modal="true", aria-labelledby wired to the title id.
//   4. The component returns null (empty markup) when open=false, so the dialog
//      and its focus-trap effect are not mounted.
//
// Interactive Escape-closes + Tab focus-trap behavior is wired in a useEffect
// against window/document; React only runs effects in client renderers, so SSR
// here cannot fire keydown events. This project's vitest config uses the default
// `node` environment (no jsdom devDep), matching the existing component test
// pattern (BuildStepsRail.test.jsx). We assert the STRUCTURAL contract the
// handler depends on; live event tests would need jsdom, which is a deliberate
// non-dependency right now.

const COVENANT = {
  tx_id: 'deadbeefcafebabe1234567890abcdef:0',
  network: 'testnet-12',
  redeem_kind: 'hashlock',
  address: 'kaspatest:qrsomethingsomething',
  redeem_script_hex: '20aaaabbbbccccdddd',
  script_hash: '00112233',
  receiving_addresses: ['kaspatest:qrwinner'],
  lock_daa: 12345,
};

function renderModal(props) {
  return renderToStaticMarkup(
    <MemoryRouter>
      <RecoveryKitModal {...props} />
    </MemoryRouter>
  );
}

describe('RecoveryKitModal', () => {
  it('never renders the stale "in the works" claim copy', () => {
    const html = renderModal({ open: true, onClose: () => {}, covenant: COVENANT });
    // Case-insensitive guard so a sentence-cased reintroduction still trips it.
    expect(html.toLowerCase()).not.toContain('in the works');
  });

  // THIS ASSERTION USED TO DEMAND THE BUG. It required the ':0' outpoint suffix to be
  // ABSENT from the recover link, and the component obliged with
  // `String(covenant.tx_id).split(':')[0]`. The index stores this covenant under
  // '<hash>:0' and /covenants/<id> is an exact match, so the stripped id addressed
  // nothing: clicking "Open the recovery page" from an OPEN, fully populated recovery
  // kit landed on "Covenant not found, or it has no recovery data on record."
  // Verified live: /api/covenants/19af...672dd5 -> 404, with %3A0 -> 200. Meanwhile
  // CovenantInteractive's own Recover link passed the route param through unchanged,
  // so two links to the same page disagreed and only the one inside the break-glass
  // modal was wrong. The id now travels verbatim.
  it('renders the "Open the recovery page" link carrying the tx_id VERBATIM, outpoint suffix included', () => {
    const html = renderModal({ open: true, onClose: () => {}, covenant: COVENANT });
    // Link text is present.
    expect(html).toContain('Open the recovery page');
    // The modal calls encodeURIComponent, so ':' arrives as %3A. The '?' gets
    // HTML-escaped to &#x3f; by react-dom/server, so match on the route + id rather
    // than the raw query string.
    expect(html).toMatch(/href="\/recover[^"]*id[^"]*=deadbeefcafebabe1234567890abcdef%3A0"/);
    // And it must NOT be truncated at the colon any more.
    expect(html).not.toMatch(/id[^"]*=deadbeefcafebabe1234567890abcdef"/);
  });

  it('passes a bare (unsuffixed) tx_id through unchanged too', () => {
    const html = renderModal({
      open: true,
      onClose: () => {},
      covenant: { ...COVENANT, tx_id: 'deadbeefcafebabe1234567890abcdef' },
    });
    expect(html).toMatch(/href="\/recover[^"]*id[^"]*=deadbeefcafebabe1234567890abcdef"/);
  });

  it('falls back to a plain /recover link when the covenant has no tx_id', () => {
    const html = renderModal({
      open: true,
      onClose: () => {},
      covenant: { ...COVENANT, tx_id: null },
    });
    expect(html).toMatch(/href="\/recover"/);
  });

  it('exposes the dialog a11y contract: role, aria-modal, aria-labelledby', () => {
    const html = renderModal({ open: true, onClose: () => {}, covenant: COVENANT });
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    // aria-labelledby points at an actual id rendered on the heading. The
    // component uses the literal id "recovery-kit-title".
    expect(html).toMatch(/aria-labelledby="recovery-kit-title"/);
    expect(html).toMatch(/id="recovery-kit-title"[^>]*>\s*Recover without Covex/);
  });

  it('renders a labelled close button (target of the Escape onClose path)', () => {
    const html = renderModal({ open: true, onClose: () => {}, covenant: COVENANT });
    // Close affordance is reachable by name; the same onClose is what the
    // Escape-key handler in the useEffect calls.
    expect(html).toMatch(/aria-label="Close"/);
  });

  it('renders nothing when open=false (no dialog, no focus-trap effect mounted)', () => {
    const html = renderModal({ open: false, onClose: () => {}, covenant: COVENANT });
    expect(html).toBe('');
  });

  it('renders nothing when covenant is missing', () => {
    const html = renderModal({ open: true, onClose: () => {}, covenant: null });
    expect(html).toBe('');
  });

  it('shows the redeem-script-missing notice (and hides the download button) when redeem_script_hex is absent', () => {
    const html = renderModal({
      open: true,
      onClose: () => {},
      covenant: { ...COVENANT, redeem_script_hex: null },
    });
    expect(html).toContain('not on record yet');
    expect(html).not.toContain('Download recovery kit');
  });
});

it('carries a proven nonzero origin in a recovery link from a legacy record', () => {
  const tx = 'ab'.repeat(32);
  const covenant = {...COVENANT,network:'mainnet',tx_id:tx,outpoint_index:7};
  const html = renderModal({open:true,onClose:()=>{},covenant});
  expect(html).toContain('/recover?id='+tx+'%3A7');
});

it('does not preselect a claim when the saved index contradicts the supplied outpoint', () => {
  const html = renderModal({open:true,onClose:()=>{},covenant:{
    ...COVENANT, network:'mainnet', tx_id:'a'.repeat(64)+':7', outpoint_index:0,
  }});
  expect(html).toContain('href="/recover"');
  expect(html).not.toContain('/recover?id=');
});
