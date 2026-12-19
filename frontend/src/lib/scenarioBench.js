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
