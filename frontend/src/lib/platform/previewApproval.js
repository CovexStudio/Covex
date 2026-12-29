import { createEventDispatch } from './eventDispatch.js';
import { createEventReviews } from './eventReviews.js';
import { cleanPlan } from './txSign.js';
import { xonlyOfAddress } from '../claim/claimModel.js';

// Live preview requests stay in the top-level editor. A reloaded frame,
// new wallet or simulated coin cannot finish another review.
export function previewApproval(display, options = {}) {
  const reviews = createEventReviews(display, { timeout: 350000, ...options });
  const approvals = createEventDispatch(options);
  let live;
  function start(account) {
    approvals.clear();
    const clean = reviews.start();
    const current = live = { ...account, signal: reviews.signal() };
    return () => {
      if (live !== current) return;
      live = null;
      approvals.clear();
      clean();
    };
  }
  function owner() {
    if (!live || live.signal.aborted) throw new Error('The preview closed. Reload it to continue.');
    if (live.simulated) throw new Error('This is a simulation. Open a funded project and clear simulation to use a wallet.');
    if (!live.address || !live.covex) throw new Error('Connect Covex Wallet to review this request in Studio.');
    if (live.mismatch || (live.network && live.network !== 'mainnet')) throw new Error('Switch to Kaspa mainnet to use this preview.');
    return live;
  }
  async function sign(plan, open) {
    const current = owner();
    const raw = JSON.parse(JSON.stringify(plan));
    const key = xonlyOfAddress(current.address);
    if (!key) throw new Error('Select a Kaspa signing account first.');
    const safe = cleanPlan(raw, key);
    const value = await reviews.run(async signal => {
      signal.throwIfAborted();
      open();
      return reviews.ask('transaction', { plan: safe, raw }, signal);
    });
    if (!value) throw new Error('Declined in Studio.');
    current.signal.throwIfAborted();
    if (current !== live) throw new Error('The preview changed. Review the current plan.');
    approvals.release(value.body, current.signal, value.signed_by === 'wallet' ? current.address : undefined);
    return value;
  }
  function answer(sheet, reply) {
    sheet.answer(true, () => {
      if (reply.ok !== true) throw new Error(reply.error || 'Declined in Studio.');
      return reply.value;
    });
  }
  function send(params) { return approvals.send(params, owner().signal); }
  return { start, sign, send, answer };
}
