import { mainnetAddress, walletOnMainnet } from '../../lib/personalDisplay.js';
import { listMine } from '../../lib/platform/myCovenants.js';
import { listProjects } from '../../lib/platform/api.js';
import { associatedSources } from '../../lib/studioAssociation.js';
import { readSession, listWorkspaces } from './ideApi.js';
import { fundedIdentity } from './fundedWorkspace.js';
import { pickerId, walletRows, kas } from './projectRows.js';
import { plainName } from './projectName.js';

export function connectedOwner({ address, appNetwork, network, networkMismatch }) {
  return !networkMismatch && walletOnMainnet(appNetwork) && (!network || walletOnMainnet(network)) &&
    mainnetAddress(address) ? address : '';
}

export function projectLibrary(owner, mine, workspaces, published, network='mainnet') {
  if (!owner) return [];
  const visible = mine.filter(c=>c?.owner===owner && fundedIdentity(c));
  const byId = new Map();
  for (const c of visible) {
    const id = fundedIdentity(c);
    const pending = c.submission==='accepted';
    const kind = c.spent===true || c.unspent===false ? 'Spent' : pending ? 'Pending confirmation' : c.claimed ? 'Claimed' : 'Funded';
    byId.set(id,{id,kind,funding:kind,amount:kas(c.sompi),tx:!c.covenant_id,at:c.saved_at,created:c.saved_at,
      name:c.project_name && c.project_name!=='Untitled' ? c.project_name : plainName(c.contract) || 'Covenant',local:true,address:c.address,txid:c.txid,index:c.index,lock:c.script_hash});
  }
  for (const w of workspaces) {
    const id=pickerId(w?.cid);
    if (!id || (w.owner && w.owner!==owner) || (w.network && w.network!==network)) continue;
    const local=byId.get(id);
    byId.set(id,{kind:'Saved workspace',created:w.created*1000,...local,id,edited:w.updated*1000,
      name:String(w.name || local?.name || w.title || plainName(w.contract) || 'Workspace'),
      at:Math.max(Number(w.updated)*1000||0,local?.at||0)});
  }
  for (const p of published) {
    const event=pickerId(p?.id);
    if (!event || (p.network && p.network!==network) || (p.record?.network && p.record.network!==network)) continue;
    for (const {id,name,at} of walletRows([p],owner)) {
      const current=byId.get(id);
      if (current?.event && current.eventAt>=at) continue;
      byId.set(id,{...current,id,event,eventAt:at,published:p.created_at*1000,name:String(name),
        edited:Math.max(current?.edited||0, at>p.created_at*1000 ? at : 0),
        kind:current?.kind==='Spent'?'Spent':'Published',at:Math.max(at,current?.at||0)});
    }
  }
  return [...byId.values(),...associatedSources(owner,network,visible).map(r=>({...r,created:r.at}))];
}

export function localRows(owner,network,remote) {
  return projectLibrary(owner,listMine(),remote.saved,remote.published,network);
}

const realId = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) && !/^0+$/.test(value);
const available = (item, network) => !!item && !item.deleted && !item.removed &&
  (!item.network || item.network === network);

// Keep the full picker available by direct URL. An address in a participant
// record, a compiled buffer, or an arbitrary Studio URL is not a creator.
// Hosted summaries omit the owner by design. Only remoteRows may supply them
// after checking that the same owner's session is still active.
export function hasCreatorProject(owner, network, mine, remote) {
  if (!owner || !walletOnMainnet(network)) return false;
  return mine.some(c => c?.owner === owner && !c.claimed && !!fundedIdentity(c)) ||
    remote.saved.some(w => available(w, network) && realId(w.cid) &&
      (w.owner === owner || w.owner == null) && Number.isSafeInteger(w.rev) && w.rev > 0 &&
      Number.isSafeInteger(w.files) && w.files > 0) ||
    remote.published.some(p => available(p, network) && realId(p.id) && p.owner_address === owner &&
      available(p.record, network) && Array.isArray(p.record.roots) &&
      p.record.roots.some(root => realId(root?.covenant_id)));
}

export function creatorPresence(owner, network, remote) {
  return hasCreatorProject(owner, network, listMine(), remote);
}
export async function remoteRows(owner,signal) {
  const candidate=readSession(owner);
  const session = candidate && typeof candidate.token === 'string' &&
    /^[a-f0-9]{64}$/.test(candidate.token) && Number.isFinite(candidate.expires) ? candidate : null;
  const [cloud,events]=await Promise.allSettled([
    session ? listWorkspaces(session.token,signal) : [],
    listProjects({owner},{signal}),
  ]);
  const same=session && session.token===readSession(owner)?.token;
  return {
    saved:same && Array.isArray(cloud.value) ? cloud.value : [],
    recheckAt:same ? session.expires * 1000 - 60000 : 0,
    published:Array.isArray(events.value)?events.value:[],
    error:!Array.isArray(cloud.value)||!Array.isArray(events.value)
  };
}
