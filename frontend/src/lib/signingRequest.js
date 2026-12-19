import { isP2shSpk, markP2shInputs, requireFundingOutput } from './p2shSignInputs.js';
import { pendingChain } from '../wallet/core/pendingChain.js';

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
export async function withWalletApproval(active, task, { signal, cancel, validate, timeoutMs = 180000 } = {}) {
  if (active.current) throw new Error('Another wallet request is open. Complete or cancel it first.');
  signal?.throwIfAborted();
  const run = new AbortController();
  const host = typeof window === 'undefined' ? null : window;
  // Never persist the route. An injected wallet does not know which SPA
  // page asked. The hosted wallet only sees the route after preparation.
  const route = host?.location?.href;
  const deadline = Date.now() + timeoutMs;
  const expired = 'The wallet request expired. Review it again to retry.';
  const abort = () => run.abort(signal?.reason || new Error('Signature cancelled.'));
  const reconcile = () => {
    if (run.signal.aborted) return;
    try {
      if (active.current !== run) throw new Error('Wallet review ended. Start a new review.');
      if (Date.now() >= deadline) throw Object.assign(new Error(expired), { name: 'TimeoutError' });
      if (host?.location?.href !== route) {
        throw Object.assign(new Error('Page changed. Review the request again on its original page.'), { name: 'AbortError' });
      }
      validate?.();
    } catch (error) { run.abort(error); }
  };
  const requireCurrent = () => {
    reconcile();
    run.signal.throwIfAborted();
  };
  const events = ['focus', 'pageshow', 'popstate', 'hashchange', 'storage'];
  active.current = run;
  signal?.addEventListener?.('abort', abort, { once: true });
  for (const event of events) host?.addEventListener?.(event, reconcile);
  host?.document?.addEventListener?.('visibilitychange', reconcile);
  host?.navigation?.addEventListener?.('currententrychange', reconcile);
  let started = false;
  try {
    requireCurrent();
    started = true;
    const result = await boundedApproval(() => task(run.signal, requireCurrent), timeoutMs, expired, run.signal);
    requireCurrent();
    return result;
  } catch (error) {
    if (run.signal.aborted || error?.name === 'TimeoutError') {
      run.abort(error);
      if (started) {
        try { cancel?.(); } catch { /* still release the lock */ }
      }
    }
    throw error;
  } finally {
    signal?.removeEventListener?.('abort', abort);
    for (const event of events) host?.removeEventListener?.(event, reconcile);
    host?.document?.removeEventListener?.('visibilitychange', reconcile);
    host?.navigation?.removeEventListener?.('currententrychange', reconcile);
    if (active.current === run) active.current = null;
  }
}

// Legacy signers await transaction construction internally. Recheck at
// the actual handoff even if the outer caller already cancelled or expired.
export function reviewedSigner(provider, requireCurrent) {
  const signer = { isCovex: provider.isCovex };
  for (const name of ['signPskt', 'signTx']) {
    if (typeof provider[name] !== 'function') continue;
    signer[name] = (...args) => {
      requireCurrent();
      return provider[name](...args);
    };
  }
  return signer;
}

// A mixed spend also depends on the inputs the current wallet is NOT
// signing. Keep one immutable outpoint list for the entire approval, so a
// reservation arriving from another tab invalidates even a delayed reply.
export function planInputGuard(txJsonString, signInputs) {
  let parsed;
  try { parsed = JSON.parse(txJsonString); }
  catch { throw new Error('Invalid transaction JSON. Rebuild the spend before signing.'); }
  const tx = parsed?.transaction || parsed?.tx || parsed;
  const inputs = tx?.inputs;
  if (!Array.isArray(inputs) || !inputs.length) throw new Error('Missing transaction inputs. Rebuild the spend.');
  if (!Array.isArray(tx.outputs) || !tx.outputs.length) throw new Error('Missing transaction outputs. Rebuild the spend.');
  for (const { index, sighashType = 1 } of signInputs) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= inputs.length) throw new Error('Invalid signing input.');
    if (!isP2shSpk(inputs[index]?.utxo?.scriptPublicKey)) {
      requireFundingOutput(index, sighashType, tx.outputs.length);
    }
  }
  const points = inputs.map(input => {
    const point = input?.previousOutpoint || input;
    return { transactionId: point?.transactionId, index: point?.index };
  });
  return () => pendingChain.assertAvailable(points);
}

export async function requestPlanSignature(provider, txJsonString, signInputs, options, checkNetwork, signal, requireCurrent) {
  const indexes = signInputs.map(x => x.index);
  if (!indexes.length || new Set(indexes).size !== indexes.length ||
      indexes.some(i => !Number.isSafeInteger(i) || i < 0)) throw new Error('Invalid or duplicate signing input.');
  if (typeof txJsonString !== 'string') throw new Error('The wallet needs a serialized transaction.');
  // Snapshot the review before an asynchronous network read. Neither the
  // page form nor a provider may mutate the verifier's original input list.
  const selected = signInputs.map(entry => ({ ...entry }));
  const review = options == null ? {} : typeof globalThis.structuredClone === 'function'
    ? globalThis.structuredClone(options) : JSON.parse(JSON.stringify(options));
  await boundedApproval(checkNetwork, 12000, 'Wallet network check timed out. Retry signing.', signal);
  requireCurrent?.();
  const inputs = provider.isCovex === true ? markP2shInputs(txJsonString, selected) : selected;
  return boundedApproval(() => provider.signPskt({
    txJsonString, options: { ...review, signInputs: inputs },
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
export async function boundedPayment(active, check, submit, timeoutMs = 180000, validate) {
  let posted = false;
  return withWalletApproval(active, async (signal, requireCurrent) => {
    await boundedApproval(() => check(signal), 12000, 'Network check timed out. No payment requested.', signal);
    requireCurrent();
    posted = true;
    return submit();
  }, { timeoutMs, validate }).catch(error => {
    if (posted && (error?.name === 'TimeoutError' || error?.name === 'AbortError' ||
        /account changed|network changed|wallet closed/i.test(error?.message))) {
      const problem = new Error('Payment status unknown. Check wallet history before attempting another payment.');
      problem.outcomeUnknown = true;
      throw problem;
    }
    throw error;
  });
}
