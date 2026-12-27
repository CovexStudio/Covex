import { caseIssue, pathCase, signerRoles } from './scenarioLab.js';
import { outputRange } from './logicProject.js';
import { disassemble } from './scriptBench.js';

// Describe checks in program order. A skipped branch, a discarded boolean
// and pushed bytes must never be treated as evidence of a required rule.
const checks = new Map([
  [0xa9,'ECDSA quorum'], [0xab,'ECDSA signature'], [0xac,'Schnorr signature'],
  [0xad,'Signature required here'], [0xae,'Schnorr quorum'], [0xaf,'Quorum required here'],
  [0xb0,'Absolute lock'], [0xb1,'Relative lock'], [0x88,'Equality required here'],
  [0x9d,'Numeric equality required here'], [0x69,'True value required here'],
  [0xd7,'Message signature'], [0xd8,'Message signature']
]);
export function scriptTrace(hex) {
  return disassemble(hex).map(row => {
    const pushed = row.kind === 'push';
    const category = pushed ? 'Data' : row.kind === 'flow' ? 'Branches' :
      checks.has(row.byte) ? 'Checks' : 'Other';
    const label = pushed ? 'Push '+row.size+(row.size===1?' byte':' bytes') :
      (checks.get(row.byte) || row.ref.name);
    return { ...row, category, label };
  });
}

// Preserve exact inputs and produce tests the engine can actually represent.
// Opaque raw scripts have no inferred success criteria.
export function quickChecks(view, index, slots) {
  const base = pathCase(view,index), path = view.paths[index];
  const rows = [{...base,name:'Selected path'}];
  const add = (name, values) => rows.push({...base, name, ...values, expected:view.opaque?'observe':'rejected'});
  if(view.opaque?slots:path.stack.length) add('Missing witness',{variant:'missing'});
  if(path?.signers) add('Incorrect signature',{variant:'signature'});
  if(base.lock!=='0') add('Too early',{lock:String(BigInt(base.lock)-1n)});
  if(base.sequence!=='0') add(base.lock==='0'?'Too early':'Sequence too low',{sequence:String(BigInt(base.sequence)-1n)});
  if(path?.dest) add('Different destination',{variant:'destination'});
  if(path?.value) {
    if(path.value==='1') add('One sompi more',{value:'2'});
    else add('One sompi less',{value:String(BigInt(path.value)-1n)});
  }else if(path){
    const range=outputRange(path);
    if(range.possible&&range.low>1n)add('Below minimum',{value:String(range.low-1n)});
    if(range.possible&&range.high<100000000n)add('Above maximum',{value:String(range.high+1n)});
  }
  if(path?.stack.some(x=>x.type==='preimage')) add('Incorrect secret',{variant:'secret'});
  // For a single group, compare eligible signers on either side of the
  // threshold. The witness builder supplies exactly the required signatures
  // in script order even when extra participants are available.
  const signing=path?.stack.filter(slot=>slot.who) || [];
  if(signing.length===1 && signing[0].type==='threshold') {
    const {required,who}=signing[0];
    for(const n of [required-1,required,required+1]) {
      if(n>who.length)continue;
      rows.push({...base,name:n+' available of '+who.length,roles:who.slice(0,n),
        expected:n<required?'rejected':base.expected});
    }
  }
  return rows;
}

// Static checks help explain a prediction but never stand in for replay.
export function scenarioFacts(view, row, slots) {
  const issue = caseIssue(row,view,slots);
  if (issue) return {issue};
  const path = view.paths[row.index], roles = signerRoles(path);
  const enabled = row.roles ?? roles;
  const has = id => enabled.includes(id);
  const checks = [];
  for (const s of path?.stack || []) {
    if (s.type === 'signature') checks.push({type:'signature', ids:[s.who], signed:has(s.who)?[s.who]:[], required:1});
    if (s.type === 'threshold') checks.push({type:'quorum', ids:s.who, signed:s.who.filter(has).slice(0,s.required), required:s.required});
  }
  const reasons = [];
  if (checks.some(c=>c.signed.length<c.required)) reasons.push('The selected participants leave at least one signature slot empty.');
  if (path && BigInt(row.lock)<BigInt(path.lock)) reasons.push('The transaction lock time is below this path’s minimum.');
  if (path && path.lock!=='0' && BigInt(row.lock)>=500000000000n) reasons.push('This path expects a DAA score. The supplied lock time uses timestamp units.');
  if (path && path.sequence!=='0' && (BigInt(row.sequence)&0xffffffffn)<BigInt(path.sequence)) reasons.push('The low 32 bits of the sequence fall below the relative delay.');
  if (path?.value && path.value!==row.value) reasons.push('The output differs from the exact amount in the script.');
  if (BigInt(path?.minOutput||0)>BigInt(row.value)) reasons.push('The only output pays less than the required minimum.');
  if (path?.maxOutput&&BigInt(path.maxOutput)<BigInt(row.value)) reasons.push('The only output exceeds the maximum amount.');
  if (path?.feeCap&&100000000n-BigInt(row.value)>BigInt(path.feeCap)) reasons.push('The proposed fee exceeds the limit for one input and one output.');
  if (path&&!outputRange(path).possible) reasons.push('These amount and fee limits cannot be met with 1 KAS. Use Transaction to change the input.');
  if (row.variant==='destination' && path?.dest) reasons.push('The test output pays a different locking script.');
  if (row.variant==='signature') reasons.push('One sample signature is changed after signing.');
  if (row.variant==='secret') reasons.push('The sample preimage is replaced with an incorrect value.');
  if (row.variant==='missing') reasons.push(view.opaque?'The witness stack is empty.':'The first witness item is omitted.');
  return {checks, roles, enabled, reasons, remainder:String(100000000n-BigInt(row.value)),
    output:row.variant==='destination'?'Alternate sample key':path?.dest?'Required locking script':'Same sample P2SH lock'};
}
