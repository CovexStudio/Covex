// Existing v1 signatures commit to a 32-byte round. A counter uses that
// same field to bind its immediate parent and fresh random salt. There is
// no new wallet command, authority, server room or approver identity.
import { terms, receipts, mergeApprovals, encodeAgreement, readAgreement } from './projectAgreement.js';
import { sha256Hex } from './platform/codec.js';

const format = 'covex-counter-v1';
const digest = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
const requireThat = (ok, message) => { if (!ok) throw new Error(message); };
const bytes = text => new TextEncoder().encode(text);
const max = 350000;

function roundFor(parent, salt) {
  requireThat(digest(parent) && digest(salt), 'Invalid previous version or counter round.');
  return sha256Hex(bytes(['Covex agreement parent v1',parent,salt].join('\n')));
}

function checkLink(room) {
  if (room.link) {
    const {parent,salt}=room.link;
    requireThat(parent!==room.proposal.digest && room.proposal.round===roundFor(parent,salt),
      'The previous version does not match this counterproposal.');
  }
}

// Rebuild every displayed and approved field. A count of receipts alone
// cannot establish consent. Keep the original in-memory project guard too.
function verified(room,network) {
  const t=room.proposal;
  const rebuilt=terms(room.project,network,t.amount,t.round);
  requireThat(['digest','message','source','id','amount','network','address'].every(k=>t[k]===rebuilt[k]) &&
    JSON.stringify(t.participants)===JSON.stringify(rebuilt.participants), 'These terms changed. Check the original file.');
  checkLink(room);
  return receipts(rebuilt,room.proofs);
}

export function fundingAgreement(room,project,network) {
  if (!room) return null;
  const t=room.proposal;
  const result={amount:t?.amount,digest:t?.digest,ready:false};
  if (!t || room.project!==project || room.incoming || (room.draft!=null && room.draft!==t.amount)) return result;
  try {
    result.ready=verified(room,network).length===t.participants.length;
  } catch { /* A damaged or mismatched review must never enable funding. */ }
  return result;
}

export function newProposal(project,network,amount,salt,prior=null) {
  if (prior) {
    verified(prior,network);
    requireThat(!prior.incoming, 'Finish reviewing the incoming file before making a counterproposal.');
  }
  const link=prior?{parent:prior.proposal.digest,salt}:null;
  const proposal=terms(project,network,amount,link?roundFor(link.parent,salt):salt);
  return {project,proposal,proofs:[],link,
    previous:prior?[prior.proposal.digest,...(prior.previous||[])].slice(0,16):[]};
}

export function agreementFile(room) {
  const t=room.proposal;
  const proofs=verified(room,t.network);
  // Matching receipts collected in different orders travel in one stable
  // participant order. Do not copy previous versions or private UI state.
  const order=t.participants.map(a=>a.key);
  proofs.sort((a,b)=>order.indexOf(a.key)-order.indexOf(b.key));
  const old=encodeAgreement(t,proofs);
  const text=room.link ? JSON.stringify({
    format,parent:room.link.parent,salt:room.link.salt,agreement:JSON.parse(old),
  },null,2) : old;
  requireThat(bytes(text).length<max, 'The agreement exceeds the file limit.');
  return {text,name:'covex-agreement-'+t.digest.slice(0,12)+'.json'};
}

export function importExchange(text,network) {
  requireThat(typeof text==='string' && text.length<max && bytes(text).length<max,'Choose an agreement under 350 KB.');
  // File parser messages can contain excerpts from an unrelated private
  // document. Give the user a reason without echoing any source bytes.
  let data;
  try {data=JSON.parse(text);} catch {throw new Error('Choose a complete agreement JSON file.');}
  const link=data?.format===format?{parent:data.parent,salt:data.salt}:null;
  if (link) requireThat(Object.keys(data).sort().join(',')==='agreement,format,parent,salt','Unrecognized counterproposal fields.');
  const raw=link?data.agreement:data;
  let next;
  try {
    requireThat(Array.isArray(raw?.approvals)&&raw.approvals.every(r=>Object.keys(r).sort().join(',')==='key,signature'),'Invalid approval.');
    next=readAgreement(JSON.stringify(raw),network);
  } catch {
    throw new Error('This agreement could not be verified. Check the network, project, amount and approvals.');
  }
  const room={...next,link,previous:link?[link.parent]:[]};
  checkLink(room);
  return room;
}

export function relation(room,next) {
  if (!room) return 'first';
  if (room.proposal.digest===next.proposal.digest) return 'matching';
  if (next.link?.parent===room.proposal.digest) return 'counter';
  if (room.link?.parent===next.proposal.digest || room.previous?.includes(next.proposal.digest)) return 'older';
  if (room.link && room.link.parent===next.link?.parent) return 'parallel';
  return 'unrelated';
}

export function acceptExchange(room,next,project,network) {
  const proofs=verified(next,network);
  const kind=relation(room,next);
  if (!room) return {...next,proofs};
  requireThat(room.project===project && (room.draft??room.proposal.amount)===room.proposal.amount,
    'Resolve local edits before opening another version.');
  verified(room,network);
  if (kind==='matching') return {
    ...room, incoming:null, link:room.link||next.link,
    proofs:mergeApprovals(room.proposal,room.proofs,proofs),
  };
  requireThat(kind==='counter','Only a counter to the active version can replace it.');
  return {...next,proofs,previous:[room.proposal.digest,...(room.previous||[])].slice(0,16)};
}

export function agreementChanges(room,next) {
  const current=room.project, incoming=next.project;
  const list=[];
  const add=(name,from,to)=>{
    if (from!==to) list.push({name,from:from||'None',to:to||'None'});
  };
  add('Lock amount',room.proposal.amount+' KAS',next.proposal.amount+' KAS');
  add('P2SH address',room.proposal.address,next.proposal.address);
  add('Project name',current.name,incoming.name);
  current.actors.forEach((a,i)=>{
    const b=incoming.actors[i];
    add('Participant '+a.id+' name',a.name,b.name);
    add('Participant '+a.id+' key',a.publicKey,b.publicKey);
  });
  const paths=Math.max(current.paths.length,incoming.paths.length);
  const rule=r=>r?JSON.stringify(r,Object.keys(r).sort()):'';
  for(let i=0;i<paths;i++){
    const a=current.paths[i],b=incoming.paths[i],label='Path '+(i+1);
    add(label+' name',a?.label,b?.label);
    for(let n=0;n<Math.max(a?.rules.length||0,b?.rules.length||0);n++){
      add(label+' rule '+(n+1),rule(a?.rules[n]),rule(b?.rules[n]));
    }
  }
  add('Witness types',current.witness.join(', '),incoming.witness.join(', '));
  if(!list.length && room.proposal.id!==next.proposal.id)add('Project checksum',room.proposal.id,next.proposal.id);
  return list;
}
