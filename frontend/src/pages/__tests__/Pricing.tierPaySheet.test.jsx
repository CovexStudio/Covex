import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// pay for placement from any Kaspa wallet, for any address, with a QR.
// SSR only (no jsdom), so each step of the sheet is rendered with fixed props.
vi.mock('../../components/LazyQRCode.jsx', () => ({
  default: (props) => React.createElement('div', { 'data-marker': 'qr-stub', 'data-qr-value': props.value, 'data-qr-size': props.size }),
}));

const { default: TierPaySheet, TierPayInstructions, PaymentProgress } = await import('../../components/TierPaySheet.jsx');
const lib = await import('../../lib/tierIntent.js');

const TREASURY = 'kaspa:pz5s23pwq579m8g5u74kfpata42da6du6qpkks0ueg407nqa4a0ryr8myctq7';
const ME = 'kaspa:qyp4ayk5gk6xay2eh7k9kxkzf6c8rflc3wwlkqcg5y6q8nl3s8nhqgszfsmssz';
const FRIEND = 'kaspa:qqkqkzjvr7zwxxmjxjkmxxdwju9kjs6e9u82uh59z07vgaks6gg62v8707g73';
const BUILDER = { id: 'BUILDER', name: 'Builder', price: 50, accent: '#49eacb' };
const INTENT = {
  ok: true,
  intent_id: 'f00d',
  network: 'mainnet',
  beneficiary: FRIEND,
  tier: 'BUILDER',
  price_kas: '50',
  amount_kas: '50.01234',
  amount_sompi: 5001234000,
  treasury_address: TREASURY,
  payment_uri: `${TREASURY}?amount=50.01234`,
  status: 'waiting',
  confirmations: 0,
  required_confirmations: 6,
  permanent: true,
  as_of: 1900000000,
};
const sheetSrc = readFileSync(fileURLToPath(new URL('../../components/TierPaySheet.jsx', import.meta.url)), 'utf8');
const pay = (intent = INTENT, extra = {}) =>
  renderToStaticMarkup(
    React.createElement(TierPayInstructions, {
      tier: BUILDER, intent, canSend: false, sending: false,
      onSendFromWallet: () => {}, onChangeAddress: () => {}, ...extra,
    })
  );
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const sheet = (props = {}) => renderToStaticMarkup(
  React.createElement(TierPaySheet, { tier: BUILDER, validitySpan: '30 days', onCancel: () => {}, onSendWithNote: async () => ({}), ...props })
);

