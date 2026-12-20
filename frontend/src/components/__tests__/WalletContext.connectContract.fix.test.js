import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// W1 wallet-reliability batch: wiring pins for the fixes that live INSIDE
// WalletBridge's closures (connectWallet / connectViaProvider / sendPayment /
// disconnectWallet / the network-switch effect). This repo has no jsdom or
// @testing-library (deliberate non-dependency), and these callbacks close over
// component state, so - following the read-the-source precedent of
// CovenantPreview.deadcode.test.js and CovenantInteractive.customUiLogic.fix -
// we pin the source-level contract. The BEHAVIOR of the extracted helpers is
// covered for real in src/lib/__tests__/walletProviderCore.test.js.

const ctxSrc = readFileSync(fileURLToPath(new URL('../WalletContext.jsx', import.meta.url)), 'utf8');
const btnSrc = readFileSync(fileURLToPath(new URL('../WalletButton.jsx', import.meta.url)), 'utf8');
const devSrc = readFileSync(fileURLToPath(new URL('../DevWalletModal.jsx', import.meta.url)), 'utf8');

function section(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  expect(s, `marker "${startMarker}" must exist`).toBeGreaterThan(-1);
  const e = src.indexOf(endMarker, s + startMarker.length);
  expect(e, `marker "${endMarker}" must exist after "${startMarker}"`).toBeGreaterThan(s);
  return src.slice(s, e);
}

const connectWalletSrc = section(ctxSrc, 'const connectWallet = useCallback', 'const connectDevMode');
// connectViaProvider is followed directly by the unified connect entry (openAppThenDetect was
// removed with the unverified mobile deep links in the 2026-07-06 roster curation).
const connectViaSrc = section(ctxSrc, 'const connectViaProvider = useCallback', '// ── ONE unified connect entry ──');
const subscriptionSrc = section(ctxSrc, 'const installProviderSubscriptions = useCallback', '// Drive a provider through every account-request shape');
const restoreSrc = section(ctxSrc, '// Auto-connect extensions or restore the public hosted-wallet address', "if (activeWalletId === '__dev_mode__') {");
const disconnectSrc = section(ctxSrc, 'const disconnectWallet = useCallback', '// Live balance polling');
const sendPaymentSrc = section(ctxSrc, 'const sendPayment = useCallback', 'const signMessage = useCallback');
const devSwitchEffectSrc = section(ctxSrc, 'Raw in-browser keys used to be written', 'const walletMeta');

describe('fix 1: connectWallet result contract (no rethrow)', () => {
  it('opens the hosted wallet from the legal acceptance gesture before the promise resumes', () => {
    const gate = connectWalletSrc.indexOf('await requireAcceptance({');
    const gesture = connectWalletSrc.indexOf('onAcceptGesture:', gate);
    const open = connectWalletSrc.indexOf('prepareHostedWallet(hostedTarget', gesture);
    expect(gate).toBeGreaterThan(-1);
    expect(gesture).toBeGreaterThan(gate);
    expect(open).toBeGreaterThan(gesture);
    expect(connectWalletSrc.slice(0, gate)).not.toContain('prepareHostedWallet(hostedTarget');
  });

  it('connectWallet never rethrows the provider error at a caller', () => {
    expect(connectWalletSrc).not.toContain('throw err');
    expect(connectWalletSrc).not.toMatch(/\bthrow\b/);
  });

  it('connectWallet resolves an explicit result object on every path', () => {
    // Success path returns the connect result; every fallback path returns
    // { success: false,... } so callers can branch without try/catch.
    expect(connectWalletSrc).toMatch(/return result/);
    expect((connectWalletSrc.match(/success:\s*false/g) || []).length).toBeGreaterThanOrEqual(4);
  });

  it('connectViaProvider routes through the tested provider connect helper', () => {
    expect(connectViaSrc).toContain('connectProviderForUser(');
  });

  it('WalletButton consumes the result object instead of catching a rethrow', () => {
    expect(btnSrc).toContain('const res = await connect(wallet.id)');
    expect(btnSrc).toContain('res?.success');
  });

  it('WalletButton never waits on the wallet to close the menu', () => {
    const handler = section(btnSrc, 'const handleDisconnect = (e) => {', 'const meta = wallets?.find');
    // The hosted window is only summoned on a desktop pointer, and its result never blocks.
    expect(handler).toContain('(hover: hover) and (pointer: fine)');
    expect(handler).not.toContain('prepareWalletWindow() === false');
    expect(handler).not.toContain('Disconnect failed');
    expect(handler).toMatch(/\.finally\(\(\) => \{[^}]*setDisconnecting\(false\)[^}]*setPanel\(false\)/s);
    expect(btnSrc).toContain('onClick={handleDisconnect}');
  });

  it('DevWalletModal (mainnet modal) consumes the result object too', () => {
    expect(devSrc).toContain('const res = await connect(wallet.id)');
    expect(devSrc).toContain('res?.success');
  });
});

