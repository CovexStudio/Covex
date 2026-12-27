// The caller owns a single connected session. Reconnecting with the same
// address starts a different session and cannot resume an earlier review.
export async function disablePrompt(address, signal, read, review, write) {
  if (!address || signal.aborted) return false;
  const challenge = await read();
  const nonce = challenge?.nonce;
  if (signal.aborted || challenge?.error || challenge?.ok === false || typeof nonce !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(nonce) ||
      challenge.message !== 'covex-renewal-prompt:' + address + ':' + nonce) return false;
  const signature = await review(challenge.message, null, signal);
  if (signal.aborted || typeof signature !== 'string' || !signature.trim()) return false;
  const saved = await write({address, enabled:false, signature, nonce});
  return !signal.aborted && saved?.ok === true && !saved.error &&
    saved.address === address && saved.renewal_prompt_enabled === false;
}
