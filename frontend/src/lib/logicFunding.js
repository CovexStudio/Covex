import { projectContext,buildProjectSpend } from './logicSpend.js';
import { buildGenesisPlan,kasToSompi } from './claim/genesisPlan.js';
import { assertStorageMass } from './storageMass.js';
import { makeScenario,simulationKeys } from './logicProject.js';
import { requestJson } from './submitCovenantSpend.js';

export function assessFunding(project,network){
  const {program,keys,address}=projectContext(project,network);
  for(const [i,path] of program.paths.entries()){
    if(!path.signers)throw new Error('Path '+(i+1)+' has no signature requirement. Funding is unavailable.');
    if(path.stack.some(slot=>slot.type==='preimage')||path.dest?.startsWith('aa20')||path.value)
      throw new Error('Exact values, secret commitments and successor outputs require independent recovery review. Funding is unavailable for this project.');
  }
  if(new Set(Object.values(keys)).size!==Object.keys(keys).length)throw new Error('Each participant must have a distinct key.');
  return {program,keys,address};
}
export function buildProjectFunding({project,network,coins,xonly,amount}){
  const {program,keys}=assessFunding(project,network);
  const amountSompi=kasToSompi(amount);
  if(!amountSompi||amountSompi>2100000000000000000n)throw new Error('Enter a positive KAS amount with at most eight decimal places.');
  if(!program.paths.some(path=>path.stack.some(slot=>[slot.who].flat().some(id=>keys[id]===xonly))))
    throw new Error('The funding account must be a signer on at least one path.');
  const seen=new Set();
  for(const c of coins){
    const id=c.txid+':'+c.index;
    if(seen.has(id)||!/^[0-9a-f]{64}$/.test(c.txid)||!Number.isInteger(c.index)||c.index<0||c.index>0xffffffff||
      typeof c.amount!=='bigint'||c.amount<=0n||c.amount>2100000000000000000n)throw new Error('Invalid or duplicate funding coin.');
    seen.add(id);
  }
  const plan=buildGenesisPlan({compile:{script_hex:program.redeem,p2sh_script_hex:program.lock,contract_name:'Studio project'},
    amountSompi,coins,xonly,bind:'plain'});
  assertStorageMass(plan.tx);
  if(plan.feeSompi*10n>amountSompi||plan.feeSompi>5000000n)throw new Error('The estimated funding fee is too high for this amount.');
  // Check that every branch can be constructed at this amount. Never request a real signature here.
  const coin={txid:'00'.repeat(32),index:0,scriptHex:program.lock,amountSompi:String(amountSompi)};
  const exits=program.paths.map((path,branch)=>{
    const preview=buildProjectSpend({project,network,branch,coin,recipient:path.dest?'':xonly});
    return {branch,fee:preview.fee,recipient:path.dest?preview.recipient:null};
  });
  return {...plan,exits};
}
export async function rehearseFunding(project,network,opts={}){
  assessFunding(project,network);
  const sample={...project,actors:project.actors.map(a=>({...a,publicKey:''}))};
  const fixture=simulationKeys();
  for(let i=0;i<sample.paths.length;i++){
    for(const test of ['match','missing']){
      const body=makeScenario(sample,network,fixture,i,test);
      const {ok,body:data}=await requestJson('/script/scenario',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(body),cache:'no-store'},opts);
      if(!ok||data?.broadcast!==false||data.context!=='p2sh-v0-synthetic'||data.result!==(test==='match'?'accepted':'rejected'))
        throw new Error('The sample execution for path '+(i+1)+' did not produce the expected result. Funding stopped.');
    }
  }
}
