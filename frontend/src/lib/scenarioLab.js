import { singleCaseCost } from './scenarioEvidence.js';
import { readInspection, diagnostic } from './nativeInspection.js';
import { parseItems, validateSampleItems, traceHash, sampleTransaction, describeTransaction, unavailableMessage } from './transactionScenario.js';
import { apiUrl } from './apiBase.js';
import { makeScenario, outputRange } from './logicProject.js';

export const CASE_LIMIT = 12;
const maxInput = 100000000n;
const uint64 = 18446744073709551615n;
const digits = s => typeof s === 'string' && /^(0|[1-9]\d{0,19})$/.test(s);
export const expectations = { observe:'Observe only', accepted:'Accept', rejected:'Reject' };

export function pathCase(view, index) {
  const branch = view.paths[index];
  if (!view.opaque && !branch) throw new Error('Choose an existing path.');
  const range=outputRange(branch);
  return {
    name:view.opaque ? 'Raw script' : branch.label || 'Path '+(index+1),
    index:view.opaque ? 0 : index,
    lock:branch?.lock || '0', sequence:branch?.sequence || '0',
    value:range.sample, variant:'match',
    expected:view.opaque ? 'observe' : range.possible ? 'accepted' : 'rejected'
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
      add(label+' + 1',{[field]:String(n+1n)},initial.expected);
    }
  }
  const value = BigInt(initial.value);
  const range = outputRange(path);
  if(!path?.value && range.possible && (path?.feeCap || path?.maxOutput || BigInt(path?.minOutput||0))){
    const seen=new Set([value]);
    for(const [n,label] of [[range.low-1n,'Below minimum'],[range.low,'At minimum'],[range.high,'At maximum'],[range.high+1n,'Above maximum']]){
      if(n<1n||n>maxInput||seen.has(n))continue;
      seen.add(n);
      add(label,{value:String(n)},n>=range.low&&n<=range.high?'accepted':'rejected');
    }
  }else{
    const amountTest = path?.value ? 'rejected' : 'observe';
    if (value > 1n && value <= maxInput) add('One sompi less',{value:String(value-1n)},amountTest);
    if (value < maxInput) add('One sompi more',{value:String(value+1n)},amountTest);
  }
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
  if (row.witness!==undefined || row.sigops!==undefined) {
    if (!view.opaque) return 'Custom witness items are available only in raw scripts.';
    if (row.witness!==undefined) {
      try { slots=parseItems(row.witness).length; } catch(e) { return e.message; }
      if (slots>32) return 'Use up to 32 sample items per case. Transaction accepts up to 64.';
    }
    if (row.sigops!==undefined && (!digits(row.sigops)||Number(row.sigops)>64))
      return 'Use a signature operation count from 0 to 64.';
  }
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
    return 'Enter an output from 1 to 100,000,000 sompi for the one KAS sample input. Use Transaction for a different input amount.';
  return '';
}

function rawItems(project,items,row) {
  if(row.witness!==undefined)return parseItems(row.witness);
  return validateSampleItems(project.witness.map((_,i)=>items[i]??''));
}

// Copy the fields, never a signature or verdict from another run. In
// particular, the destination mutation changes an output, not the witness.
export function transactionFromCase(ctx,row) {
  const {project,view,fixture,items}=ctx;
  const problem=caseIssue(row,view,project.witness.length);
  if(problem)throw new Error(problem);
  const draft=sampleTransaction(view,row.index);
  draft.lock=row.lock;
  const input=draft.inputs[0],output=draft.outputs[0];
  input.sequence=row.sequence;
  output.value=row.value;
  if(row.variant==='destination'){
    const original=view.paths[row.index]?.dest;
    output.target=original==='20'+fixture.pub.d+'ac'?'a':'d';
  }
  if(view.opaque){
    const source=rawItems(project,items,row);
    const stack=row.variant==='missing'?[]:source;
    input.witness=stack.map(item=>item===''?'-':item).join(' ');
    input.sigops=row.sigops??'1';
    const parsed=parseItems(input.witness);
    if(parsed.length!==stack.length||parsed.some((item,n)=>item!==stack[n]))
      throw new Error('Use exactly one even-length hex value in each sample witness slot.');
  }else{
    input.variant=row.variant==='destination'?'match':row.variant;
    if(row.roles!==undefined)input.roles=[...row.roles];
  }
  // Validate exact amounts, script bytes and temporary identities locally.
  // This step does not calculate signatures or contact the replay service.
  describeTransaction(ctx,draft);
  return draft;
}

