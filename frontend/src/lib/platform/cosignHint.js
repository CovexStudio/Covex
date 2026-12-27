import { postHintSoon } from './api.js';
import { decodeCvx1 } from './codec.js';

export function reportCosignHint(r, body, out, { checkOnly = false, postHint = postHintSoon } = {}) {
  if (checkOnly || !out?.txid) return false;
  const pid = r?.u?.meta?.project_id || r?.meta?.project_id || '';
  const ph = String(body?.transaction?.payload || '');
  if (!pid || !decodeCvx1(ph)) return false;
  Promise.resolve(postHint({ project_id: pid, txid: out.txid, payload_hex: ph })).catch(() => {});
  return true;
}
