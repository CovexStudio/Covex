import {observationPolicy,validObserverKey} from './observerCondition.js';
import {isRawRedeemHex,resolveKaspaScript,walkOpcodes} from './opcodeScript.js';
import {LOCKTIME_THRESHOLD} from './daa.js';

const failed=error=>({ok:false,error});
const normalize=key=>String(key??'').trim().toLowerCase().replace(/^0x/,'');
export function rawObservation({source,network,values:v}) {
  if(v.pasteError)return failed('Review the provider list.');
  const creating=!source.trim();
  const owner=normalize(v.owner);
  if(creating && !validObserverKey(owner))return failed('Enter a valid x-only spending key.');
  if(v.required && !/^[1-3]$/.test(v.required))return failed('Select a signature threshold.');
  const policy=observationPolicy({network,event:v.event,outcome:v.outcome,context:v.context,
    keys:(v.providers??'').split('\n'),required:v.required?Number(v.required):undefined});
  if(!policy.ok)return policy;
  const {keys,groups,digest,grouped}=policy;
  const lines=['// SHA-256 of '+policy.message];
  if(v.fallback){
    if(!creating)return failed('Recovery changes spending rights. Use it only on a new script.');
    if(!validObserverKey(normalize(v.recoveryKey)))return failed('Enter a valid x-only recovery key.');
    if(!/^[1-9]\d{0,11}$/.test(v.recoveryDaa)||Number(v.recoveryDaa)>=LOCKTIME_THRESHOLD)
      return failed('Enter a recovery DAA score from 1 to 499999999999.');
    lines.push('OpIf');
  }
  for(const [index,group] of groups.entries()){
    if(grouped)lines.push(index+1===groups.length ? (index+1)+' OpEqualVerify' :
      'OpDup '+(index+1)+' OpEqual OpIf OpDrop');
    // Top of the stack is the last provider in the selected group.
    for(const n of [...group].reverse()) lines.push('<'+digest+'> <'+keys[n]+'> OpCheckSigFromStack OpVerify');
    if(index+1<groups.length)lines.push('OpElse');
  }
  for(let i=1;i<groups.length;i++)lines.push('OpEndIf');
  if(creating)lines.push('<'+owner+'> OpCheckSig');
  if(v.fallback)lines.push('OpElse',v.recoveryDaa+' OpCheckLockTimeVerify','<'+normalize(v.recoveryKey)+'> OpCheckSig','OpEndIf');
  const fragment=lines.join('\n')+'\n';
  const encoded=resolveKaspaScript(fragment);
  if(!encoded.ok)return encoded;
  const before=creating?{hex:''}:resolveKaspaScript(source);
  if(before.error || (!creating && !walkOpcodes(before.hex)))return failed('Complete the existing script first.');
  const next=creating?source+fragment:isRawRedeemHex(source)?source.replace(/^(\s*(?:0x)?)/i, prefix=>prefix+encoded.hex):fragment+source;
  const check=resolveKaspaScript(next);
  if(!check.ok||check.hex!==encoded.hex+before.hex)return failed('Check the combined script encoding and size.');
  return {...policy,source:next,hex:check.hex};
}
