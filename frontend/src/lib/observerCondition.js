// Pure, opt-in source edit. These signatures attest one fixed message. They
// do not authorize a transaction, designate a payee, expire, or prevent reuse.
import { schnorr } from '@noble/curves/secp256k1';
import { authorScopes, authorCondition } from './opcodeAuthoring.js';
import { LOCKTIME_THRESHOLD } from './daa.js';
import { normalizeNetworkId } from './kaspaNetworkIds.js';
import { attestDigestHex } from './platform/attest.js';

const token = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/;
const failed = error => ({ok:false, error});
export const OBSERVER_LIMIT = 3;

export function validObserverKey(key) {
  if (!/^[0-9a-f]{64}$/.test(key)) return false;
  try {
    schnorr.utils.lift_x(BigInt('0x' + key));
    return true;
  } catch {
    return false;
  }
}

export function observationPolicy(options){
  const {event,outcome}=options;
  const network = normalizeNetworkId(options.network);
  if (typeof network !== 'string' || !/^(?:mainnet|testnet(?:-[0-9]{1,4})?|devnet|simnet)$/.test(network)) {
    return failed('Select the Kaspa network for the signed message.');
  }
  if (![event, outcome].every(s => typeof s === 'string' && token.test(s))) {
    return failed('Enter an event ID and outcome of 1 to 96 characters each. Start with a letter or digit and use only ASCII letters, digits, period, underscore, colon or hyphen.');
  }
  if (!Array.isArray(options.keys) || !options.keys.length || options.keys.length > OBSERVER_LIMIT) {
    return failed('Supply 1 to ' + OBSERVER_LIMIT + ' provider public keys.');
  }
  const keys = Array.from(options.keys, key => typeof key === 'string' ? key.trim().toLowerCase() : '');
  if (!keys.every(validObserverKey)) return failed('Use valid 32-byte x-only public keys, each written as 64 hex digits.');
  if (new Set(keys).size !== keys.length) return failed('Use distinct provider public keys.');
  const required = options.required === undefined ? keys.length : options.required;
  if (!Number.isInteger(required) || required<1 || required>keys.length) return failed('Choose a signer count within the provider list.');
  const grouped = required !== keys.length;
  const groups = grouped ? (required===1 ? keys.map((_,i)=>[i]) : [[0,1],[0,2],[1,2]]) : [keys.map((_,i)=>i)];
  const {context=''}=options;
  if (typeof context!=='string' || (context!=='' && !token.test(context))) {
    return failed('Use an unambiguous contract reference of 1 to 96 letters, digits or . _ : - starting with a letter or digit.');
  }
  const message = context
    ? ['covex-observation/v2',network,context,event,outcome].join('|')
    : 'covex-observation/v1|' + network + '|' + event + '|' + outcome;
  const digest = attestDigestHex(message, 'sha256');
  return {ok:true,keys,required,grouped,groups,message,digest};
}

/**
 * The signed bytes are the exact returned ASCII message (UTF-8, no newline).
 * One 64-byte Schnorr datasig per key in the supplied order, all required by default.
 * Anyone with the signatures can present them on any matching entry. Verify
 * transaction authorization, outputs and fallback paths separately.
 */
