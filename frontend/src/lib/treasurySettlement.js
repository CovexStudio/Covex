import { bytesToHex } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { denyValueRequest } from './vprogPolicy.js';
import { evaluateGrant } from './treasuryExample.js';

// The public treasury is a bounded local exercise. This module cannot call a
// provider, request a signature, create network transaction bytes or pay anyone.
export const RECORD = 'covex.local.grant-042.v1';
export const REVIEW_LIFETIME = 120000;
export const MAX_KIT = 131072;
const MAX_EVENTS = 128;
const SCHEMA = 'covex.local.settlement.v1';

// Corruption detection only. The public example has no secret or issuer.
function checksum(events) {
  return bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(events))));
}

export function buildKit() {
  return {
    schema:SCHEMA,
    plan:{
      program:'covex.vprog.grants.v1', network:'fictional', lane:'treasury/042', history:'origin/1',
      grantId:'042', recipient:'River Workshop', total:1000, amount:250,
      inputs:['community:1000','vote:Mira:042','vote:Leo:042'],
      approvalsRequired:2, costUnit:'fictional sponsor credit', lifetimeMs:REVIEW_LIFETIME,
    },
    events:[], checksum:checksum([]),
  };
}

function requireStep(condition, message) {
  if (!condition) throw new Error(message);
}

export function termsFor(state) {
  if (state.step >= 2) return null;
  const delivery = state.step === 1;
  const extra = state.revision === 2 ? 2 : 0;
  return {
    step:state.step+1, revision:state.revision, grant:'042',
    input:delivery ? state.receipts[0] : 'origin/1', recipient:'River Workshop',
    output:delivery ? 'recipient:250' : 'reserved:250', amount:250,
    fee:(delivery ? 5 : 3)+extra, proofCost:delivery ? 7+extra : 0,
  };
}

// A stored event has exactly one valid shape for this prefix. Recreate it
// without copying caller-supplied costs, rights, receipts or derived balances.
function transition(s, action, at) {
  denyValueRequest(action);
  requireStep(Number.isSafeInteger(at) && at >= s.at && at <= Number.MAX_SAFE_INTEGER-REVIEW_LIFETIME,
    'The local clock moved backwards or the time is invalid. Review the saved file.');
  requireStep(s.count < MAX_EVENTS && (s.count < MAX_EVENTS-1 || action === 'receipt'),
    'This rehearsal reached its history limit. Keep the public kit.');
  if (s.pending && !['receipt','reprice'].includes(action)) {
    throw new Error('The previous submission has no receipt. Check it before changing this reservation.');
  }
  const row = { seq:s.count+1, at, action };
  const terms = termsFor(s);
  switch (action) {
    case 'review':
      requireStep(terms && !s.pending && (!s.review || at >= s.review.expires),
        'This review is still active or the rehearsal is complete.');
      requireStep(s.count <= MAX_EVENTS-3,'There is no space left to preserve another receipt.');
      row.terms = {...terms,intent:'042/'+terms.step+'/'+row.seq,expires:at+REVIEW_LIFETIME};
      s.review = row.terms;
      s.invalidated = false;
      break;
    case 'cancel':
      requireStep(s.review, 'There is no active review to cancel.');
      row.intent = s.review.intent;
      s.review = null;
      break;
    case 'reprice':
      requireStep(terms && s.revision === 1, 'The replacement quote is already shown.');
      s.revision = 2;
      s.review = null;
      break;
    case 'submit':
      requireStep(s.review && at < s.review.expires, 'Review expired or changed. Review the current costs again.');
      row.intent = s.review.intent;
      s.pending = s.review;
      s.review = null;
      break;
    case 'receipt': {
      requireStep(s.pending, 'No unresolved submission matches this receipt.');
      const confirmed = s.pending;
      row.intent = confirmed.intent;
      row.receipt = 'local/'+confirmed.intent+'/'+confirmed.output;
      s.receipts.push(row.receipt);
      s.fees += confirmed.fee;
      s.proofCosts += confirmed.proofCost;
      s.pending = null;
      s.step++;
      break;
    }
    case 'invalidate':
      requireStep(s.step > 0, 'No observed step can be invalidated.');
      row.removed = s.receipts.pop();
      s.step--;
      s.review = null;
      s.invalidated = true;
      // The local cost log includes earlier attempts, even on a replaced history.
      break;
    default: throw new Error('Unknown rehearsal action. Keep the original kit for inspection.');
  }
  s.count++;
  s.at = at;
  return row;
}

