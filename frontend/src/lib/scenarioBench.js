import { pathCase, signerRoles } from './scenarioLab.js';

// Four actor slots at most. Enumerate the smallest groups meeting all
// signature conditions and the largest groups still missing a signature.
// These are predictions against default inputs. Only the VM gives a verdict.
export function signerCases(view,index) {
  const path=view.paths[index];
  const ids=signerRoles(path);
  if (view.opaque || !ids.length || ids.length>4) return [];
  const base=pathCase(view,index);
  const variants=[];
  for(let mask=0;mask<2**ids.length;mask++) {
    const roles=ids.filter((_,i)=>mask&(1<<i));
    const accepted=path.stack.every(slot=>{
      if (slot.type==='signature') return roles.includes(slot.who);
      if (slot.type==='threshold') return slot.who.filter(id=>roles.includes(id)).length>=slot.required;
      return true;
    });
    variants.push({mask,roles,accepted});
  }
  return variants.filter(({mask,accepted})=>!ids.some((_,i)=>{
    const bit=1<<i;
    return accepted ? (mask&bit)&&variants[mask^bit].accepted :
      !(mask&bit)&&!variants[mask|bit].accepted;
  })).map(({roles,accepted})=>({
    ...base,
    name:roles.length?'Signers '+roles.map(r=>r.toUpperCase()).join(' + '):'No signers',
    // All enabled is the default, so Add signers can skip a matching case.
    ...(roles.length===ids.length?{}:{roles}),
    expected:accepted?'accepted':'rejected'
  }));
}

// Replaying a subset must preserve the identity of every existing row. Never
// assign a verdict to a different case when rows have been edited or removed.
export function compareOutcome(result,expected) {
  if (!result) return null;
  return {...result,match:expected==='observe'?null:result.verdict===expected};
}

// This is exactly the one-input, one-output fixture constructed in
// makeScenario. A VM rejection leaves the synthetic input untouched.
// No wallet balances, chain acceptance or fee policy are inferred.
export function sampleFlow(view,project,row,result) {
  const path=view.paths[row.index];
  const recipient=project.paths[row.index]?.rules.find(r=>r.type==='pay')?.who;
  const sameLock=row.variant!=='destination' && (!path?.dest || path.dest===view.lock);
  const destination=row.variant==='destination'?'Alternate test key':
    sameLock?'Same contract':
    recipient?project.actors.find(a=>a.id===recipient)?.name||'Recipient key':'Next contract';
  const blocked=result?.verdict==='rejected';
  const retained=blocked?'100000000':sameLock?row.value:'0';
  return {destination,retained,blocked,
    value:blocked?'0':row.value,
    fee:blocked?'0':String(100000000n-BigInt(row.value))
  };
}

// Hold the other case fields constant and change only who can contribute.
// This tests dependence on one role even when several groups overlap.
export function rolePairs(view,row,id) {
  const path=view.paths[row.index];
  const roles=signerRoles(path);
  if (view.opaque || !roles.includes(id)) return [];
  const base={...row,variant:row.variant==='destination'?'destination':'match',expected:'observe'};
  const create=(available,label)=>{
    const possible=path.stack.every(s=>s.type==='signature'?available.includes(s.who):
      s.type==='threshold'?s.who.filter(r=>available.includes(r)).length>=s.required:true);
    return {...base,roles:available,name:label+' '+id.toUpperCase(),
      expected:possible?'observe':'rejected'};
  };
  return [create([id],'Only'),create(roles.filter(r=>r!==id),'Without')];
}

export function comparePayments(view,project,cases,results) {
  const counts={tested:0,blocked:0,retained:0,payments:0,successors:0,belowFloor:0,paths:0};
  const paths=new Set();
  for (const [i,row] of cases.entries()) {
    const result=results[i];
    if (!result) continue;
    paths.add(row.index);
    counts.tested++;
    const change=sampleFlow(view,project,row,result);
    if (change.blocked) counts.blocked++;
    else if (change.retained!=='0') counts.retained++;
    else if (row.variant!=='destination'&&view.paths[row.index]?.dest?.startsWith('aa20')) counts.successors++;
    else counts.payments++;
    if (!change.blocked && result.cost?.belowFloor) counts.belowFloor++;
  }
  counts.paths=paths.size;
  return counts;
}

// Mirror sampleWitness slot placement. Do not copy any actual witness data.
export function witnessOrder(path,row) {
  const has=id=>!row.roles||row.roles.includes(id);
  const witness=[];
  for(const slot of path.stack) {
    if(slot.type==='threshold') {
      const present=slot.who.filter(has).length;
      for(let i=0;i<slot.required;i++)witness.push(i<present?'signature':'empty');
    } else if(slot.type==='signature')witness.push(has(slot.who)?'signature':'empty');
    else witness.push(slot.type);
  }
  if(row.variant==='missing')witness.shift();
  if(row.variant==='signature'&&witness.includes('signature'))witness[witness.indexOf('signature')]='incorrect signature';
  return [...witness,...path.controls.map(x=>x?'true':'false')];
}