export function observerCondition(options,argent=false) {
  if (!options || typeof options !== 'object' ||
      Object.keys(options).some(k => !['source','entry','event','outcome','network','keys','required','context'].includes(k))) {
    return failed('Specify the exact event, outcome, providers and supported signer count.');
  }
  const {source, entry} = options;
  const policy=observationPolicy(options);
  if (!policy.ok) return policy;
  const {keys,required,grouped,groups,message,digest}=policy;
  if (typeof source !== 'string' || !source.trim()) return failed('Start with a SilverScript entry that protects the spend.');
  if (source.length > 100000) return failed('Shorten this file to 100 KB before adding an observation.');
  const scope = authorScopes(source,argent);
  if (!scope?.entries.length) return failed(argent?'Choose one Argent actor with an entry that emits none.':'Choose one complete SilverScript contract with a spending entry.');
  const target = entry == null || entry === ''
    ? (scope.entries.length === 1 && scope.entries[0])
    : scope.entries.find(e => e.name === entry);
  if (!target) return failed('Select the spending entry to change.');
  const {open, close, stop, param} = target;
  if (!scope.clean.slice(open+1, close).trim()) return failed('Protect the spend before adding an observation.');
  const groupName = 'observationGroup_' + target.name;
  const names = keys.slice(0,required).map((_, i) => 'observationSignature_' + target.name + '_' + (i + 1));
  const used = new Set(scope.clean.match(/[a-zA-Z_]\w*/g));
  if (names.some(name => used.has(name)) || (grouped && used.has(groupName))) {
    return failed('This entry already uses an observation signature name. Review the existing checks.');
  }

  const nl = source.includes('\r\n') ? '\r\n' : '\n';
  const base = source.slice(source.lastIndexOf('\n', open)+1, open).match(/^[ \t]*/)[0];
  const indent = source.slice(open+1, close).match(/\n([ \t]+)\S/)?.[1] || base + (base.includes('\t') ? '\t' : '    ');
  const guards = groups.flatMap((indices,position)=>{
    const condition = indices.map((k,i) => `require(checkMsgSig(${names[i]}, byte[32](0x${digest}), pubkey(byte[32](0x${keys[k]}))));`);
    if(!grouped)return condition;
    const last=position===groups.length-1;
    const start=(position?'} else ':'')+(last?'':`if (${groupName} == ${position+1}) `)+'{';
    return [start, '    // Providers '+indices.map(i=>i+1).join(' and '),
      ...(last?[`    require(${groupName} == ${position+1});`]:[]),
      ...condition.map(line=>'    '+line),...(last?['}']:[])];
  });
  const lines = [
    '// SHA-256 of these exact UTF-8 bytes, without a newline',
    '// ' + message,
    '// Reusable signatures. Check spending rights and destinations separately.',
    ...guards,
  ];
  const params = scope.clean.slice(param+1, stop).trimEnd();
  const added = (params && !params.endsWith(',') ? ', ' : '') + [...names.map(n => 'datasig ' + n),...(grouped?['int '+groupName]:[])].join(', ');
  // Prepend at the top level, before any nested branch or return in this entry.
  const body = nl + lines.map(line => indent + line).join(nl) + (/^[ \t]*\r?\n/.test(source.slice(open+1)) ? '' : nl + indent);
  const next = source.slice(0, stop) + added + source.slice(stop, open+1) + body + source.slice(open+1);
  if (new TextEncoder().encode(next).length > 100000) return failed('The result exceeds 100 KB. Shorten this file first.');
  return {ok:true, source:next, entry:target.name, message, digest, keys, groups};
}

// A second authorization path is permitted only on a newly generated contract.
// Existing programs retain every entry and their original signature policy.
export function authorObservation({source,network,entry,values,argent=false}) {
  if(typeof source!=='string'||!values||values.pasteError)return failed('Review the provider list before inserting.');
  const creating=!source.trim();
  if (!creating && values.fallback) return failed('Review recovery separately in the existing contract.');
  let base=source;
  if (creating) {
    const seed=authorCondition({source,argent,id:'owner',input:{keySource:'inline',key_owner:values.owner}});
    if(!seed.ok)return seed;
    base=seed.source;
  }
  const keys=(values.providers??'').split(/\r?\n/);
  if(values.required && !/^[1-3]$/.test(values.required))return failed('Select a signature threshold.');
  const result=observerCondition({source:base,network,entry,event:values.event,outcome:values.outcome,
    context:values.context,keys,required:values.required?Number(values.required):undefined},argent);
  if(!result.ok||!values.fallback)return result;
  const recovery=(values.recoveryKey??'').trim().toLowerCase();
  if(!validObserverKey(recovery))return failed('Enter a valid x-only recovery public key.');
  const score=values.recoveryDaa;
  if(!/^[1-9]\d{0,11}$/.test(score)||Number(score)>=LOCKTIME_THRESHOLD)return failed('Enter a recovery DAA score from 1 to 499999999999.');
  const scope=authorScopes(result.source,argent);
  const close=scope?.clean.lastIndexOf('}');
  if(!scope||scope.entries.length!==1||close<=scope.entries[0].close)return failed('Could not place the recovery entry.');
  const branch=[
    '    entry recover(sig recoveryApproval)'+(argent?' emits none':'')+' {',
    '        require(checkSig(recoveryApproval, pubkey(byte[32](0x'+recovery+'))));',
    '        require(tx.daa >= '+score+');',
    '    }','',
  ].join('\n');
  const next=result.source.slice(0,close)+branch+result.source.slice(close);
  if(new TextEncoder().encode(next).length>100000)return failed('The result exceeds 100 KB.');
  return {...result,source:next};
}