export function caseRequest({project,network,fixture,view,items,rawConsent}, row) {
  const problem = caseIssue(row,view,project.witness.length);
  if (problem) throw new Error(problem);
  if (project.actors.some(actor=>actor.publicKey))
    throw new Error('Use blank participant keys for these isolated tests.');
  if (view.opaque && !rawConsent) throw new Error('Confirm the script and witness contain only sample data.');
  const custom = view.opaque && row.witness!==undefined;
  const raw = view.opaque ? rawItems(project,items,row) : [];
  // Witness type labels never enter the raw script. Keep the public project
  // intact while changing the number of sample pushes for this run only.
  const source = custom ? {...project,witness:raw.map(()=>'bytes')} : project;
  const request = makeScenario(source,network,fixture,row.index,row.variant,raw,
    {lock:row.lock,sequence:row.sequence,value:row.value,roles:row.roles});
  if (view.opaque && row.sigops!==undefined) request.sigops=Number(row.sigops);
  if (request.redeem !== view.redeem) throw new Error('The script changed. Refresh the project before running tests.');
  validateSampleItems(request.items);
  return request;
}

async function replay(body, signal, fetchImpl) {
  const response = await fetchImpl(apiUrl('/script/scenario'), {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
    signal, cache:'no-store', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer'
  }).catch(()=>{throw new Error('Could not reach the reference engine. Check your connection and try again.');});
  if (response.status===429) throw new Error('Too many simulations. Wait a moment and try again.');
  if (response.status===400) throw new Error('The engine could not prepare this input. Check script limits and sample data.');
  if (!response.ok) throw new Error(await unavailableMessage(response));
  const data = await response.json().catch(()=>null);
  if (data?.context !== 'p2sh-v0-synthetic' || data.broadcast !== false || !['accepted','rejected'].includes(data.result))
    throw new Error('The reference engine did not return a valid synthetic verdict.');
  const receipt={verdict:data.result,diagnostic:data.result==='rejected'?diagnostic(data.vm_error):null,
    itemCount:body.items.length,sigops:body.sigops};
  if (data.trace!==undefined||body.inspect!==undefined) {
    const trace=traceHash({lock:body.lock,inputs:[{amount:'100000000',sequence:body.sequence,daa:'1',
      redeem:body.redeem,items:body.items,sigops:body.sigops}],outputs:[{value:body.value,output:body.output}]});
    if (trace!==data.trace) throw new Error('The verdict did not match this sample transaction. Run the case again.');
    receipt.trace=trace;
    if (body.inspect!==undefined) receipt.inspection=readInspection(data.inspection,
      {index:0,digest:trace,redeem:body.redeem,verdict:data.result,items:body.items.length,sigops:body.sigops});
  }
  return receipt;
}

// One deadline covers the entire group, including response parsing. An uncooperative
// transport cannot keep the caller waiting or publish another result after cancellation.
export async function runCases(context, rows, {signal,onResult,fetchImpl=fetch,inspect}={}) {
  if (!rows.length || rows.length>CASE_LIMIT) throw new Error('Choose 1 to '+CASE_LIMIT+' cases.');
  if (inspect!==undefined && (!Number.isInteger(inspect)||inspect<0||inspect>=rows.length))
    throw new Error('Select a case to inspect.');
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
      if(inspect===results.length) body.inspect=0;
      const receipt=await Promise.race([replay(body,ctrl.signal,fetchImpl),aborted]);
      if (ctrl.signal.aborted) throw new Error('Comparison cancelled.');
      const result={...receipt,cost:singleCaseCost(body),match:row.expected==='observe'?null:row.expected===receipt.verdict};
      results.push(result);
      onResult?.(result);
    }
    return results;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',cancel);
  }
}
