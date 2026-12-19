import { boundedApproval } from './signingRequest.js';

const TERMS_WAIT_MS = 180_000;

// One intent owns the gesture, provider request and network read. A duplicated
// click must not share a successful reply and start a second downstream action.
export async function connectOnce(active, task, { pending, report } = {}) {
  if (active.current && !active.current.signal.aborted) {
    return { success: false, busy: true, cancelled: true, error: 'A wallet connection is already in progress.' };
  }
  const attempt = new AbortController();
  const { signal } = attempt;
  active.current = attempt;
  const current = () => active.current === attempt && !signal.aborted;
  const cancelled = { success: false, cancelled: true, stale: true, error: 'Wallet connection cancelled.' };
  const acknowledge = async ask => {
    const deadline = Date.now() + TERMS_WAIT_MS;
    // The global terms dialog may outlive this particular intent. Its later
    // click can still accept the terms, but cannot open a wallet for this run.
    let open = true;
    try {
      const accepted = await boundedApproval(
        () => ask(() => open && current() && Date.now() < deadline),
        TERMS_WAIT_MS, 'Connection expired. Select the wallet again to retry.', signal,
      );
      signal.throwIfAborted();
      return accepted;
    } finally { open = false; }
  };
  try {
    pending?.(true);
    const result = await task({ signal, acknowledge });
    return current() ? result : cancelled;
  } catch (error) {
    if (!current()) return cancelled;
    const expired = error?.name === 'TimeoutError';
    const message = expired ? 'Connection expired. Select the wallet again to retry.'
      : 'Could not connect to your wallet. Unlock it and try again.';
    report?.(message);
    return { success: false, cancelled: expired, error: message };
  } finally {
    if (active.current === attempt) {
      active.current = null;
      pending?.(false);
    }
  }
}
