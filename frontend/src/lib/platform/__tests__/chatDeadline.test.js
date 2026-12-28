import { afterEach, expect, it, vi } from 'vitest';
import { chatLookup, chatSubmissionSignal } from '../chat/review.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('keeps session cancellation and expiry on engines without static signal helpers', () => {
  vi.useFakeTimers();
  vi.stubGlobal('AbortSignal', {});
  const session = new AbortController();
  const first = chatSubmissionSignal(session.signal, 750);
  const reason = new Error('Closed event');
  session.abort(reason);
  expect(first.reason).toBe(reason);
  expect(chatSubmissionSignal(session.signal, 750).reason).toBe(reason);
  expect(vi.getTimerCount()).toBe(0);
  const next = new AbortController();
  const signal = chatSubmissionSignal(next.signal, 750);
  vi.advanceTimersByTime(749);
  expect(signal.aborted).toBe(false);
  vi.advanceTimersByTime(1);
  expect(signal.aborted).toBe(true);
  expect(signal.reason.name).toBe('TimeoutError');
  expect(next.signal.aborted).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it('detaches finished reads and promptly rejects an interrupted, unresponsive lookup', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('AbortSignal', {});
  const session = new AbortController();
  const remove = vi.spyOn(session.signal, 'removeEventListener');
  expect(await chatLookup(session.signal, async () => 'ok')).toBe('ok');
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  const read = vi.fn(() => new Promise(() => {}));
  const lookup = chatLookup(session.signal, read);
  session.abort(new Error('Closed event'));
  await expect(lookup).rejects.toThrow('Closed event');
  expect(read.mock.calls[0][0].aborted).toBe(true);
  await expect(chatLookup(session.signal, read)).rejects.toThrow('Closed event');
  expect(read).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
