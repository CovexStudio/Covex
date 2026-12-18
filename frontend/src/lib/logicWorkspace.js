// The only data crossing this boundary is the public redeem script and its network.
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { example } from './logicProject.js';

export const logicalWorkspaceId = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id) ? id : '';
const key = id => 'covex.logic.source.' + id;
const identity = (hex, network) => bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(['covex.logic', network, hex]))));

export function inspectWorkspace(hex, network, storage = sessionStorage) {
  if (!network || typeof hex !== 'string' || hex.length > 20000 || !/^(?:[a-fA-F0-9]{2})+$/.test(hex))
    throw new Error('Compile the current source to obtain the exact redeem script first.');
  const raw = hex.toLowerCase();
  const id = identity(raw, network);
  try {
    storage.setItem(key(id), raw);
    if (storage.getItem(key(id)) !== raw) throw new Error();
  } catch { throw new Error('Enable tab storage to inspect a separate copy. The original remains open.'); }
  return '/design?mode=Advanced&workspace=' + id;
}
export function readLogicWorkspace(id, network, storage) {
  try {
    if (!logicalWorkspaceId(id)) return null;
    const raw = (storage || sessionStorage).getItem(key(id));
    if (!raw || raw.length > 20000 || !/^(?:[a-f0-9]{2})+$/.test(raw) || identity(raw, network) !== id) return null;
    return { ...example('custom', network), name: 'Script copy ' + id.slice(0, 8), raw };
  } catch { return null; }
}
