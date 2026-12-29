// This bounded interpreter has one operation, reserve. It takes plain data.
// Nothing from a project is executable code or a credential.
import { sha256Hex } from './platform/codec.js';
import { readSpendJson } from './spendJson.js';
import { evaluateGrant, reviewers } from './treasuryExample.js';

export const treasury = Object.freeze({
  schema:'covex.vprog.grants.v1', reviewers, required:2, total:1000, amount:250, grantId:'042', processed:false,
});
export const blank = Object.freeze({
  ...treasury, reviewers:Object.freeze([]), required:1, total:0, amount:0, grantId:'',
});
export const guestAdapter = Object.freeze({
  kind:'local-model', builder:'covex.grants.builder.v1', runtime:'covex.grants.interpreter.v1',
  upstream:'b8d6de02c754180a66c350e6d882acbfdf4279a3',
  native:false, enabledForValue:false,
  reason:'No pinned upstream guest executable and matching offline runner for this grant model.',
});
export const MAX_EVENTS = 64;
const ACTION = 'reserve.v1';
const NETWORK = 'isolated';
const LANE = 'local-grants';
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(value);
const integer = (n, low, high) => Number.isSafeInteger(n) && n >= low && n <= high;
const exact = (obj, keys) => !!obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).sort().join('|') === [...keys].sort().join('|') && keys.every(key => Object.hasOwn(obj,key));
export const requireModel = (ok,reason) => { if (!ok) throw new Error(reason); };
const stable = value => JSON.stringify(value, (_key, v) =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]])) : v);
export const fingerprint = value => sha256Hex(new TextEncoder().encode(stable(value)));

export function readGraph(source) {
  const model = readSpendJson(source, 16384);
  requireModel(exact(model,Object.keys(treasury)) && model.schema === treasury.schema,
    'Unknown fields or schema. Keep the original in Source Editor.');
  requireModel(Array.isArray(model.reviewers) && model.reviewers.length <= 8 &&
    model.reviewers.every(s => typeof s === 'string' && s.length <= 32) &&
    typeof model.processed === 'boolean' && typeof model.grantId === 'string' &&
    ['required','total','amount'].every(key => Number.isSafeInteger(model[key])),
  'Check the field types in Source Editor. A project can have up to eight reviewers.');
  return model;
}

export function buildModel(source) {
  const model = readGraph(source);
  const names = model.reviewers.map(s => s.toLowerCase());
  requireModel(names.length > 0 && model.reviewers.every(name => /^[a-z][a-z0-9 _-]{0,31}$/i.test(name) && name.trim() === name) &&
    new Set(names).size === names.length, 'Give each reviewer a distinct name beginning with a letter.');
  requireModel(integer(model.required,1,names.length), 'Required approvals must be between one and the reviewer count.');
  requireModel(integer(model.total,1,1_000_000_000), 'Set the budget between 1 and 1,000,000,000 fictional credits.');
  requireModel(integer(model.amount,1,model.total), 'Enter a positive request within the budget.');
  requireModel(validId(model.grantId), 'Use up to 32 letters, digits, hyphens or underscores for the grant ID.');
  const input = {
    ...guestAdapter, network:NETWORK, lane:LANE, action:ACTION, schema:model.schema,
    sourceHash:fingerprint(source), modelHash:fingerprint(model),
  };
  Object.freeze(model.reviewers);
  return Object.freeze({source,model:Object.freeze(model),manifest:Object.freeze({...input,program:fingerprint(input)})});
}

function verifyBuild(artifact) {
  const built = buildModel(artifact.source);
  requireModel(stable(artifact) === stable(built), 'The guest build changed. Rebuild and replay the program.');
  return built;
}

function origin(model, manifest) {
  const reserved = model.processed ? model.amount : 0;
  const state = {available:model.total-reserved,reserved,processed:model.processed?[model.grantId]:[]};
  const reference = fingerprint({program:manifest.program,state,origin:true});
  return {schema:'covex.vprog.trace.v1',program:manifest.program,network:NETWORK,lane:LANE,
    origin:reference,head:reference,position:0,state,trace:[],native:false,settled:false,proved:false,
    rights:{reviewers:model.reviewers,required:model.required,canPay:false},stale:false,issue:''};
}

function intent(record) {
  const {network,lane,program,parent,position,action,grantId,amount} = record;
  return {network,lane,program,parent,position,action,grantId,amount};
}

export function recordIntent(artifact, prior, {grantId, votes, expires}) {
  const {model,manifest} = verifyBuild(artifact);
  requireModel(prior.program === manifest.program && !prior.stale, 'The previous run is stale. Start from the current program.');
  requireModel(integer(prior.position,0,MAX_EVENTS-1), 'This scenario has 64 records. Export the trace before starting another.');
  requireModel(validId(grantId), 'Use up to 32 letters, digits, hyphens or underscores for the grant ID.');
  requireModel(Array.isArray(votes) && votes.length <= 8 && votes.every(v => typeof v === 'string' && v.length <= 32),
    'Choose up to eight reviewers.');
  const request = {network:NETWORK,lane:LANE,program:manifest.program,parent:prior.head,position:prior.position+1,
    action:ACTION,grantId,amount:model.amount};
  const until = expires ?? request.position;
  requireModel(integer(until,0,MAX_EVENTS), 'Use an expiry within this scenario.');
  const approvals = votes.map(reviewer => ({
    reviewer,expires:until,scope:fingerprint({request,reviewer,expires:until}),
  }));
  return {...request,approvals};
}

