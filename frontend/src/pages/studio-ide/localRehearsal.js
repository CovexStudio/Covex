import { uint64 } from '../../lib/exactUint.js';
import { checkedFlow } from '../../lib/platform/studioDraftScenes.js';
import { sha256Hex } from '../../lib/platform/codec.js';
export function programFingerprint({language,source,inputs=[]}) {
  return sha256Hex(new TextEncoder().encode(JSON.stringify(['mainnet',language,source,inputs])));
}

export const defaults = checkedFlow([
  ['draft','Enter','pending','cancelled'],
  ['pending','Confirm','active','error'],
  ['active','Settle','settling','expired'],
  ['settling','Resolve','claimable','expired'],
  ['claimable','Claim','claimed','error'],
  ['expired','Review refund','refund','error'],
  ['refund','Refund','refunded','error'],
].map(([from,label,to,fallback])=>({from,label,to,fallback})));

export function rehearsal({program,flow=defaults}, scene, {amount,clock,actor,outcome}) {
  const action=checkedFlow(flow).find(row=>row.from===scene);
  const fallback=action?.fallback || 'error';
  if (!action?.label.trim()) return {issue:'Add an action for this screen or go to its fallback.',fallback};
  if (!['Creator','Participant','Visitor'].includes(actor) || !['Success','Refusal','Timeout','Missing data'].includes(outcome)) {
    return {issue:'Select a mock participant and response.',fallback};
  }
  if (uint64(clock)===null || !uint64(amount)) return {issue:'Use a whole DAA score and a positive whole number of sompi.',fallback};
  if (outcome==='Missing data') return {issue:'Mock feed is missing. Use the fallback screen or restore the mock feed.',fallback};
  const fingerprint=sha256Hex(new TextEncoder().encode(JSON.stringify([programFingerprint(program),scene,action,amount,clock,actor,outcome])));
  const next=outcome==='Success'?action.to:fallback;
  return {next,actor,outcome,amount,clock,from:scene,label:action.label,fingerprint,simulated:true};
}
