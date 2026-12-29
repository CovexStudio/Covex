import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// THE WAIT ON THE PAY SCREEN: what it says, and what it lets you do about it.
//
// The reported symptom was "why does it take so long to pay for a tier". The page was showing
// a spinner labelled "Broadcasting..." for up to the hosted wallet's full 130s request timeout,
// and both halves of that were wrong:
//
//   1. NOTHING IS BROADCAST during that state. The site has posted a send request to the
//      wallet and is waiting for a HUMAN to approve it there. Calling it "Broadcasting"
//      told the payer the money was already moving and that the delay was the chain's,
//      when the delay was a button nobody had pressed.
//   2. The wallet is a SEPARATE WINDOW, and it is usually behind the browser the payer is
//      looking at. Pricing never called prepareWalletWindow(), so unlike the Studio and the
//      covenant Interactive sign paths, the window was only summoned from inside the
//      transport - long after the click's user activation had been spent on awaits. A
//      browser will not open or raise a window then. So the approval card really did exist,
//      in a window the payer could not see and the page would not raise.
//
// Both are pinned here: the copy names the real blocker, the page offers a click that can
// raise the wallet (a click, because that IS the user activation the browser demands), and
// the open-the-window call happens before doActualPayment's first await.
//
// Same constraint as Pricing.mobilePayment.test.jsx: no jsdom, so the overlay is SSR-rendered
// with controlled props and the click-side ordering is pinned at source level.
vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({ address: null, sendPayment: vi.fn(), DevConnectPanel: () => null }),
}));
vi.mock('../../components/LazyQRCode', () => ({
  default: (props) =>
    React.createElement('div', { 'data-marker': 'qr-stub', 'data-qr-value': props.value }),
}));

const { paymentWindowGate } = await import('../Pricing.jsx');
const { TierPayInstructions } = await import('../../components/TierPaySheet.jsx');

const pricingSrc = readFileSync(fileURLToPath(new URL('../Pricing.jsx', import.meta.url)), 'utf8');

const PRO = { id: 'PRO', name: 'PRO', price: 1, accent: '#E8AF34' };
const INTENT = {
  intent_id: 'abc',
  beneficiary: 'kaspa:qyp4ayk5gk6xay2eh7k9kxkzf6c8rflc3wwlkqcg5y6q8nl3s8nhqgszfsmssz',
  tier: 'PRO',
  price_kas: '1',
  amount_kas: '1.01234',
  amount_sompi: 101234000,
  status: 'waiting',
  confirmations: 0,
  required_confirmations: 6,
  treasury_address: 'kaspa:pz5s23pwq579m8g5u74kfpata42da6du6qpkks0ueg407nqa4a0ryr8myctq7',
};

function render(props = {}) {
  return renderToStaticMarkup(
    React.createElement(TierPayInstructions, {
      tier: PRO,
      intent: INTENT,
      canSend: true,
      sending: false,
      onSendFromWallet: () => {},
      onChangeAddress: () => {},
      ...props,
    })
  );
}

/** The body of a named useCallback, up to the closing of its dependency array. */
function callbackSource(src, name) {
  const start = src.indexOf(`const ${name} = useCallback(`);
  if (start < 0) throw new Error(`${name} not found in Pricing.jsx`);
  const end = src.indexOf('\n  }, [', start);
  if (end < 0) throw new Error(`${name} has no dependency array`);
  return src.slice(start, end);
}

describe('the pending state names what it is actually waiting for', () => {
  const html = render({ sending: true });

  it('says it is waiting for the payer approval, not that it is broadcasting', () => {
    expect(html).toContain('Waiting for your approval');
    expect(html).not.toContain('Broadcasting');
  });

  it('states plainly that nothing leaves the wallet before approval', () => {
    expect(html).toContain('Approve the 1 KAS payment in Covex Wallet');
    expect(html).toContain('Nothing leaves your wallet until you approve it');
  });

  it('renders none of that before a payment is in flight', () => {
    const idle = render();
    expect(idle).toContain('Pay 1 KAS');
    expect(idle).not.toContain('Waiting for your approval');
    expect(idle).not.toContain('Show the wallet window');
  });
});

describe('the way back to the wallet window', () => {
  it('offers a click that raises the wallet when there is a window to raise', () => {
    const html = render({ sending: true, onShowWallet: () => {} });
    expect(html).toContain('data-covex="show-wallet-window"');
    expect(html).toContain('Show the wallet window');
  });

  it('offers nothing when no window can be raised (an extension popup cannot be focused)', () => {
    const html = render({ sending: true });
    expect(html).not.toContain('data-covex="show-wallet-window"');
    expect(html).toContain('Waiting for your approval');
  });

  it('is wired to the wallet window opener, and ONLY for the hosted wallet', () => {
    expect(pricingSrc).toMatch(
      /const showWalletWindow = walletMeta\?\.hosted \? prepareWalletWindow : null;/
    );
    expect(pricingSrc).toContain('onShowWallet={showWalletWindow}');
  });
});