describe('first screen: who the placement is for, and one main button', () => {
  const html = sheet({ connectedAddress: ME, covexConnected: true });

  it('shows a compact summary of tier, price and duration', () => {
    expect(html).toContain('Builder');
    expect(html).toContain('50 KAS');
    expect(html).toContain('30 days');
  });

  it('prefills Placement for with the connected wallet and keeps it editable', () => {
    expect(html).toContain('Placement for');
    expect(html).toMatch(new RegExp(`<input[^>]*id="tps-beneficiary"[^>]*value="${ME}"`));
    expect(html).not.toMatch(/<input[^>]*id="tps-beneficiary"[^>]*readonly/i);
    expect(html).toContain('Pays the connected wallet. You can type another address.');
  });

  it('with Covex Wallet connected, the main action is Pay <price> KAS, and nothing named Continue', () => {
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*data-covex="pay-with-covex-wallet"[^>]*>Pay 50 KAS<\/button>/);
    expect(html).not.toContain('Continue to payment');
    expect(html).not.toContain('Continue');
    expect(html).not.toContain('Opens the approval in Covex Wallet');
  });

  it('puts a quiet Pay from another wallet link under the main button, and no amount or QR yet', () => {
    expect(html).toMatch(/<button[^>]*type="button"[^>]*class="tps-link tps-quiet"[^>]*data-covex="pay-from-another-wallet"[^>]*>Pay from another wallet<\/button>/);
    expect(html.indexOf('pay-with-covex-wallet')).toBeLessThan(html.indexOf('pay-from-another-wallet'));
    expect(html).not.toContain('data-qr-value');
    expect(html).not.toContain('tier-intent-amount');
  });

  it('with no wallet connected, the main action is Connect Covex Wallet to pay, and the field may stay empty', () => {
    const none = sheet();
    expect(none).toMatch(/<input[^>]*id="tps-beneficiary"[^>]*value=""/);
    expect(none).toMatch(/<button[^>]*type="submit"[^>]*data-covex="connect-covex-wallet-to-pay"[^>]*>Connect Covex Wallet to pay<\/button>/);
    expect(none).not.toMatch(/<button[^>]*type="submit"[^>]*disabled=""[^>]*data-covex="connect-covex-wallet-to-pay"/);
    expect(none).not.toContain('Connects Covex Wallet, then opens the approval.');
    expect(none).toContain('Pay from another wallet');
  });

  it('another connected wallet that cannot write the note still gets Connect Covex Wallet to pay, with its address prefilled', () => {
    const other = sheet({ connectedAddress: ME, covexConnected: false });
    expect(other).toMatch(new RegExp(`<input[^>]*id="tps-beneficiary"[^>]*value="${ME}"`));
    expect(other).toContain('Connect Covex Wallet to pay');
  });

  it('without any wallet path the other wallet link becomes the button', () => {
    const plain = sheet({ onSendWithNote: undefined });
    expect(plain.split('<details')[0]).not.toContain('with Covex Wallet');
    expect(plain).toMatch(/<button[^>]*type="submit"[^>]*class="tps-btn tps-btn-primary"[^>]*data-covex="pay-from-another-wallet"/);
  });

  it('is short: the long terms live behind How it works', () => {
    const visible = text(html.split('<details')[0]);
    expect(visible.split(' ').length).toBeLessThan(80);
    expect(html).toContain('How it works');
  });

  it('fills the field from a wallet connected after the sheet opened unless the person typed (focus alone does not lock it)', () => {
    expect(sheetSrc).toMatch(/if \(!edited && connectedAddress\) setAddr\(connectedAddress\)/);
    expect(sheetSrc).not.toMatch(/onBlur=\{\(\) => setTouched\(true\)\}/);
    expect(sheetSrc).toMatch(/onChange=\{\(e\) => \{ setAddr\(e\.target\.value\.replace\(\/\\s\+\/g, ''\)\); setEdited\(true\);/);
  });
});

describe('after approval: live progress', () => {
  const progress = (payment, txid = 'ab'.repeat(32)) => renderToStaticMarkup(
    React.createElement(PaymentProgress, { txid, payment, beneficiary: FRIEND, tierName: 'Builder' })
  );

  it('says sent with the transaction, 0 of 6 confirmations, and names the address', () => {
    const t = text(progress({ status: 'waiting', confirmations: 0, required_confirmations: 6 }));
    expect(t).toContain('Sent');
    expect(t).toContain('Transaction ' + 'ab'.repeat(32));
    expect(t).toContain('0 of 6 confirmations');
    expect(t).toContain('Builder placement for');
    expect(progress({ status: 'waiting' })).toContain(FRIEND);
  });

  it('counts confirmations as they arrive', () => {
    expect(text(progress({ status: 'seen', confirmations: 3, required_confirmations: 6 }))).toContain('3 of 6 confirmations');
    expect(text(progress({ status: 'seen', confirmations: 9, required_confirmations: 6 }))).toContain('6 of 6 confirmations');
  });

  it('reports the historical credit without claiming current entitlement', () => {
    const html = progress({ status: 'confirmed', confirmations: 6, required_confirmations: 6 });
    expect(text(html)).toContain('Payment confirmed for Builder placement');
    expect(text(html)).not.toContain('placement active');
    expect(html).toContain(FRIEND);
    expect((html.match(/tps-step-done/g) || []).length).toBe(3);
    expect(html).toContain('role="status"');
  });

  it('is shown once the flow returns a transaction', () => {
    expect(sheetSrc).toMatch(/setView\('sent'\)/);
    expect(sheetSrc).toContain('<PaymentProgress txid={walletTx} payment={payment} beneficiary={paidFor} tierName={tier.name} />');
    expect(sheetSrc).toMatch(/readTierPayment\(walletTx, fetchImpl, reviewed\)/);
  });
});

describe('the other wallet path', () => {
  const html = pay();

  it('shows the exact amount with copy', () => {
    expect(html).toContain('50.01234 KAS');
    expect(html).toContain('Copy amount');
  });

  it('encodes the treasury and the exact amount in the QR and the Open in wallet link', () => {
    expect(html).toContain(`data-qr-value="${TREASURY}?amount=50.01234"`);
    expect(html).toContain(`href="${TREASURY}?amount=50.01234"`);
    expect(lib.intentPaymentUri(INTENT)).toBe(INTENT.payment_uri);
  });

  it('keeps the treasury and the beneficiary on one line through ChainId', () => {
    expect((html.match(/class="cvx-id"/g) || []).length).toBe(2);
    expect(html).not.toContain('break-all');
  });

  it('still offers Covex Wallet below the QR when it can', () => {
    expect(html).not.toContain('with Covex Wallet');
    const alt = pay(INTENT, { canSend: true });
    expect(alt).toContain('Pay 50 KAS');
    expect(alt.indexOf('data-qr-value')).toBeLessThan(alt.indexOf('pay-with-covex-wallet'));
    expect(pay(INTENT, { canSend: true, payLabel: 'Connect Covex Wallet to pay' })).toContain('Connect Covex Wallet to pay');
  });

  it('has a live status line that follows the intent', () => {
    expect(html).toContain('Waiting for your payment');
    expect(pay({ ...INTENT, status: 'seen', confirmations: 3 })).toContain('3 of 6 confirmations');
    const done = pay({ ...INTENT, status: 'confirmed', confirmations: 6 });
    expect(done).toContain('Payment confirmed for Builder placement.');
    expect(done).not.toContain('data-qr-value');
  });
});

describe('the amount never expires', () => {
  const how = text(sheet({ connectedAddress: ME, covexConnected: true }));
  it('shows no deadline, no reserved until, no one hour and no restart', () => {
    const all = `${text(pay())} ${text(pay(INTENT, { canSend: true }))} ${how}`;
    expect(all).not.toMatch(/reserved until|held for you|one hour|expire|DAA|UTC|Get a new amount|\b(AM|PM)\b/i);
    expect(sheetSrc).not.toMatch(/intentDeadlineWords|tier-intent-deadline|expired|onRestart/);
    expect(Object.keys(lib)).not.toContain('intentDeadlineWords');
  });
  it('says the amount belongs to the address for good, in How it works and next to the amount', () => {
    expect(how).toContain('Its last digits identify the address you typed.');
    expect(text(pay())).toContain('Keep every digit exact.');
  });
  it('polls the tag from the moment the sheet got it, so a renewal starts at waiting', async () => {
    const calls = [];
    const fake = async (url) => { calls.push(url); return { ok: true, status: 200, json: async () => INTENT }; };
    await lib.readTierIntent('f00d', fake, 1900000000);
    expect(calls[0]).toMatch(/\/tier-intents\/f00d\?since=1900000000$/);
    await lib.readTierIntent('f00d', fake);
    expect(calls[1]).toMatch(/\/tier-intents\/f00d$/);
  });
});

describe('the payment note', () => {
  it('is covex:tier:v1:<TIER>:<address>, exactly what the backend parses', () => {
    expect(lib.tierPaymentNote('builder', FRIEND.toUpperCase())).toBe(`covex:tier:v1:BUILDER:${FRIEND}`);
    expect(lib.tierPaymentNote('EXPLORER', FRIEND)).toBe('');
    expect(lib.tierPaymentNote('PRO', '')).toBe('');
  });
  it('reads a Covex Wallet payment by its transaction id', async () => {
    const calls = [];
    const fake = async (url) => { calls.push(url); return { ok: true, status: 200, json: async () => ({ ok: true, status: 'seen', confirmations: 3 }) }; };
    const st = await lib.readTierPayment('ab'.repeat(32), fake);
    expect(st.confirmations).toBe(3);
    expect(calls[0]).toMatch(new RegExp(`/tier-payments/${'ab'.repeat(32)}$`));
  });
});

describe('the address check and the API client', () => {
  it('accepts a mainnet address and refuses the rest with a plain sentence', () => {
    expect(lib.checkPlacementAddress(` ${ME.toUpperCase()} `)).toMatchObject({ ok: true, value: ME });
    expect(lib.checkPlacementAddress('').ok).toBe(false);
    expect(lib.checkPlacementAddress('kaspatest:qq').error).toBe('Use a kaspa: mainnet address.');
    expect(lib.checkPlacementAddress('kaspa:abc').ok).toBe(false);
    expect(lib.checkPlacementAddress(ME.slice(6)).ok).toBe(false);
  });

  it('posts the beneficiary and tier and returns the intent', async () => {
    const calls = [];
    const fake = async (url, init) => { calls.push([url, init]); return { ok: true, status: 200, json: async () => INTENT }; };
    const it1 = await lib.createTierIntent({ beneficiary: FRIEND, tier: 'BUILDER' }, fake);
    expect(it1.amount_kas).toBe('50.01234');
    expect(calls[0][0]).toMatch(/\/tier-intents$/);
    expect(JSON.parse(calls[0][1].body)).toEqual({ beneficiary: FRIEND, tier: 'BUILDER', network: 'mainnet' });
  });

  it('surfaces the backend sentence on refusal', async () => {
    const fake = async () => ({ ok: false, status: 400, json: async () => ({ ok: false, error: 'That is not a valid Kaspa address. Check it and try again.' }) });
    await expect(lib.createTierIntent({ beneficiary: 'kaspa:x', tier: 'BUILDER' }, fake)).rejects.toThrow('not a valid Kaspa address');
  });
});

describe('Covex copy rules on the sheet', () => {
  const all = [
    text(sheet({ connectedAddress: ME, covexConnected: true })),
    text(sheet()),
    text(pay(INTENT, { canSend: true, sending: true })),
    sheetSrc,
  ].join(' ');
  it('has no em or en dashes, no hyphen used as a dash, no bullets and never says template', () => {
    expect(all).not.toMatch(/[\u2013\u2014\u2022]/);
    expect(text(pay())).not.toMatch(/ - /);
    expect(all.toLowerCase()).not.toContain('template');
  });
  it('drops the stray shield icon', () => {
    expect(sheetSrc).not.toContain('ShieldCheck');
  });
});