function decide(model, state, record) {
  const votes = record.approvals.map(a => a.reviewer);
  const request = intent(record);
  const seen = state.processed.includes(record.grantId);
  if (record.amount !== model.amount) return 'changed';
  for (const {reviewer,expires,scope} of record.approvals) {
    if (!model.reviewers.includes(reviewer)) return 'unauthorized';
    if (scope !== fingerprint({request,reviewer,expires})) return 'changed';
    if (expires < record.position) return 'expired';
  }
  if (new Set(votes).size !== votes.length) return 'duplicate';
  if (seen) return 'replay';
  // The public example and the model use the same threshold decision for
  // its reviewer policy. The ledger, permissions and costs are checked here.
  const approved = model.required === treasury.required && stable(model.reviewers) === stable(reviewers)
    ? evaluateGrant(votes,seen).accepted : votes.length >= model.required;
  if (!approved) return 'pending';
  return state.available < record.amount ? 'insufficient' : 'accepted';
}

function advance(model, prior, record) {
  requireModel(exact(record,['network','lane','program','parent','position','action','grantId','amount','approvals']) &&
    record.network === NETWORK && record.lane === LANE && record.program === prior.program, 'Different program, network or lane.');
  requireModel(record.position === prior.position+1, 'Missing or duplicate activity. Restore the ordered interval.');
  requireModel(record.parent === prior.head, 'History changed. Restore the correct parent.');
  requireModel(record.action === ACTION && validId(record.grantId) && integer(record.amount,1,1_000_000_000) &&
    Array.isArray(record.approvals) && record.approvals.length <= 8 &&
    record.approvals.every(a => exact(a,['reviewer','expires','scope']) && typeof a.reviewer === 'string' &&
      a.reviewer.length <= 32 && integer(a.expires,0,MAX_EVENTS) && typeof a.scope === 'string' && /^[a-f0-9]{64}$/.test(a.scope)),
  'Unknown action or malformed approval.');
  const before = prior.state;
  const verdict = decide(model,before,record);
  const accepted = verdict === 'accepted';
  const after = accepted ? {available:before.available-record.amount, reserved:before.reserved+record.amount,
    processed:[...before.processed, record.grantId]} : before;
  requireModel(after.available >= 0 && after.available + after.reserved === model.total &&
    after.reserved === after.processed.length * model.amount, 'The budget no longer reconciles.');
  const reference = fingerprint({record,after,verdict});
  const step = {position:record.position,reference,record,before,after,accepted,verdict,
    reads:['available','reserved','processed','reviewers','required','amount'],
    writes:accepted ? ['available','reserved','processed'] : [], undo:{parent:prior.head,state:before}};
  return {...prior,head:reference,position:step.position,state:after,trace:[...prior.trace, step]};
}

export function checkpoint(trace) {
  requireModel(!trace.stale, 'A stale run cannot become a trusted checkpoint.');
  const {network,lane,program,position,head,state} = trace;
  return {schema:'covex.vprog.checkpoint.v1',network,lane,program,position,head,state};
}

export function replay(artifact, records, resume) {
  const {model,manifest} = verifyBuild(artifact);
  requireModel(Array.isArray(records) && records.length <= MAX_EVENTS, 'Use up to 64 ordered records.');
  let current = origin(model, manifest);
  if (resume != null) {
    requireModel(integer(resume.position,0,records.length), 'The checkpoint needs its complete history.');
    // Reconstruct from the trusted origin. Never trust a checksum supplied
    // by a file as an authority for balances, rights, or ordering.
    for (let i=0; i<resume.position; i++) current = advance(model,current,records[i]);
    requireModel(stable(resume) === stable(checkpoint(current)), 'The checkpoint disagrees with the program history.');
    current = {...current,state:structuredClone(resume.state),head:resume.head};
  }
  for (let i=current.position; i<records.length; i++) {
    try { current = advance(model,current,records[i]); }
    catch (error) { return {...current,stale:true,issue:error.message}; }
  }
  return current;
}

export function verifyTrace(artifact, records, trace) {
  const actual = replay(artifact, records);
  requireModel(!actual.stale && stable(actual) === stable(trace), 'The trace is stale. Reconstruct the correct history.');
  return actual;
}

// A revised segment replaces the old suffix. An identical record observed
// twice has one effect. A conflicting duplicate or a missing interval stops
// processing at the last trusted state and never imports the untrusted tail.
export function reconcile(artifact, previous, records) {
  verifyTrace(artifact,previous.trace.map(step => step.record),previous);
  requireModel(Array.isArray(records) && records.length <= MAX_EVENTS*2, 'The history update is too large.');
  const unique = [];
  for (const row of records) {
    if (!row || stable(unique[row.position-1]) !== stable(row)) unique.push(row);
  }
  const current = replay(artifact,unique);
  let split = 0;
  while (split < Math.min(previous.position,current.position) &&
    current.trace[split].reference === previous.trace[split].reference) split++;
  const removed = previous.trace.slice(split).reverse();
  const undo = removed.map(step => step.undo);
  const suffix = current.trace.slice(split);
  const ancestor = undo.at(-1)?.parent ?? previous.head;
  requireModel((suffix[0]?.record.parent ?? current.head) === ancestor,'The history has no common anchor.');
  return {current,undo,suffix,invalidated:removed.map(step => step.reference),
    invalidateDependencies:current.stale || previous.head !== current.head};
}