describe('the pay-click window gate, executed rather than grepped', () => {
  it('passes when the wallet window opened', () => {
    const gate = paymentWindowGate(() => true);
    expect(gate.ok).toBe(true);
    expect(gate.error).toBeNull();
  });

  it('fails closed with actionable copy when the browser refused', () => {
    const gate = paymentWindowGate(() => false);
    expect(gate.ok).toBe(false);
    expect(gate.error).toMatch(/blocked the Covex Wallet window/);
    expect(gate.error).toMatch(/Allow pop-ups/);
  });

  it('points a blocked payer at the QR, which still credits the address they typed', () => {
    // the placement follows the payment intent, not the sender, so
    // scanning with any wallet is now the safe fallback rather than a trap.
    const { error } = paymentWindowGate(() => false);
    expect(error).toMatch(/scan the QR with any Kaspa wallet/);
    expect(error).toMatch(/the address you typed/);
  });

  it('is a pass-through for a wallet that has no window to open', () => {
    // Extensions and dev mode: prepareWalletWindow itself returns true for them, and a context
    // that does not supply the function at all must not block a payment either.
    expect(paymentWindowGate(undefined).ok).toBe(true);
    expect(paymentWindowGate(null).ok).toBe(true);
    expect(paymentWindowGate('not a function').ok).toBe(true);
  });

  it('asks the browser exactly once per click', () => {
    let calls = 0;
    paymentWindowGate(() => { calls += 1; return true; });
    expect(calls).toBe(1);
  });
});

describe('the wallet window is summoned from the click, before the first await', () => {
  // t192u: the click runs lib/tierPayFlow.js payWithCovexWallet, which calls this gate (or the
  // Covex Wallet connect) before its first await; tierPayFlow.test.js drives that order.
  const gateSrc = callbackSource(pricingSrc, 'prepareCovexWindow');
  const sendSrc = callbackSource(pricingSrc, 'sendWithNote');
  const sheetSrc = readFileSync(fileURLToPath(new URL('../../components/TierPaySheet.jsx', import.meta.url)), 'utf8');
  const flowSrc = readFileSync(fileURLToPath(new URL('../../lib/tierPayFlow.js', import.meta.url)), 'utf8');

  it('the window gate is the shared paymentWindowGate, with prepareWalletWindow in its dependencies', () => {
    expect(gateSrc).toContain('paymentWindowGate(prepareWalletWindow)');
    expect(pricingSrc).toMatch(/const prepareCovexWindow = useCallback\(\(\) => paymentWindowGate\(prepareWalletWindow\), \[prepareWalletWindow\]\);/);
    expect(pricingSrc).toContain('onPrepareWindow={prepareCovexWindow}');
  });

  it('the sheet starts the flow straight from the click, not after an await of its own', () => {
    expect(sheetSrc).toMatch(/const payWithWallet = \(typedValue\) => \{/);
    const body = sheetSrc.slice(sheetSrc.indexOf('const payWithWallet = (typedValue) => {'), sheetSrc.indexOf('run.then('));
    expect(body).toContain('payWithCovexWallet({');
    expect(body).not.toContain('await ');
  });

  it('the flow raises the window or starts the connect before its first await, and returns when blocked', () => {
    const body = flowSrc.slice(flowSrc.indexOf('export async function payWithCovexWallet'));
    const firstAwait = body.indexOf('await ');
    expect(body.indexOf('prepareWindow()')).toBeLessThan(firstAwait);
    expect(body.indexOf('joining = connect()')).toBeLessThan(firstAwait);
    expect(body).toMatch(/if \(!ok\) return \{ error: /);
  });

  it('sending is a separate step that only runs after the gate, and never raises a window itself', () => {
    expect(sendSrc).toContain('sendPayment(TREASURY, priceKas, { memo, note })');
    expect(sendSrc).not.toContain('paymentWindowGate');
  });
});

describe('the sheet cannot be turned into a double payment', () => {
  it('disables Send and Cancel while a send is in flight', () => {
    // Leaving the sheet does not withdraw the request already sitting in the wallet.
    const sheetSrc = readFileSync(
      fileURLToPath(new URL('../../components/TierPaySheet.jsx', import.meta.url)),
      'utf8'
    );
    expect(sheetSrc).toContain('const locked = sending || busy || !!extBusy;');
    expect(sheetSrc).toMatch(/className="tps-back" onClick=\{onCancel\} disabled=\{locked\}/);
    expect(render({ sending: true })).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*?Waiting for your approval/);
  });
});
