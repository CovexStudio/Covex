// Read-only compatibility with the four older event contracts. No fetch,
// wallet operations, selection of an outcome or submission are performed.
import {schnorr} from '@noble/curves/secp256k1';
import {blake2b} from '@noble/hashes/blake2b';
import {EDITOR_REDEEM_LIMIT,visitInstructions} from '../instructionReader.js';
import {p2shSpkHex} from '../platform/codec.js';
import {bytes,hex,ensure,fieldsOnly,intString,snapshot,utf8,string} from './wire.js';

const decimal = value => intString(value,999999999999n);
const family = ':v2:KAS-USD:';
const familyHex = hex(utf8(family));
const domain = value => value.endsWith(family) && value.length > family.length &&
  !/[^\x21-\x39\x3b-\x7e]/.test(value.slice(0,-family.length));

// Structure only. In particular, a prefix present in a message does not
// establish anything about the identity or domain of an event.
export function parseHistoricalMessage(message) {
  string(message);
  const fields = message.split(':');
  ensure(fields.length === 7 && !/[^\x21-\x7e]/.test(message));
  const prefix = fields.slice(0,3).join(':') + ':';
  ensure(domain(prefix));
  const parts = fields.slice(3).map(decimal);
  const [price,confidence,time,round] = parts;
  return snapshot({prefix,parts,price,confidence,time,round});
}

function keyBytes(value) {
  if (typeof value === 'string' && /^[a-fA-F0-9]{64}$/.test(value)) return value.toLowerCase();
  if (!Array.isArray(value) || value.length !== 32) return null;
  const raw = new Uint8Array(32);
  for (let i=0; i<32; i++) {
    const d = Object.getOwnPropertyDescriptor(value,String(i));
    if (!d?.enumerable || !Number.isInteger(d.value) || d.value < 0 ||
        d.value > 255 || Object.is(d.value,-0)) return null;
    raw[i] = d.value;
  }
  ensure(Reflect.ownKeys(value).length === 33);
  return hex(raw);
}

// Only complete push payloads are candidates. A marker or instruction
// embedded in a payload is data. State is supplied by the independently
// checked host when the script loads its key via state instead of a push
// immediately preceding the message check.
function scriptBinding(binding) {
  fieldsOnly(binding,['scriptHex','constructorValues'],['verifiedStateKey']);
  const script = string(binding.scriptHex,2*EDITOR_REDEEM_LIMIT).toLowerCase();
  const prefixes = new Set(), pushed = new Set(), adjacent = new Set();
  let previous = null, checks = 0, indirect = false;
  const decoded = visitInstructions(script,(op,offset,end,dataOffset) => {
    if (op === 0xd7) {
      checks++;
      if (previous?.length === 64) adjacent.add(previous);
      else indirect = true;
    }
    previous = dataOffset === null ? null : script.slice(dataOffset*2,end*2);
    if (!previous) return;
    if (previous.length === 64) pushed.add(previous);
    if (previous.endsWith(familyHex)) {
      const prefix = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes(previous));
      if (domain(prefix)) prefixes.add(prefix);
    }
  },EDITOR_REDEEM_LIMIT);
  ensure(decoded.ok && prefixes.size === 1 && checks > 0 && adjacent.size <= 1,
    'The historical script must identify one message domain and signing key.');
  const stateKey = binding.verifiedStateKey == null ? null : keyBytes(binding.verifiedStateKey);
  ensure(binding.verifiedStateKey == null || stateKey);
  ensure(!indirect || stateKey,'Every indirect message check needs an independently verified state key.');
  const [immediate] = adjacent;
  const key = immediate ?? stateKey;
  ensure(key && pushed.has(key) && (!stateKey || key === stateKey),
    'The historical signing key does not match the script and state.');
  const values = binding.constructorValues;
  ensure(values && typeof values === 'object');
  const names = Object.keys(values);
  fieldsOnly(values,names);
  ensure(names.filter(name => keyBytes(values[name]) === key).length === 1,
    'The historical signing key must match a single constructor field.');
  return {prefix:[...prefixes][0],key};
}

