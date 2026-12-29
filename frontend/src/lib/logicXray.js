import { explanation, kasAmount } from './logicProject.js';

// Only display typed ranges when the entire emitted program matches. This
// includes nested selectors, true results and the final string of ENDIFs.
export function typedRanges(view) {
  if(view?.opaque || !view?.paths?.length || !view.redeem)return null;
  let code='';
  const ranges=view.paths.map((path,i)=>{
    if(i)code+='67';
    if(i<view.paths.length-1)code+='63';
    const result=path.parts.map(({hex})=>{
      const start=code.length/2;
      code+=hex;
      return {start,end:code.length/2,hex};
    });
    code+='51';
    return result;
  });
  code+='68'.repeat(view.paths.length-1);
  return code===view.redeem?ranges:null;
}

// Four public participant slots give at most sixteen eligibility sets.
// Evaluate overlapping groups together instead of summing their thresholds.
function minimumSigners(path) {
  const slots=path.stack.filter(item=>item.who);
  const people=[...new Set(slots.flatMap(item=>item.who))];
  let minimum=people.length;
  for(let mask=0;mask<2**people.length;mask++) {
    const allowed=people.filter((id,i)=>mask&(1<<i));
    if(allowed.length<minimum && slots.every(slot=>[slot.who].flat().filter(id=>allowed.includes(id)).length>=(slot.required||1)))minimum=allowed.length;
  }
  return minimum;
}

export function pathEffects(project,view,index) {
  const path=project.paths[index],compiled=view.paths?.[index];
  if(!path || !compiled || compiled.parts.length!==path.rules.length)return null;
  const group=(...kinds)=>path.rules.filter(r=>kinds.includes(r.type));
  const signatures=group('approve','quorum');
  const commitments=group('secret','sha256');
  const recipients=group('pay','next','renew');
  const times=[];
  if(compiled.lock!=='0')times.push('DAA score ≥ '+compiled.lock);
  if(compiled.sequence!=='0')times.push('Relative delay ≥ '+compiled.sequence+' DAA units');
  const exact=compiled.value;
  const limits=exact?['Exactly '+kasAmount(exact)+' KAS']:[];
  if(!exact&&compiled.minOutput!=='0')limits.push('At least '+kasAmount(compiled.minOutput)+' KAS');
  if(!exact&&compiled.maxOutput)limits.push('At most '+kasAmount(compiled.maxOutput)+' KAS');
  if(compiled.feeCap)limits.push('Fee ≤ '+kasAmount(compiled.feeCap)+' KAS on one input');
  const fields=[
    ['Authorization',signatures.length?signatures.map(r=>explanation(r,project)):['No signature check on this path.']],
    ...(commitments.length?[['Proof',commitments.map(r=>explanation(r,project))]]:[]),
    ['Timing',times.length?times:['This path has no time restriction.']],
    ['Destination',recipients.length?[explanation(recipients[0],project)]:['This path does not choose a recipient.']],
    ['Amount',limits.length?limits:['No amount rule on this path.']],
  ];
  const cautions=[];
  if(!signatures.length)cautions.push('Anyone who meets the remaining conditions can use this path.');
  if(compiled.renew&&!exact&&compiled.minOutput==='0'&&!compiled.feeCap)
    cautions.push('Reusing the lock alone does not preserve the deposit.');
  if(group('next').length)cautions.push('The next locking script is fixed. Keep its matching redeem script for recovery.');
  if(view.paths.every(p=>p.renew))
    cautions.push('Every path returns to this lock. No path here releases funds to a different lock.');
  if(view.paths.length>1){
    const others=view.paths.filter(path=>path!==compiled);
    if(times.length || others.some(path=>path.lock!=='0'||path.sequence!=='0')) {
      cautions.push('This deadline alone does not close the other paths. A refund and a claim may compete once both sets of conditions hold.');
    }
    const required=minimumSigners(compiled);
    const weaker=view.paths.flatMap((p,i)=>minimumSigners(p)<required?[i+1]:[]);
    if(weaker.length)cautions.push('Path '+weaker.join(', ')+' can use fewer signer slots. Check its timing and remaining conditions.');
  }
  if(!compiled.renew&&recipients.length&&!exact&&compiled.minOutput==='0'&&!compiled.feeCap)
    cautions.push('A fixed destination alone does not reserve a minimum payment.');
  return {fields,cautions,selectors:compiled.controls.map(x=>x?'01':'empty')};
}

// Individual observations are scoped to a lexical arm. Never turn a byte
// inside a push, a dropped boolean, or an output read into authorization.
function observation(row) {
  const {byte,ref}=row;
  if(row.kind==='push')return null;
  if(!ref.usable)return ['Barrier', ref.name+' cannot establish a successful check here.'];
  if([0xad,0xaf].includes(byte))return ['Signature',ref.name+' requires a valid transaction signature check if reached.'];
  if([0xa9,0xab,0xac,0xae].includes(byte))return ['Signature',ref.name+' produces a result. Its use must be checked.'];
  if([0xd7,0xd8].includes(byte))return ['Message',ref.name+' checks a message. Transaction approval is unproven.'];
  if([0xb0,0xb1].includes(byte))return ['Timing',ref.name+' checks a stack operand. Its value and maturity are unproven.'];
  if(ref.name.startsWith('OpTxOutput'))return ['Output read',ref.name+' reads output data. A payout restriction is unproven.'];
  if(/^(OpCov|OpAuthOutput|OpInputCovenant|OpOutputCovenant|OpOutputAuthorizing)/.test(ref.name))
    return ['Binding read',ref.name+' reads covenant context. A valid transition is unproven.'];
  if([0x69,0x88,0x9d].includes(byte))return ['Guard',ref.name+' must pass if reached. Inspect its operands.'];
  return null;
}

export function structuralArms(rows,selection) {
  const arms=[],stack=[];
  const root={name:'Outside branches',depth:0,offset:rows[0]?.offset??0,checks:[],count:0};
  let arm=root;
  // Retain a parent offset, not a full path. A long nested program stays
  // linear and never expands into a combinatorial list of possible spends.
  for(const row of rows) {
    if(row.kind!=='push'&&(row.byte===0x63||row.byte===0x64)){
      stack.push({parent:arm,offset:row.offset,alternate:false});
      arm={name:row.ref.name+' (first arm)',depth:stack.length,offset:row.offset,
        parent:arm===root?null:arm.offset,checks:[],count:0};
      arms.push(arm);
    }else if(row.kind!=='push'&&row.byte===0x67){
      const scope=stack.at(-1);
      if(!scope||scope.alternate)return null;
      scope.alternate=true;
      arm={name:'OpElse alternate to +'+scope.offset,depth:stack.length,offset:row.offset,
        parent:scope.parent===root?null:scope.parent.offset,checks:[],count:0};
      arms.push(arm);
    }else if(row.kind!=='push'&&row.byte===0x68){
      if(!stack.length)return null;
      arm=stack.pop().parent;
    }else{
      if(!arm.count&&arm===root){arm.offset=row.offset;arms.push(root);}
      arm.count++;
      const obs=observation(row);
      if(obs)arm.checks.push({offset:row.offset,label:obs[0],note:obs[1]});
    }
    if(selection===row.offset)arm.selected=true;
  }
  if(stack.length)return null;
  return arms;
}

// An empty selection means the current token. Never jump from comments,
// whitespace or a selection that spans multiple instructions.
export function selectedInstruction(entries,from,to) {
  if(!Number.isInteger(from)||!Number.isInteger(to)||from<0||to<from)return null;
  const match=entries.find(r=>r.start<=from&&from<r.end&&to<=r.end);
  return match??null;
}
