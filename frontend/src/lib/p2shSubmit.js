// Shared helpers for POST /covenant/p2sh/submit-signed.
//
// The wallet signer returns { signatures: [{ index, signature_hex }] } (lib/redeemer/walletSigner.js).
// The backend contract is { signatures: [{ signer_xonly, signature_hex }] }. A single input spend knows
// its signer from prepare-spend, so the page names it here instead of sending the bare wallet shape.

export function withSignerXonly(signatures, signerXonly) {
  const key = String(signerXonly || '').trim().replace(/^0x/i, '').toLowerCase();
  return (Array.isArray(signatures) ? signatures : []).map((s) => ({
    ...s,
    signer_xonly: String(s?.signer_xonly || key).trim().replace(/^0x/i, '').toLowerCase(),
  }));
}

// Read the answer as text first. A server that refuses the body before the handler runs answers with
// plain text, and res.json() would show the owner a raw parse error such as "Unexpected token 'F'".
export async function readSubmitResponse(res) {
  let text = '';
  try { text = await res.text(); } catch { text = ''; }
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (body && typeof body === 'object') return body;
  const status = Number(res?.status) || 0;
  return {
    success: false,
    error: `The spend could not be submitted${status ? ` (the server answered ${status})` : ''}. Nothing was sent. Reload the page and try again, and tell Covex if it keeps happening.`,
  };
}

export async function postSubmitSigned(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return readSubmitResponse(res);
}