// The original complete bytes are hashed once. This does not establish
// timeliness, funding or whether a particular output is still unspent.
export function verifyHistoricalRound(round,binding) {
  return historicalRoundReader(binding)(round);
}

// Inspect the archived script once per import. The verifier retains only the
// two checked strings, never the caller's potentially mutable event object.
export function historicalRoundReader(binding) {
  const {prefix,key} = scriptBinding(binding);
  return round => verifyAgainstScript(round,prefix,key);
}

function verifyAgainstScript(round,prefix,key) {
  fieldsOnly(round,['message','signature']);
  const parsed = parseHistoricalMessage(round.message);
  ensure(parsed.prefix === prefix,'This message belongs to a different historical event domain.');
  const signature = bytes(string(round.signature,128).toLowerCase(),64);
  const digest = blake2b(utf8(round.message),{dkLen:32});
  ensure(schnorr.verify(signature,digest,bytes(key,32)),'The historical signature does not match.');
  return snapshot({...parsed,prefix,key,digest:hex(digest),scope:'signature'});
}

function checkOutput(funded,redeemHex) {
  fieldsOnly(funded,['network','verified','covenantId','txid','index','amountSompi'],['scriptHex']);
  ensure(funded.network === 'mainnet' && typeof funded.verified === 'boolean');
  for (const id of [funded.covenantId,funded.txid]) {
    ensure(bytes(string(id,64).toLowerCase(),32).some(Boolean));
  }
  intString(funded.index,0xffffffffn);
  intString(funded.amountSompi,undefined,1n);
  if (funded.verified || funded.scriptHex != null) {
    ensure(string(funded.scriptHex,70).toLowerCase() === p2shSpkHex(bytes(redeemHex.toLowerCase())),
      'The funded output lock does not match this historical event.');
  }
}

// The host must independently bind verified state, event parameters and an
// accepted coin to this same outpoint. A signature-only preflight never
// promotes itself to funded, even if a matching script is supplied.
export function verifyHistoricalUse(round,binding,use) {
  fieldsOnly(use,['mode','phase','thresholds','windowStart','windowSeconds','funded'],
    ['stateWindowStart','stateWindowSeconds','minimumDaa','currentDaa','priorTime']);
  const checked = verifyHistoricalRound(round,binding);
  checkOutput(use.funded,binding.scriptHex);
  const {mode,thresholds} = use;
  ensure(['price_event','pool_event','guess_cent','guess_pips'].includes(mode));
  const phase = intString(use.phase,2n);
  const count = mode === 'price_event' ? 1 : mode === 'pool_event' ? 3 : 0;
  ensure(Array.isArray(thresholds) && thresholds.length === count);
  const cuts = snapshot(thresholds).map(decimal);
  for (let i=1; i<cuts.length; i++) ensure(BigInt(cuts[i]) > BigInt(cuts[i-1]));
  if (!count) {
    ensure(phase === '1' || (mode === 'guess_pips' && phase === '2'));
    ensure(BigInt(intString(use.currentDaa)) >= BigInt(intString(use.minimumDaa)),
      'The historical event has not reached its required score.');
  }
  const start = decimal(use.windowStart), duration = decimal(use.windowSeconds);
  if (use.stateWindowStart != null) ensure(decimal(use.stateWindowStart) === start);
  if (use.stateWindowSeconds != null) ensure(decimal(use.stateWindowSeconds) === duration);
  const end = BigInt(start) + BigInt(duration);
  const time = BigInt(checked.time);
  ensure(time >= BigInt(start) && time <= end,'This observation falls outside the event window.');
  const earlier = phase === '2';
  if (earlier) ensure(time < BigInt(decimal(use.priorTime)),
    'A replacement observation must be earlier than the current one.');
  return snapshot({...checked,start,end:String(end),earlier,scope:use.funded.verified ? 'funded' : 'signature'});
}
