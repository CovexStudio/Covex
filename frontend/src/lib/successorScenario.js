import { compileProject, example, importProject, samples } from './logicProject.js';
import { inspectPaths } from './pathsSource.js';
import { sampleTransaction, verifyTransaction } from './transactionScenario.js';
import { transactionIdFor } from '../wallet/core/broadcast.js';

// Only the pure v0 ID encoder is used. This module has no network operations.
const templates=['savings','vault','escrow','restricted','guarded'];
export const successorOptions=[
  ...templates.map(id=>[id,samples[id]]),
  ['paths','Typed paths.json'],['raw','Redeem hex or assembly'],['file','Public Studio project'],
];
const guard=(ok,message)=>{if(!ok)throw new Error(message);};

function compile(project,network,pub){
  guard(!project.analysisOnly&&!project.actors.some(actor=>actor.publicKey),
    'Use a sample project with blank participant keys. Fixed participants and analysis copies cannot be simulated here.');
  return {project,view:compileProject(project,network,pub)};
}

// Restrict imports to the existing public schema or the typed paths parser.
// In particular, never accept a serialized transaction, signature or outpoint.
export function readSuccessor(kind,text,network,pub) {
  guard(typeof text==='string'&&text.length<160000,'Select a public sample under 160 KB.');
  if(templates.includes(kind))return compile(example(kind,network),network,pub);
  const base=example('custom',network);
  if(kind==='file'){
    let project;
    try{project=importProject(text,network);}
    catch{throw new Error('Use an unmodified public Studio project for the current network.');}
    return compile(project,network,pub);
  }
  if(kind==='paths'){
    const {paths}=inspectPaths(text,base,network,pub);
    return compile({...base,paths,name:'Custom conditions'},network,pub);
  }
  guard(kind==='raw'&&text.trim(),'Enter the public redeem script. A lock hash alone cannot recover it.');
  try{return compile({...base,raw:text,name:'Raw successor'},network,pub);}
  catch{throw new Error('The redeem program could not be compiled. Check its hex or assembly in Code.');}
}

export function knownSuccessor(lock,network,pub) {
  for(const kind of templates){
    const sample=readSuccessor(kind,'',network,pub);
    if(sample.view.lock===lock)return sample;
  }
  return null;
}

export function syntheticParentId(tx) {
  return transactionIdFor({transaction:{
    version:0,lockTime:tx.lock,
    inputs:tx.inputs.map((i,index)=>({previousOutpoint:{transactionId:'00'.repeat(32),index},sequence:i.sequence})),
    outputs:tx.outputs.map(o=>({amount:o.value,scriptPublicKey:{version:0,scriptPublicKey:o.output}}))
  }});
}

// Match the local populated parent receipt and every prospective child lock
// before offering a follow-up. The service must still re-execute the parent.
export function successorSpend(report,output,program,branch,network,pub) {
  const {transaction,result}=report;
  guard(result.result==='accepted'&&Number.isInteger(output)&&transaction.outputs[output],
    'Select an output from an accepted parent.');
  verifyTransaction({transaction},null,result);
  guard(syntheticParentId(transaction)===result.reference_id,'The parent transaction ID changed. Run the parent again.');
  const coin=transaction.outputs[output];
  const next=compile(program.project,network,pub);
  guard(next.view.lock===coin.output&&next.view.redeem===program.view.redeem,
    'The proposed redeem script does not match this output. Keep the parent unchanged and check the successor.');
  guard(Number.isInteger(branch)&&(next.view.opaque?branch===0:next.view.paths[branch]),
    'Select a path in the matching successor.');
  return {next,draft:sampleTransaction(next.view,branch,coin.value)};
}
