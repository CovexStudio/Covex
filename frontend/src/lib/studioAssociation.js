import { loadSourceDraft, sourcePath } from './sourceProject.js';
import { fingerprint } from './platform/publication.js';

const key = (address, network) => 'covex.compiled.v1.' + fingerprint(network + '/' + address);
const update = () => window.dispatchEvent(new Event('covex:studio-projects'));

// Only a successful compilation begun by this account can create a pointer.
// The actual buffer stays in the original tab. Never use this for authority.
export function rememberCompile(owner, network, id, result, language, source) {
  if (!owner || !network || !id || !source || !result?.success || !/^(?:[0-9a-f]{2})+$/i.test(result.script_hex)) return;
  try {
    if (!sourceVisible(owner,network,id))return;
    const file = loadSourceDraft(network,id);
    if (file.active !== language || file.buffers[language] !== source) return;
    const k = key(owner, network);
    const rows = JSON.parse(sessionStorage.getItem(k) || '[]');
    const mark = { id, language, hash:fingerprint(source), at:Date.now(), name:result.contract_name || file.name };
    sessionStorage.setItem(sourceScope(network,id),k);
    sessionStorage.setItem(k,JSON.stringify([mark,...rows.filter(row=>row.id!==id)]));
    update();
  } catch { /* No durable source, so no Studio shortcut. */ }
}

export function associatedSources(owner,network,mine) {
  const rows=[];
  try {
    const marks=JSON.parse(sessionStorage.getItem(key(owner,network)) || '[]');
    for (const mark of marks) {
      try {
        const {id,language,hash,at,name}=mark;
        if (!sourceVisible(owner,network,id)) continue;
        const file=loadSourceDraft(network,id);
        if (!file.buffers[language] || file.active!==language || fingerprint(file.buffers[language])!==hash) continue;
        if (mine.some(row=>row.project_id===id && fingerprint(row.artifact?.original_source || row.source || '')===hash)) continue;
        rows.push({id,at,name:String(name || file.name),kind:'Awaiting funding',to:sourcePath(id),compiled:true});
      } catch { /* A missing or unreadable buffer is not an eligible project. */ }
    }
  } catch { /* Tab storage can be disabled. */ }
  return rows;
}

// An associated tab draft is visible only to the same address on this network.
// This is a display filter. It conveys no signing or publication authority.
const sourceScope=(network,id)=>'covex.source.scope.'+network+'.'+id;
export function sourceVisible(owner,network,id) {
  try {
    const tag=sessionStorage.getItem(sourceScope(network,id));
    return !tag || (!!owner && tag===key(owner,network));
  }catch{return false;}
}
export function otherScratch(owner,network) {
  return fingerprint('covex:alternate/'+network+'/'+(owner||'guest')).slice(0,32);
}
export function refreshAssociated(owner,network,id) {
  if (!owner) return;
  try {
    if (JSON.parse(sessionStorage.getItem(key(owner,network))||'[]').some(row=>row.id===id))
      window.dispatchEvent(new Event('covex:source-updated'));
  }catch { /* Storage may be unavailable. */ }
}
