import { markP2shInputs } from './p2shSignInputs.js';

// Only a verified Covex-shaped injected provider can replace the default
// mobile action. Never silently switch the account of an existing session.
export function mobileCovexBridge(host) {
  try {
    const p = host?.covex;
    return !!(p?.isCovex === true && !p.isCovexHosted &&
      typeof p.requestAccounts === 'function' && typeof p.signPskt === 'function' &&
      typeof p.getNetwork === 'function' &&
      (/Android|iPhone|iPad|Mobile/i.test(host.navigator?.userAgent || '') ||
        (host.navigator?.platform === 'MacIntel' && host.navigator?.maxTouchPoints > 0)));
  } catch { return false; }
}

export function boundedApproval(task, ms, message, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;
    function finish(fn, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      fn(value);
    }
    const abort = () => finish(reject, signal.reason || new Error('Signature cancelled.'));
    const timer = setTimeout(() => finish(reject, new Error(message)), ms);
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    try { Promise.resolve(task()).then(v => finish(resolve, v), e => finish(reject, e)); }
    catch (e) { finish(reject, e); }
  });
}

export async function requestPlanSignature(provider, txJsonString, signInputs, options, checkNetwork, signal) {
  const indexes = signInputs.map(x => x.index);
  if (!indexes.length || new Set(indexes).size !== indexes.length ||
      indexes.some(i => !Number.isSafeInteger(i) || i < 0)) throw new Error('Invalid or duplicate signing input.');
  await boundedApproval(checkNetwork, 12000, 'Wallet network check timed out. Retry signing.', signal);
  const inputs = provider.isCovex === true ? markP2shInputs(txJsonString, signInputs) : signInputs;
  return boundedApproval(() => provider.signPskt({
    txJsonString, options: { ...options, signInputs: inputs },
  }), 155000, 'Wallet signature timed out. No transaction was submitted. Retry signing.', signal);
}
