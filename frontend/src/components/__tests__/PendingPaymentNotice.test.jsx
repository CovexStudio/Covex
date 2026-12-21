import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import PendingPaymentNotice from '../PendingPaymentNotice.jsx';

// A PAYING CUSTOMER WAS SHOWN NOTHING.
//
// Pricing.jsx ends a successful tier payment by writing the sessionStorage marker
// 'payment_broadcast_tx' and calling navigate('/premium'). App.jsx routes /premium to
// <Navigate to="/sandbox?paid=1" />. And pages/Sandbox.jsx read no query param, no
// sessionStorage, and mounted nothing that reads the marker: grep found zero
// occurrences of 'paid', 'tier', 'sessionStorage' or 'useSearchParams' in it. The
// banner that reads the marker lived inside CovexTerminal, which is imported in
// exactly one place and rendered only on the creator-only Terminal tab of a covenant
// detail page. So after broadcasting a real transaction the payer landed on the plain
// Build page with no acknowledgement of the payment at all, and a comment in
// Pricing.jsx asserted the opposite ("/sandbox?paid=1, where the banner lives").
//
// The banner now lives in this component and Sandbox mounts it.

const SRC = (p) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const SANDBOX = SRC('../../pages/Sandbox.jsx');
const PRICING = SRC('../../pages/Pricing.jsx');
const TERMINAL = SRC('../CovexTerminal.jsx');
const APP = SRC('../../App.jsx');

const MARKER = {
  tier: 'PRO',
  id: 'pro',
  address: 'kaspa:qpz2payer',
  network: 'mainnet',
  txid: 'ab'.repeat(28) + '12345678',
  broadcastAt: Date.now(),
};

// This project's vitest config uses the default `node` environment, so there is no
// sessionStorage; the component reads it through a typeof guard. We install a minimal
// one for the render, exactly as the browser would present it.
function withMarker(value, fn) {
  const previous = globalThis.sessionStorage;
  globalThis.sessionStorage = {
    getItem: (k) => (k === 'payment_broadcast_tx' && value ? JSON.stringify(value) : null),
    setItem: () => {},
    removeItem: () => {},
  };
  try { return fn(); } finally { globalThis.sessionStorage = previous; }
}

