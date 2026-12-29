// Older browsers have AbortController without AbortSignal.any or timeout.
// Always cancel in one direction, from the event to the individual request.
export function chatDeadline(ms, session, reason) {
  const controller = new AbortController();
  const cancel = () => controller.abort(session.reason);
  if (session?.aborted) {
    cancel();
    return { signal: controller.signal, dispose() {} };
  }
  const dispose = () => {
    clearTimeout(timer);
    session?.removeEventListener('abort', cancel);
    controller.signal.removeEventListener('abort', dispose);
  };
  const timer = setTimeout(() => {
    controller.abort(reason ?? new DOMException('The operation timed out.', 'TimeoutError'));
  }, ms);
  session?.addEventListener('abort', cancel, { once: true });
  controller.signal.addEventListener('abort', dispose, { once: true });
  return { signal: controller.signal, dispose };
}

export function chatTimeout(ms, session) {
  const signals = globalThis.AbortSignal;
  if (signals?.timeout && (!session || signals.any)) {
    const timeout = signals.timeout(ms);
    return session ? signals.any([session, timeout]) : timeout;
  }
  return chatDeadline(ms, session).signal;
}
