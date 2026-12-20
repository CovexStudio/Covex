import { inRequestWindow } from '../approvalWindow.js';

const CHANGE = 'The event or wallet changed. Open the current action and review it again.';
const EXPIRED = 'Review expired. Check the event and choose the action again.';

/** Only the exact outstanding request may settle a trusted sheet. No FIFO:
 * a second request must never replace a review or appear as the next approval. */
export function createEventReviews(display, { timeout = 120000, now = Date.now, host = globalThis.window } = {}) {
  let active;
  let controller;
  let task;
  const changed = () => new Error(CHANGE);
  function close(reason = changed()) {
    active?.reject(reason);
    controller?.abort(reason);
    task = undefined;
    controller = undefined;
  }
  function start() {
    close();
    controller = new AbortController();
    return close;
  }
  function signal() {
    if (!controller) throw changed();
    return controller.signal;
  }
  function ask(type, fields, parent = signal()) {
    return new Promise((resolve, reject) => {
      if (parent.aborted || !controller) return reject(changed());
      if (active) return reject(new Error('Finish the open review before requesting another action.'));
      const started = now();
      const session = signal();
      const expired = () => now() < started || now() - started >= timeout;
      const expire = () => finish(reject, new Error(EXPIRED));
      const resume = () => { if (expired()) expire(); };
      const abort = () => finish(reject, parent.reason || changed());
      const timer = setTimeout(expire, timeout);
      const record = { reject: err => finish(reject, err) };
      function finish(settle, value) {
        if (active !== record) return;
        active = undefined;
        clearTimeout(timer);
        host?.removeEventListener('focus', resume);
        host?.removeEventListener('pageshow', resume);
        host?.document?.removeEventListener('visibilitychange', resume);
        parent.removeEventListener('abort', abort);
        display(null);
        settle(value);
      }
      active = record;
      host?.addEventListener('focus', resume);
      host?.addEventListener('pageshow', resume);
      host?.document?.addEventListener('visibilitychange', resume);
      parent.addEventListener('abort', abort, { once: true });
      display({ type, ...fields, answer(yes, effect) {
        if (active !== record) return;
        if (expired()) return expire();
        if (session.aborted || parent.aborted) return abort();
        try { finish(resolve, yes === true && (effect ? effect() : true)); }
        catch (err) { finish(reject, err); }
      } });
    });
  }
  async function run(work) {
    if (task || active) throw new Error('An event action is already open. Complete or cancel it first.');
    const current = signal();
    const id = {};
    task = id;
    try {
      return await inRequestWindow(work, 360000, 'The event action expired. Review its status before trying again.', current);
    } finally {
      if (task === id) task = undefined;
    }
  }
  return { start, close, signal, ask, run };
}
