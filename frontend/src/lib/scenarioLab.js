import { apiUrl } from './apiBase.js';
import { makeScenario } from './logicProject.js';

export const CASE_LIMIT = 12;
const maxInput = 100000000n;
const uint64 = 18446744073709551615n;
const digits = s => typeof s === 'string' && /^(0|[1-9]\d{0,19})$/.test(s);
export const expectations = { observe:'Observe only', accepted:'Accept', rejected:'Reject' };

export function pathCase(view, index) {
  const branch = view.paths[index];
  if (!view.opaque && !branch) throw new Error('Choose an existing path.');
  return {
    name:view.opaque ? 'Raw script' : branch.label || 'Path '+(index+1),
    index:view.opaque ? 0 : index,
    lock:branch?.lock || '0', sequence:branch?.sequence || '0',
    value:branch?.value || '99000000', variant:'match',
    expected:view.opaque ? 'observe' : 'accepted'
  };
}

export function variants(view, index, slots) {
  const path = view.paths[index];
  return {
    match:'Use sample inputs',
    ...((view.opaque ? slots : path?.stack.length) ? {missing:view.opaque ? 'Omit all witness items' : 'Omit first witness item'} : {}),
    ...(path?.signers ? {signature:'Use an incorrect signature'} : {}),
    ...(path?.stack.some(x => x.type === 'preimage') ? {secret:'Supply wrong preimage'} : {}),
    destination:'Change destination'
  };
}

// A single perturbation per case keeps boundary failures attributable to one proposed rule.
export function boundaryCases(view, index, slots) {
  const initial = pathCase(view, index);
  const path = view.paths[index];
  const rows = [initial];
  const add = (name, change, expected='rejected') => rows.push({...initial,name,...change,expected});
  for (const [field,label] of [['lock','Lock time'], ['sequence','Sequence']]) {
    const n = BigInt(initial[field]);
    if (n > 0n) {
      add(label+' − 1',{[field]:String(n-1n)});
      add(label+' + 1',{[field]:String(n+1n)},'accepted');
    }
  }
  const value = BigInt(initial.value);
  const amountTest = path?.value ? 'rejected' : 'observe';
  if (value > 1n && value <= maxInput) add('One sompi less',{value:String(value-1n)},amountTest);
  if (value < maxInput) add('One sompi more',{value:String(value+1n)},amountTest);
  const choices = variants(view,index,slots);
  if (choices.missing) add(choices.missing,{variant:'missing'},view.opaque?'observe':'rejected');
  if (choices.secret) add(choices.secret,{variant:'secret'});
  add(choices.destination,{variant:'destination'},path?.dest?'rejected':'observe');
  return rows;
}

export function signerRoles(path) {
  return [...new Set((path?.stack || []).flatMap(slot => slot.who || []))];
}

export function caseIssue(row, view, slots) {
  if (!Number.isInteger(row.index) || (view.opaque ? row.index !== 0 : !view.paths[row.index])) return 'Select an existing path.';
  if (!Object.hasOwn(expectations,row.expected)) return 'Choose an expected outcome.';
  if (!Object.hasOwn(variants(view,row.index,slots),row.variant)) return 'Choose an available test input.';
  if (row.roles !== undefined) {
    const roles = signerRoles(view.paths[row.index]);
    if (!roles.length || !Array.isArray(row.roles) || new Set(row.roles).size !== row.roles.length ||
        !row.roles.every(id => roles.includes(id))) return 'Choose participants from this path only.';
    if (!row.roles.length && row.variant === 'signature') return 'Select at least one test signer to change a signature.';
  }
  for (const [field,label] of [['lock','Lock time'],['sequence','Sequence']]) {
    if (!digits(row[field]) || BigInt(row[field]) > uint64) return label+' must be a whole number from 0 to '+uint64+'.';
  }
  if (!digits(row.value) || BigInt(row.value) < 1n || BigInt(row.value) > maxInput)
    return 'Enter an output from 1 to 100,000,000 sompi for the one KAS sample input.';
  return '';
}

export function caseRequest({project,network,fixture,view,items,rawConsent}, row) {
  const problem = caseIssue(row,view,project.witness.length);
  if (problem) throw new Error(problem);
  if (project.actors.some(actor=>actor.publicKey))
    throw new Error('Use blank participant keys for these isolated tests.');
  if (view.opaque && !rawConsent) throw new Error('Confirm the script and witness contain only sample data.');
  const raw = view.opaque ? project.witness.map((_,i)=>items[i] ?? '') : [];
  const request = makeScenario(project,network,fixture,row.index,row.variant,raw,
    {lock:row.lock,sequence:row.sequence,value:row.value,roles:row.roles});
  if (request.redeem !== view.redeem) throw new Error('The script changed. Refresh the project before running tests.');
  if (request.items.length > 64 || request.items.reduce((sum,h)=>sum+h.length/2+3,0)>12000)
    throw new Error('Use fewer sample witness bytes. The engine allows up to 64 items within 12 KB.');
  return request;
}

async function replay(body, signal, fetchImpl) {
  const response = await fetchImpl(apiUrl('/script/scenario'), {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
    signal, cache:'no-store', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer'
  }).catch(()=>{throw new Error('Could not reach the reference engine. Check your connection and try again.');});
  if (response.status===429) throw new Error('Too many simulations. Wait a moment and try again.');
  if (response.status===400) throw new Error('The engine could not prepare this input. Check script limits and sample data.');
  if (!response.ok) throw new Error('The reference engine is unavailable. Try again later.');
  const data = await response.json().catch(()=>null);
  if (data?.context !== 'p2sh-v0-synthetic' || data.broadcast !== false || !['accepted','rejected'].includes(data.result))
    throw new Error('The reference engine did not return a valid synthetic verdict.');
  return data.result;
}

// One deadline covers the entire group, including response parsing. An uncooperative
// transport cannot keep the caller waiting or publish another result after cancellation.
export async function runCases(context, rows, {signal,onResult,fetchImpl=fetch}={}) {
  if (!rows.length || rows.length>CASE_LIMIT) throw new Error('Choose 1 to '+CASE_LIMIT+' cases.');
  const ctrl = new AbortController();
  const cancel = ()=>ctrl.abort();
  let timedOut = false;
  const timer = setTimeout(()=>{timedOut=true; cancel();},30000);
  const aborted = new Promise((_,reject)=>ctrl.signal.addEventListener('abort',()=>
    reject(new Error(timedOut?'The comparison exceeded 30 seconds. Try fewer cases.':'Comparison cancelled.')),{once:true}));
  // A pre-aborted signal may stop the loop before its first race.
  aborted.catch(()=>{});
  signal?.addEventListener('abort',cancel,{once:true});
  try {
    const results=[];
    for (const row of rows) {
      if (signal?.aborted || ctrl.signal.aborted) throw new Error('Comparison cancelled.');
      const body=caseRequest(context,row);
      const verdict=await Promise.race([replay(body,ctrl.signal,fetchImpl),aborted]);
      if (ctrl.signal.aborted) throw new Error('Comparison cancelled.');
      const result={verdict,match:row.expected==='observe'?null:row.expected===verdict};
      results.push(result);
      onResult?.(result);
    }
    return results;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',cancel);
  }
}
