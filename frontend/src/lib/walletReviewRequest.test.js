import { describe, expect, it, vi } from 'vitest';
import { walletReviewRequest } from './walletReviewRequest.js';

describe('withdrawing the current wallet review', () => {
  it.each([true,false])('ignores a late reply even when cancellation is unsupported, cancellable=%s', async supported => {
    const controller = new AbortController();
    const deferred = Promise.withResolvers();
    const cancel = vi.fn(() => { throw new Error('lost bridge'); });
    if (supported) deferred.promise.cancelCovexReview = cancel;
    const review = walletReviewRequest(controller.signal, () => deferred.promise);
    controller.abort(new Error('review withdrawn'));
    deferred.resolve('late receipt');
    await expect(review).rejects.toThrow('review withdrawn');
    expect(cancel).toHaveBeenCalledTimes(supported ? 1 : 0);
  });

  it('handles a cancellation during handoff and never opens a pre-aborted request', async () => {
    const controller = new AbortController();
    const reply = Object.assign(Promise.resolve('late'), {cancelCovexReview:vi.fn()});
    const review = walletReviewRequest(controller.signal, () => {
      controller.abort(new Error('expired'));
      return reply;
    });
    await expect(review).rejects.toThrow('expired');
    expect(reply.cancelCovexReview).toHaveBeenCalledOnce();
    const start = vi.fn();
    expect(() => walletReviewRequest(controller.signal, start)).toThrow('expired');
    expect(start).not.toHaveBeenCalled();
  });

  it('does not withdraw a completed approval or a later unrelated review', async () => {
    const controller = new AbortController();
    const reply = Object.assign(Promise.resolve('first'),{cancelCovexReview:vi.fn()});
    await expect(walletReviewRequest(controller.signal, () => reply)).resolves.toBe('first');
    controller.abort();
    expect(reply.cancelCovexReview).not.toHaveBeenCalled();
  });
});