describe('fix 2: accountsChanged subscription lifecycle', () => {
  it('uses one provider subscription path after a successful connection', () => {
    expect(subscriptionSrc).toContain('subscribeAccountsChanged(');
    expect(subscriptionSrc).toContain('accountsUnsubRef');
    expect(connectViaSrc).toContain('installProviderSubscriptions(provider)');
  });

  it('an empty third-party account list still triggers a clean local disconnect', () => {
    expect(subscriptionSrc).toMatch(/length === 0.*isCovex.*disconnectRef\.current\(\)/s);
  });

  it('a locked Covex wallet clears the account view without revoking and can restore it later', () => {
    const emptyBranch = section(subscriptionSrc, 'if (list.length === 0)', 'const next = list[0]');
    expect(emptyBranch).toContain('provider?.isCovex === true || provider?.isCovexHosted === true');
    expect(emptyBranch).toContain('setActiveAddress(null)');
    expect(emptyBranch.indexOf('return;')).toBeLessThan(emptyBranch.indexOf('disconnectRef.current()'));
    expect(subscriptionSrc).toContain('setActiveAddress(next)');
  });

  it('installs the same subscriptions when restoring a remembered hosted account', () => {
    expect(restoreSrc).toContain('const remembered = rememberedHostedAddress()');
    expect(restoreSrc).toContain('const provider = getProvider(saved)');
    expect(restoreSrc.indexOf('installProviderSubscriptions(provider)'))
      .toBeLessThan(restoreSrc.indexOf('setActiveAddress(remembered)'));
  });

  it('disconnect tears the subscription down', () => {
    expect(disconnectSrc).toContain('accountsUnsubRef');
  });

  it('clears the site session at once and only asks the wallet to revoke in the background', () => {
    expect(disconnectSrc).not.toContain('await disconnectProvider(');
    expect(disconnectSrc).not.toContain('return { success: false');
    expect(disconnectSrc).toContain('revokeWithin(activeProvider, 4000, { needsAck: needsCovexRevokeAck })');
    expect(disconnectSrc).toContain("activeWalletId === 'Covex' || activeWalletId === 'CovexWeb'");
    const clearSession = disconnectSrc.indexOf('rememberSession(null, null)');
    const clearAccount = disconnectSrc.indexOf('setActiveWalletId(null)');
    expect(clearSession).toBeGreaterThan(-1);
    expect(clearAccount).toBeGreaterThan(clearSession);
    expect(disconnectSrc.slice(clearAccount)).toContain('return { success: true }');
  });

  it('unmount tears the subscription down', () => {
    expect(ctxSrc).toMatch(/useEffect\(\(\) => \(\) => \{[^}]*accountsUnsubRef/s);
  });
});

describe('fix 3: network mismatch surfaced, not swallowed', () => {
  it('the wallet-reported network is classified against the app network at connect time', () => {
    expect(connectViaSrc).toContain('const mismatch = classifyNetworkMismatch(net, appNetwork);');
    expect(connectViaSrc).toContain('subscription.wrongNetwork = !!mismatch;');
    expect(connectViaSrc).toContain('setNetworkMismatch(mismatch);');
  });

  it('the mismatch state is exposed on the context value', () => {
    expect(ctxSrc).toMatch(/\n\s{4}networkMismatch,\r?\n/);
  });

  it('sendPayment refuses to send on a positive mismatch with the honest message', () => {
    expect(sendPaymentSrc).toContain('networkMismatchMessage(networkMismatch)');
  });

  it('disconnect clears the mismatch state', () => {
    expect(disconnectSrc).toContain('setNetworkMismatch(null)');
  });
});

describe('fix 5: immediate balance refresh after a successful payment', () => {
  it('both successful send paths trigger refreshAnyBalance() instead of waiting for the 15s poll', () => {
    const refreshCalls = (sendPaymentSrc.match(/refreshAnyBalance\(\)/g) || []).length;
    expect(refreshCalls).toBeGreaterThanOrEqual(2);
  });
});

describe('direct-provider payments fail closed', () => {
  it('returns a direct provider error before the kasflow branch can submit again', () => {
    const providerBranch = section(
      sendPaymentSrc,
      'if (provider) {',
      "if (initialPaymentTransport === 'connector' && kf.address)",
    );
    expect(providerBranch).toContain('return {');
    expect(providerBranch).toContain("method: 'extension'");
    expect(providerBranch).toContain('outcomeUnknown: true');
    expect(providerBranch).toContain('signatureOutcomeUnknown: true');
    expect(providerBranch).toContain('txid: recoveryTxid');
  });

  it('never sends through a stale connector when a selected wallet provider is missing', () => {
    const missingProvider = sendPaymentSrc.indexOf("initialPaymentTransport === 'missing-provider'");
    const autoConnect = sendPaymentSrc.indexOf("initialPaymentTransport === 'connect'");
    const connectorSend = sendPaymentSrc.indexOf("initialPaymentTransport === 'connector' && kf.address");
    expect(missingProvider).toBeGreaterThan(-1);
    expect(autoConnect).toBeGreaterThan(missingProvider);
    expect(connectorSend).toBeGreaterThan(autoConnect);
    expect(sendPaymentSrc).toContain('providerWalletId = joined.walletId || null');
    // the call now spans lines and passes the payment note option.
    expect(sendPaymentSrc).toMatch(/sendWithProvider\(\s*provider,\s*providerWalletId,/);
  });
});

describe('fix 8: dev-mode network-switch disconnect is explained', () => {
  it('clearing dev mode on a network switch surfaces the toast explanation', () => {
    expect(devSwitchEffectSrc).toContain('describeDevModeCleared');
    expect(devSwitchEffectSrc).toMatch(/toast\.(info|warn)\(/);
  });
});

describe('same-click connect then sign uses a live session', () => {
  it('stores the connected wallet before React re-renders, and sign reads that session', () => {
    expect(ctxSrc).toContain('const connectedSessionRef = useRef({ walletId: null, address: null })');
    expect(ctxSrc).toContain('function rememberSession(walletId, address)');
    expect(connectViaSrc).toContain('rememberSession(walletId, result.address)');
    expect(disconnectSrc).toContain('rememberSession(null, null)');
    const cap = section(ctxSrc, 'const covenantSignCapability = useCallback', 'const canSignCovenant = covenantSignCapability().ok');
    expect(cap).toContain('connectedSessionRef.current.walletId || activeWalletId');
    expect(cap).toContain('connectedSessionRef.current.address || activeAddress');
    expect(sendPaymentSrc).toContain('connectedSessionRef.current.walletId || activeWalletId');
  });
});

describe('in-browser private keys are memory-only', () => {
  it('never writes or restores a raw key through persistent browser storage', () => {
    expect(ctxSrc).not.toContain('localStorage.setItem(key, JSON.stringify(devSave))');
    expect(ctxSrc).not.toContain('JSON.parse(savedDev)');
    expect(ctxSrc).not.toContain('localStorage.getItem(savedDevKey)');
    expect(ctxSrc).not.toContain("localStorage.setItem('covex_connected_wallet', '__dev_mode__')");
  });

  it('deletes legacy raw-key records and refuses to remember the in-browser wallet choice', () => {
    expect(ctxSrc).toContain('localStorage.removeItem(getLegacyDevStorageKey');
    expect(ctxSrc).toContain("if (activeWalletId === '__dev_mode__')");
    expect(ctxSrc).toContain("activeWalletId === '__dev_mode__') return undefined");
  });
});
