// The only consumer of this private file is the person transferring a claim
// secret. Never put it in a public project, an RPC request or browser storage.
import { commitmentHex } from '../deployLocks.js';
import { normalizePreimage } from './makers.js';

export function privateClaimFile(value) {
  const secret = normalizePreimage(value);
  return JSON.stringify({
    format: 'covex.private-claim.v1',
    hash_hex: commitmentHex(secret),
    preimage_hex: secret,
  }, null, 2) + '\n';
}

export function readPrivateClaim(text, expectedCommitment) {
  let data;
  try { data = typeof text === 'string' && text.length <= 512 && JSON.parse(text); }
  catch { /* use one generic error. JSON parse messages can contain private text */ }
  if (!data || data.format !== 'covex.private-claim.v1' ||
      Object.keys(data).length !== 3 || typeof data.preimage_hex !== 'string' ||
      !/^(?:[a-f0-9]{2}){1,64}$/.test(data.preimage_hex) ||
      commitmentHex(data.preimage_hex) !== data.hash_hex ||
      (expectedCommitment !== undefined && expectedCommitment !== data.hash_hex)) {
    throw new Error('Choose the matching private claim file saved for this payment.');
  }
  return data.preimage_hex;
}

export async function readClaimFile(file, expectedCommitment) {
  if (!file || !file.size || file.size > 512) throw new Error('Choose a private Covex claim file smaller than 513 bytes.');
  let text;
  try { text = await file.text(); }
  catch { throw new Error('Cannot read this file. Check access on this device.'); }
  return readPrivateClaim(text, expectedCommitment);
}

export function downloadClaim(secret) {
  const blob = new Blob([privateClaimFile(secret)], { type: 'application/json' });
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = 'covex-private-' + commitmentHex(secret).slice(0, 12) + '.json';
  try { document.body.append(a); a.click(); }
  finally { a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30_000); }
}