export function replayKit(kit) {
  const clean = buildKit();
  requireStep(kit && kit.schema === SCHEMA, 'Unsupported recovery kit version. Keep the original file.');
  requireStep(kit.plan?.inputs, 'Missing treasury inputs. Restore the opening balance and both votes.');
  requireStep(Array.isArray(kit.events) && kit.events.length <= MAX_EVENTS,'Missing or excessive public history.');
  const s = {at:0,count:0,step:0,revision:1,review:null,pending:null,invalidated:false,
    receipts:[],fees:0,proofCosts:0};
  for (const event of kit.events) clean.events.push(transition(s,event?.action,event?.at));
  clean.checksum = checksum(clean.events);
  requireStep(JSON.stringify(kit) === JSON.stringify(clean),
    'The program, inputs, recipient, order, cost or receipt changed. Restore the original public records.');
  const grant = evaluateGrant(['Mira','Leo'],false);
  requireStep(grant.accepted && grant.available === 750 && grant.reserved === 250,
    'The grant rules changed. Keep your original kit and use its matching checker.');
  return {...s,available:s.step ? grant.available : 1000,reserved:s.step === 1 ? grant.reserved : 0,
    recipient:s.step === 2 ? 250 : 0, payee:clean.plan.recipient,
    exit:s.pending ? 'wait' : ['retain','return','received'][s.step], realSettlement:false};
}

export function appendStep(kit, action, at) {
  const state = replayKit(kit);
  const event = transition(state, action, at);
  const events = [...kit.events,event];
  return {...kit,events,checksum:checksum(events)};
}

export function openKit(raw, {expectedHistory,previous}={}) {
  requireStep(typeof raw === 'string' && raw.length <= MAX_KIT, 'Choose a public kit under 128 KB.');
  let kit;
  try { kit = JSON.parse(raw); }
  catch { throw new Error('This public kit is incomplete. Keep the original and restore a valid file.'); }
  replayKit(kit);
  // Only the canonical exported public language is accepted. In particular
  // JSON.parse alone would silently hide duplicate keys in an imported file.
  const compact = raw.replace(/"(?:[^"\\]|\\.)*"|\s+/g, part => part[0] === '"' ? part : '');
  requireStep(compact === JSON.stringify(kit), 'Ambiguous kit fields. Restore the original public file.');
  // A valid older export can pass every internal check. Compare with
  // a separately retained record before using it as the current history.
  if (expectedHistory !== undefined) requireStep(expectedHistory === kit.checksum,
    'History differs from the saved checkpoint. Restore the matching public kit.');
  if (previous != null) {
    replayKit(previous);
    requireStep(kit.events.length >= previous.events.length &&
      checksum(kit.events.slice(0,previous.events.length)) === previous.checksum,
    'The file omits or changes saved history. Restore a kit that includes the latest local steps.');
  }
  return kit;
}

export function readKit(storage, {savedOnly=false}={}) {
  const raw = storage.getItem(RECORD);
  if (raw !== null) return openKit(raw);
  return savedOnly ? null : buildKit();
}

export async function saveStep(previous, action, {storage, locks, now=Date.now}) {
  requireStep(locks?.request, 'This browser cannot coordinate local saves between tabs. Keep the kit for inspection.');
  return locks.request(RECORD, () => {
    const current = readKit(storage);
    requireStep(JSON.stringify(previous) === JSON.stringify(current),
      'The saved rehearsal changed in another tab. Reload and check its latest receipt.');
    const next = appendStep(current,action,now());
    const raw = JSON.stringify(next);
    try {
      storage.setItem(RECORD,raw);
      if (storage.getItem(RECORD) === raw) return next;
    } catch { /* No additional transitions after ambiguous persistence. */ }
    throw new Error('Local storage could not confirm the save. Reload to check the last event before continuing.');
  });
}
