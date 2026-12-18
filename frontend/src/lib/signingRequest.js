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
    const deadline = Date.now() + ms;
    const host = typeof window === 'undefined' ? null : window;
    const expire = () => {
      const err = new Error(message);
      err.name = 'TimeoutError';
      finish(reject, err);
    };
    const resume = () => { if (Date.now() >= deadline) expire(); };
    function finish(fn, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      host?.removeEventListener?.('focus', resume);
      host?.removeEventListener?.('pageshow', resume);
      host?.document?.removeEventListener?.('visibilitychange', resume);
      signal?.removeEventListener?.('abort', abort);
      fn(value);
    }
    const abort = () => finish(reject, signal.reason || new Error('Signature cancelled.'));
    const timer = setTimeout(expire, ms);
    host?.addEventListener?.('focus', resume);
    host?.addEventListener?.('pageshow', resume);
    host?.document?.addEventListener?.('visibilitychange', resume);
    if (signal?.aborted) return abort();
    signal?.addEventListener?.('abort', abort, { once: true });
    try { Promise.resolve(task()).then(v => Date.now() >= deadline ? expire() : finish(resolve, v), e => finish(reject, e)); }
    catch (e) { finish(reject, e); }
  });
}

// The caller owns one ref for its wallet session. Nothing in this gate retries
// a rejected or expired operation. An aborted provider may still answer later.
export async function withWalletApproval(active, task, { signal, cancel, timeoutMs = 180000 } = {}) {
  if (active.current) throw new Error('Another wallet request is open. Complete or cancel it first.');
  const run = new AbortController();
  active.current = run;
  const abort = () => run.abort(signal?.reason || new Error('Signature cancelled.'));
  if (signal?.aborted) abort();
  signal?.addEventListener?.('abort', abort, { once: true });
  try {
    return await boundedApproval(() => task(run.signal), timeoutMs, 'The wallet request expired. Review it again to retry.', run.signal);
  } catch (error) {
    if (run.signal.aborted || error?.name === 'TimeoutError') {
      run.abort(error);
      try { cancel?.(); } catch { /* still release the lock */ }
    }
    throw error;
  } finally {
    signal?.removeEventListener?.('abort', abort);
    if (active.current === run) active.current = null;
  }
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

// Never truncate a ninth decimal or parse a negative fractional KAS amount
// as positive. Handle JS's scientific spelling of one to nine sompi exactly.
export function paymentSompi(value) {
  let text = String(value).trim();
  if (typeof value === 'number' && /^\d(?:\.\d+)?e-\d+$/.test(text)) {
    const [digits, exponent] = text.split('e-');
    text = '0.' + '0'.repeat(Number(exponent) - 1) + digits.replace('.', '');
  }
  if (!/^\d{1,20}(?:\.\d{1,8})?$/.test(text)) throw new Error('Enter a positive KAS amount with at most eight decimal places.');
  const [whole, fraction = ''] = text.split('.');
  const amount = BigInt(whole) * 100000000n + BigInt(fraction.padEnd(8, '0'));
  if (!amount || amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('The amount is outside the supported wallet range.');
  return amount;
}

// The wallet can broadcast before its reply reaches the page. A lost response
// after handoff must never be treated as a failed payment safe to retry.
export async function boundedPayment(active, check, submit, timeoutMs = 180000) {
  let posted = false;
  return withWalletApproval(active, async signal => {
    await boundedApproval(check, 12000, 'Network check timed out. No payment requested.', signal);
    signal.throwIfAborted();
    posted = true;
    return submit();
  }, { timeoutMs }).catch(error => {
    if (posted && (error?.name === 'TimeoutError' || error?.name === 'AbortError' ||
        /account changed|network changed|wallet closed/i.test(error?.message))) {
      const problem = new Error('Payment status unknown. Check wallet history before attempting another payment.');
      problem.outcomeUnknown = true;
      throw problem;
    }
    throw error;
  });
}
