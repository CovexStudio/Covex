import {importProject,explanation,kasAmount} from '../../src/lib/logicProject.js';
import {projectContext,buildProjectSpend,assembleSpend,preimageKey} from '../../src/lib/logicSpend.js';

import { setupGroup } from './group-ui.js';
import { matchSingleCoin, MAX_RECORD } from './evidence.js';

const by=id=>document.getElementById(id);
const show=(id,text)=>{by(id).textContent=text;};
let project,context,plan,snapshot,stopWatch,serial=0;
function message(text){
  show('status',text);
  if(text)by('status').scrollIntoView({block:'center'});
}
function perform(task){
  return async()=>{try{message('');await task();}catch(e){message(e instanceof SyntaxError?'Invalid JSON file. Select the original project.':e.message);}};
}
function download(name,data){
  const href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  const link=document.createElement('a');
  link.href=href;link.download=name;link.click();
  setTimeout(()=>URL.revokeObjectURL(href),2000);
}
function input(parent,labelText,key,limit){
  const label=document.createElement('label'),field=document.createElement('input');
  label.textContent=labelText;
  field.dataset.key=key;field.maxLength=limit;
  field.autocomplete='off';field.spellcheck=false;
  field.setAttribute('autocapitalize','none');
  if(parent==='preimages')field.type='password';
  label.append(field);by(parent).append(label);
}
const values=id=>Object.fromEntries([...by(id).querySelectorAll('input')].filter(el=>el.value||id==='preimages').map(el=>[el.dataset.key,el.value.trim()]));
function current(){
  if(!snapshot||!plan)throw Error('Check the current coin record and review the transaction again.');
  snapshot.assertCurrent();
}
function invalidate(){
  serial++;stopWatch?.();stopWatch=null;snapshot=null;
  show('freshness','');
  by('unsigned').disabled=true;by('finish').disabled=true;
  plan=null;by('review').hidden=true;
  by('signers').replaceChildren();show('terms','');show('details','');
}
function clear(){
  invalidate();project=null;context=null;
  by('group-open').hidden=false;
  by('context').hidden=true;by('reset').hidden=true;
  by('path').replaceChildren();by('preimages').replaceChildren();
  by('context').querySelectorAll('input').forEach(el=>{el.value='';});
  for(const id of ['identity','title','rules','status'])show(id,'');
}
function pathChanged(){
  invalidate();
  const i=Number(by('path').value),path=context.program.paths[i];
  show('rules',project.paths[i].rules.map(r=>explanation(r,project)).join('\n'));
  by('destination').hidden=!!path.dest;by('recipient').value='';
  by('preimages').replaceChildren();
  const commitments=path.stack.filter(s=>s.type==='preimage');
  for(const [key,slot] of new Map(commitments.map(s=>[preimageKey(s),s]))){
    const algo=slot.algorithm==='sha256'?'SHA-256':'BLAKE2b-256';
    input('preimages','Preimage in hex for '+algo+' '+slot.hash+' · public when spent',key,1040);
  }
}
function reset(){clear();by('file').value='';}
function init(){
  if(location.protocol!=='file:'||window.top!==window){
    message('Save this HTML file and verify its checksum. Then open the local copy outside the website.');
    return;
  }
  reset();by('load').hidden=false;
  setupGroup({ perform, message, download,
    open:()=>{reset();by('load').hidden=true;},
    close:()=>{reset();by('load').hidden=false;},
  });
  by('file').onchange=perform(async()=>{
    clear();const run=serial;
    const file=by('file').files[0];
    if(!file||file.size>160000)throw new Error('Select a public project smaller than 160 KB.');
    const source=await file.text();
    if(run!==serial)return;
    const network=JSON.parse(source)?.project?.network;
    project=importProject(source,network);
    context=projectContext(project,network);
    by('group-open').hidden=true;
    by('reset').hidden=false;by('context').hidden=false;
    show('title',project.name);
    show('identity','Network · '+network+'\nProject address · '+context.address+'\nVerify this address against the original funding transaction.');
    project.paths.forEach((p,i)=>by('path').add(new Option((i+1)+' · '+p.label,String(i))));
    pathChanged();
  });
  by('context').oninput=invalidate;
  by('path').onchange=pathChanged;
  by('evidence').onchange=invalidate;
  by('prepare').onclick=perform(async()=>{
    invalidate();
    if(!/^(0|[1-9][0-9]{0,9})$/.test(by('index').value))throw new Error('Enter the previous output index.');
    const run=serial,file=by('evidence').files[0];
    if(!file||file.size>MAX_RECORD)throw Error('Select an independent coin record of at most 32 KiB.');
    const evidence=await file.text();
    if(run!==serial)return;
    const coin={txid:by('txid').value.trim().toLowerCase(),index:Number(by('index').value),
      amountSompi:by('amount').value,scriptHex:by('lock').value.trim().toLowerCase()};
    snapshot=matchSingleCoin(evidence,coin);
    plan=buildProjectSpend({project,network:project.network,branch:Number(by('path').value),recipient:by('recipient').value.trim(),
      coin,preimages:values('preimages')});
    current();
    stopWatch=snapshot.watch(reason=>{
      invalidate();by('evidence').value='';message(reason);
    });
    show('freshness',snapshot.summary);
    by('unsigned').disabled=false;by('finish').disabled=false;
    show('terms',[(plan.path.renew?'Re-lock at · ':'Destination · ')+plan.recipient,'Receives · '+kasAmount(plan.tx.outputs[0].value)+' KAS',
      'Fee · '+kasAmount(plan.fee)+' KAS','Lock time · '+plan.tx.lockTime,'Sequence · '+plan.tx.inputs[0].sequence,
      ...(plan.renewalExit?['Same lock. Relative delays restart. Check path '+(plan.renewalExit.branch+1)+' for a later withdrawal.']:plan.path.dest?.startsWith('aa20')?['Requires a separate successor script to spend again.']:[])].join('\n'));
    show('details',JSON.stringify(plan.tx,null,2)+'\nSIGHASH_ALL · '+plan.digest);
    for(const signer of plan.signers)input('signers',signer.name+' · '+signer.key,signer.id,130);
    by('review').hidden=false;by('review').scrollIntoView();
  });
  by('unsigned').onclick=perform(()=>{
    current();
    download('project-unsigned.json',plan.tx);
  });
  by('finish').onclick=perform(()=>{
    current();
    const body=assembleSpend(plan,values('signers'),values('preimages'));
    current();
    download('project-transaction.json',body.transaction);
    message('Transaction export requested. No node check or broadcast occurred.');
  });
  by('reset').onclick=reset;
  window.addEventListener('pagehide',reset);
}
init();
