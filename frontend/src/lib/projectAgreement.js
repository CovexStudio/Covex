// Agreement receipts are public personal-message signatures. They are never
// passed to a transaction signer or included in an input witness.
import { exportProject, importProject, kasAmount } from './logicProject.js';
import { assessFunding, checkExactDeposit } from './logicFunding.js';
import { kasToSompi } from './claim/genesisPlan.js';
import { verifyMessageSignature } from '../wallet/core/signMessage.js';
import { sha256Hex } from './platform/codec.js';

function ensure(ok,message){if(!ok)throw new Error(message);}
const hex32=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
export function terms(project,network,amount,round){
  const {keys,program,address,exact}=assessFunding(project,network);
  const required=new Set(program.paths.flatMap(path=>path.stack.flatMap(s=>s.who?[s.who].flat():[])));
  const participants=project.actors.filter(a=>required.has(a.id)).map(a=>({name:a.name,key:keys[a.id]}));
  ensure(participants.length>1,'Include at least two signing participants with different public keys.');
  const sompi=kasToSompi(amount);
  ensure(sompi>=20000000n&&sompi<=2100000000000000000n,'Choose a supported amount of at least 0.2 KAS.');
  checkExactDeposit(exact,sompi);
  ensure(hex32(round),'Missing agreement round.');
  const source=exportProject(project);
  const id=JSON.parse(source).checksum;
  const message=['Covex agreement v1','Review only. No payment or authority to spend.',
    'Network '+network,'Lock '+kasAmount(sompi)+' KAS','Address '+address,'Project '+id,'Round '+round].join('\n');
  return {amount:kasAmount(sompi),network,round,id,address,participants,message,source,digest:sha256Hex(new TextEncoder().encode(message))};
}
export function receipts(proposal,proofs){
  ensure(Array.isArray(proofs)&&proofs.length<=proposal.participants.length,'Check the approval count.');
  const seen=new Set();
  return proofs.map(x=>{
    const {key,signature}=x||{};
    ensure(hex32(key)&&!seen.has(key)&&proposal.participants.some(a=>a.key===key),'Approval is duplicated or belongs to another signer.');
    ensure(typeof signature==='string'&&/^[a-f0-9]{128}$/i.test(signature)&&verifyMessageSignature(signature,proposal.message,key),
      'An approval does not match these exact terms.');
    seen.add(key);
    return {key,signature};
  });
}
export function encodeAgreement(t,proofs){
  return JSON.stringify({format:'covex-agreement-v1',round:t.round,amount:t.amount,digest:t.digest,source:t.source,
    approvals:receipts(t,proofs)},null,2);
}
export function readAgreement(raw,network){
  ensure(typeof raw==='string'&&raw.length<350000,'Choose a smaller agreement file.');
  const d=JSON.parse(raw);
  ensure(d?.format==='covex-agreement-v1'&&Object.keys(d).sort().join(',')==='amount,approvals,digest,format,round,source','Unrecognized agreement file.');
  const project=importProject(d.source,network);
  const proposal=terms(project,network,d.amount,d.round);
  ensure(proposal.digest===d.digest&&proposal.amount===d.amount,'The amount or agreement has changed.');
  return {project,proposal,proofs:receipts(proposal,d.approvals)};
}
export function mergeApprovals(proposal,original,extra){
  const all=receipts(proposal,[...original]);
  for(const x of receipts(proposal,extra))if(!all.some(a=>a.key===x.key))all.push(x);
  return all;
}