describe('PendingPaymentNotice', () => {
  let previousStorage;
  beforeEach(() => { previousStorage = globalThis.sessionStorage; });
  afterEach(() => { globalThis.sessionStorage = previousStorage; });

  it('acknowledges a broadcast payment, naming the tier', () => {
    const html = withMarker(MARKER, () => renderToStaticMarkup(<PendingPaymentNotice />));
    expect(html).toContain('Payment approved');
    expect(html).toContain('PRO');
    expect(html).toContain('WAITING ON KASPA');
    expect(html).not.toContain('TIER APPROVED');
  });

  it('says BROADCAST, never CONFIRMED, and grants nothing client side', () => {
    const html = withMarker(MARKER, () => renderToStaticMarkup(<PendingPaymentNotice />));
    expect(html.toLowerCase()).not.toContain('payment confirmed');
    expect(html.toLowerCase()).not.toContain('tier unlocked');
    expect(html).toContain('no tier');
    expect(html).toContain('granted client side');
  });

  it('links the transaction so the payer can check it themselves', () => {
    const html = withMarker(MARKER, () => renderToStaticMarkup(<PendingPaymentNotice />));
    expect(html).toContain(MARKER.txid.slice(0, 12));
    expect(html).toContain(MARKER.txid.slice(-8));
    expect(html).toContain('href="https://kaspa.stream/transactions/' + MARKER.txid + '"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it.each([undefined, 'testnet-12', 'unknown'])('keeps a %s marker off the mainnet explorer after a network change', network => {
    const html = withMarker({ ...MARKER, network }, () => renderToStaticMarkup(<PendingPaymentNotice network="mainnet" />));
    expect(html).not.toContain('kaspa.stream');
    expect(html).toContain(MARKER.txid.slice(-8));
  });

  it('does NOT link a synthetic local marker as if it were a real transaction', () => {
    const html = withMarker({ ...MARKER, txid: 'pricing-dev-1234567890' }, () =>
      renderToStaticMarkup(<PendingPaymentNotice />));
    expect(html).toContain('Payment approved');
    expect(html).not.toContain('kaspa.stream');
  });

  it('warns when the payer is not the wallet currently connected', () => {
    const html = withMarker(MARKER, () => renderToStaticMarkup(
      <PendingPaymentNotice connectedAddress="kaspa:qpz2someoneelse" />));
    expect(html).toContain('different wallet');
    expect(html).toContain('the payer address');
  });

  it('renders nothing without a marker', () => {
    expect(withMarker(null, () => renderToStaticMarkup(<PendingPaymentNotice />))).toBe('');
  });

  it('renders nothing once the tier is actually granted', () => {
    const html = withMarker(MARKER, () => renderToStaticMarkup(<PendingPaymentNotice tierGranted />));
    expect(html).toBe('');
  });

  it('survives a browser with sessionStorage unavailable (private mode)', () => {
    const previous = globalThis.sessionStorage;
    globalThis.sessionStorage = { getItem: () => { throw new Error('denied'); } };
    try {
      expect(renderToStaticMarkup(<PendingPaymentNotice />)).toBe('');
    } finally { globalThis.sessionStorage = previous; }
  });
});

describe('the 75s timeout copy states only what this page can know', () => {
  // The timeout is a LOCAL timer, not a chain observation: the component never queries the
  // chain. On 2026-08-17 the old copy told a payer whose tx had been final for over a minute
  // that it was "not seen on chain", while the actual fault was server-side crediting. The
  // timed-out branch is unreachable from renderToStaticMarkup (it is set in an effect), so
  // these pins grade the source text, the same way the mount checks below do.
  const NOTICE = SRC('../PendingPaymentNotice.jsx');

  it('never claims the tx is missing from a chain it cannot see', () => {
    expect(NOTICE).not.toMatch(/not seen on chain/i);
    expect(NOTICE).not.toMatch(/evicted from mempool/i);
  });

  it('says what IS known (broadcast happened, credit has not arrived) and where to check', () => {
    expect(NOTICE).toMatch(/Payment not credited yet/);
    expect(NOTICE).toMatch(/cannot see the chain/);
    expect(NOTICE).toMatch(/Check it on the explorer/);
    expect(NOTICE).toContain('Payment approved');
  });
});

describe('the banner is mounted where a payer actually lands', () => {
  it('Pricing still writes the broadcast marker the Build page banner reads', () => {
    // after a send the pay sheet stays open and its live status line
    // follows the payment to confirmed, so the payer is no longer moved to /premium. The marker
    // is still written, so the Build page acknowledges the payment whenever they go there.
    expect(PRICING).toMatch(/sessionStorage\.setItem\('payment_broadcast_tx'/);
  });

  it('/premium still resolves to the Build page', () => {
    expect(APP).toMatch(/path="\/premium" element=\{<Navigate to="\/sandbox\?paid=1"/);
  });

  it('the Build page mounts the notice, so the destination acknowledges the payment', () => {
    // This is the assertion the defect could not satisfy: Sandbox.jsx contained
    // nothing that read the marker.
    expect(SANDBOX).toMatch(/import PendingPaymentNotice from '\.\.\/components\/PendingPaymentNotice'/);
    expect(SANDBOX).toMatch(/<PendingPaymentNotice/);
  });

  it('the covenant terminal keeps its banner through the same component', () => {
    expect(TERMINAL).toMatch(/<PendingPaymentNotice/);
    // The polling and markup exist once now, not twice.
    expect(TERMINAL).not.toMatch(/const \[pendingBroadcast, setPendingBroadcast\]/);
    expect(TERMINAL).not.toMatch(/awaiting on-chain confirmation/);
  });

  it('Pricing no longer carries the comment that asserted the banner was already there', () => {
    expect(PRICING).not.toMatch(/\/sandbox\?paid=1, where the banner lives/);
  });
});

// THE BANNER THAT WOULD NOT GO AWAY.
//
// Reported from production three times running, each time on an account whose tier was in
// fact already active: once as a banner that had sat there for days, once after changing
// wallets, and finally with NO WALLET CONNECTED AT ALL, which is what pinned the cause.
//
// Both writers of the marker set `address: connectedAddress`, and JSON.stringify DROPS a key
// whose value is undefined. Paying while the wallet context had no address therefore wrote a
// marker with a txid and no address. The effect began `if (!pending?.address || !pending?.txid)
// return undefined` while the render began `if (!pending || !pending.txid...) return null`.
// Those two guards disagree on exactly that marker: the effect bailed out, so nothing polled
// and the 75s timer was never even armed, while the render happily drew "awaiting on-chain
// confirmation" forever. No amount of waiting, reloading, paying, or swapping wallets could
// clear it, because the only code that clears it never ran.
//
// The fix is three independent stops, because one is evidently not enough for a banner that
// makes a false statement to a paying customer.
const NOTICE_SRC = SRC('../PendingPaymentNotice.jsx');

function withStorage(value, fn) {
  const previous = globalThis.sessionStorage;
  const removed = [];
  globalThis.sessionStorage = {
    getItem: (k) => (k === 'payment_broadcast_tx' && value ? JSON.stringify(value) : null),
    setItem: () => {},
    removeItem: (k) => removed.push(k),
  };
  try { return { html: fn(), removed }; } finally { globalThis.sessionStorage = previous; }
}

describe('a pending banner cannot outlive its own usefulness', () => {
  let previousStorage;
  beforeEach(() => { previousStorage = globalThis.sessionStorage; });
  afterEach(() => { globalThis.sessionStorage = previousStorage; });

  it('STOP 1: the two guards agree, so a marker with no address still polls and still times out', () => {
    // The defect itself. The effect must not demand a field the render does not, or the
    // render draws a banner that has nothing running behind it.
    expect(NOTICE_SRC).not.toMatch(/if \(!pending\?\.address \|\| !pending\?\.txid\) return/);
    expect(NOTICE_SRC).toMatch(/if \(!pending\?\.txid\) return undefined;/);
  });

  it('STOP 2: a marker older than the age limit is dropped on read, not rendered', () => {
    const stale = { ...MARKER, broadcastAt: Date.now() - 16 * 60 * 1000 };
    const { html, removed } = withStorage(stale, () => renderToStaticMarkup(<PendingPaymentNotice />));
    expect(html).toBe('');
    // And it is removed, so it does not come back on the next render or the next visit.
    expect(removed).toContain('payment_broadcast_tx');
  });

  it('STOP 2: a marker with no timestamp at all is dropped rather than trusted forever', () => {
    // Without this, `Number(undefined) || Date.now()` restarted the 75s window on EVERY page
    // load, so the timeout copy was unreachable no matter how old the payment really was.
    const { html, removed } = withStorage({ ...MARKER, broadcastAt: undefined }, () =>
      renderToStaticMarkup(<PendingPaymentNotice />));
    expect(html).toBe('');
    expect(removed).toContain('payment_broadcast_tx');
  });

  it('STOP 2: a fresh marker is untouched, so the fix does not eat real acknowledgements', () => {
    const { html, removed } = withStorage({ ...MARKER, broadcastAt: Date.now() - 5000 }, () =>
      renderToStaticMarkup(<PendingPaymentNotice />));
    expect(html).toContain('Payment approved');
    expect(removed).toEqual([]);
  });

  it('STOP 3: it can be dismissed by hand, whatever else fails', () => {
    const { html } = withStorage(MARKER, () => renderToStaticMarkup(<PendingPaymentNotice />));
    expect(html).toContain('Dismiss this payment notice');
  });

  it('with nothing to ask about, it does not claim a chain wait it cannot verify', () => {
    // No stored address and no connected wallet: there is no query to make, so the banner
    // must fall to the timed-out copy instead of implying the DAG is still thinking.
    expect(NOTICE_SRC).toMatch(/if \(addresses\.length === 0\)/);
  });

  it('still polls the connected wallet as well as the stored payer', () => {
    expect(NOTICE_SRC).toMatch(/\[storedAddress, connectedAddress\]\.filter\(Boolean\)/);
  });

  it('the header contract describes the code that is actually here', () => {
    // The doc block used to instruct the reader to poll the stored address and "never the
    // connected one", which is now the opposite of what the effect does. A contract comment
    // that contradicts its function is worse than no comment.
    expect(NOTICE_SRC).not.toMatch(/Poll the STORED payer address, never the connected one/);
  });

  it('MIN_CONFIRMATIONS is untouched by any of this: nothing here decides when money is final', () => {
    // Every stop above is about what this BANNER says. None of them grant a tier, and none
    // of them may be mistaken for shortening the confirmation rule the backend enforces.
    expect(NOTICE_SRC).not.toMatch(/MIN_CONFIRMATIONS|confirmations/i);
  });
});
