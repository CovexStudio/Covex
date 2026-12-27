// Display hints only. Reopen the original spend and verify it independently
// before showing a review. The waiting list has one row per spend ID.
export function waitingSummary(entries,signer,now=Date.now()) {
  const valid=new Map(), conflicts=new Set();
  let incomplete=false;
  if(!Array.isArray(entries)) return {rows:[],incomplete:true};
  for(const entry of entries){
    const id=entry?.id;
    if(typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)){
      incomplete=true;
      continue;
    }
    const earlier=valid.get(id);
    const fields=['slots','signed','expires_ms','entry','project','note'];
    if(!Array.isArray(entry.signers)||!entry.signers.includes(signer)||
       !Number.isSafeInteger(entry.expires_ms)||entry.expires_ms<=now||
       !Number.isInteger(entry.slots)||entry.slots<1||entry.slots>200||
       !Number.isInteger(entry.signed)||entry.signed<0||entry.signed>entry.slots||
       [entry.entry,entry.project,entry.note].some(v=>v!=null&&typeof v!=='string')||
       (earlier&&fields.some(field=>entry[field]!==earlier[field]))){
      incomplete=true;
      valid.delete(id);
      conflicts.add(id);
    }else if(!conflicts.has(id)) valid.set(id,entry);
  }
  return {rows:[...valid.values()],incomplete};
}
