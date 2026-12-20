import { bytesToHex, hexToBytes, p2shSpkHex, p2pkSpkHex } from './platform/codec.js';
import { scriptNum } from './platform/covenantKit.js';
import { addressFromScriptHex } from '../wallet/core/txReview.js';
import { decodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';
import { requestJson } from './submitCovenantSpend.js';
import { fetchTransaction } from './kaspaPublicApi.js';
import { outputFromTransaction } from './readFundingOutpoint.js';

const hash = /^[a-f0-9]{64}$/;
const lock = /^aa20[a-f0-9]{64}87$/;
const decimal = /^(0|[1-9]\d{0,19})$/;
const check = (ok, message) => { if (!ok) throw new Error(message); };
const indexOf = n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;

export function destinationLock(address) {
  let d;
  try { d = decodeKaspaAddress(address); } catch { /* checked below */ }
  check(d && address.startsWith('kaspa:'), 'Enter a complete mainnet destination address.');
  const key = bytesToHex(d.payload);
  const script = d.version === ADDRESS_VERSION.SCRIPT_HASH ? 'aa20'+key+'87'
    : d.version === ADDRESS_VERSION.PUBKEY_ECDSA ? '21'+key+'ab' : p2pkSpkHex(key);
  check(addressFromScriptHex(script) === address, 'Check the destination address and network.');
  return script;
}

export function inspectRedeem(redeem) {
  const hex = redeem.trim().toLowerCase();
  check(hex.length <= 20000 && /^(?:[0-9a-f]{2})+$/.test(hex), 'Supply exact redeem hex in byte pairs, up to 10,000 bytes for this importer.');
  const script = p2shSpkHex(hexToBytes(hex));
  return { redeem:hex, script, address:addressFromScriptHex(script) };
}

// No witness, source or private data leaves the workspace. Lookup hints are
// never used as prevouts until the node supplies the exact matching UTXO.
export async function lookupSpend({ reference='', redeem='', record, signal, fetchImpl }) {
  let ref = reference.trim().toLowerCase();
  let origin, expected = record?.covenant_id, address, script;
  check(!record?.network || record.network==='mainnet', 'This lookup requires mainnet.');
  const get = async path => {
    const {ok,body} = await requestJson(path,{cache:'no-store',redirect:'error'}, {signal,fetchImpl,timeoutMs:12000});
    check(ok && body, 'Lookup unavailable. Retry with the script address or the exact redeem and outpoint.');
    return body;
  };
  if (hash.test(ref)) {
    const data = await get('/covenants/'+ref);
    const row = data.covenant || data;
    check(hash.test(row.tx_id) && indexOf(row.outpoint_index), 'No indexed output. Supply its transaction ID and index, plus the redeem or script address.');
    check([row.tx_id,row.covenant_id,row.id].includes(ref), 'Index returned a different covenant.');
    if (row.covenant_id === ref) expected = ref;
    if (!redeem && row.redeem_script_hex) redeem = row.redeem_script_hex;
    address = row.p2sh_address || row.address;
    ref = row.tx_id+':'+row.outpoint_index;
  }
  if (ref.startsWith('kaspa:')) address = ref;
  else if (ref) {
    const parts = /^([a-f0-9]{64}):(0|[1-9]\d{0,9})$/.exec(ref);
    check(parts && indexOf(+parts[2]), 'Use a covenant ID, transaction ID followed by :index, or a mainnet script address.');
    origin = {txid:parts[1],index:+parts[2]};
  }
  let exact = null;
  if (redeem.trim()) {
    exact = inspectRedeem(redeem);
    check(!address || exact.address === address, 'The redeem does not match the script address.');
    address = exact.address;
  }
  if (origin && !address) {
    const tx = await fetchTransaction(origin.txid,'mainnet',signal,{fetchImpl});
    const output = outputFromTransaction(tx,origin.index,origin.txid);
    check(output && output.txid===origin.txid && lock.test(output.scriptHex), 'No matching P2SH output. Supply the original redeem script to check directly with the node.');
    address = addressFromScriptHex(output.scriptHex);
    origin.amount = output.amountSompi;
  }
  check(address, 'Enter a public reference or redeem script.');
  script = destinationLock(address);
  check(lock.test(script),'This workspace requires a P2SH script address.');
  const rows = await get('/address/'+encodeURIComponent(address)+'/utxos');
  check(Array.isArray(rows),'No UTXO response. Try again when the node is available.');
  const seen = new Set(), coins = [];
  for (const row of rows) {
    const id = row?.outpoint, c = row?.utxoEntry;
    if (origin && (origin.txid!==id?.transactionId || origin.index!==id?.index)) continue;
    const point = id?.transactionId+':'+id?.index;
    check(!seen.has(point) && hash.test(id?.transactionId) && indexOf(id.index) && row.address===address &&
      c?.scriptPublicKey?.version===0 && c.scriptPublicKey.scriptPublicKey===script &&
      typeof c.amount==='string' && decimal.test(c.amount) && BigInt(c.amount)>0n &&
      typeof c.blockDaaScore==='string' && decimal.test(c.blockDaaScore) &&
      (c.covenantId==null || hash.test(c.covenantId)), 'Ambiguous coin or script commitment. Refresh before continuing.');
    seen.add(point);
    if (expected !== undefined && expected !== (c.covenantId ?? null)) continue;
    if (record?.txid && (record.txid!==id.transactionId || record.index!==id.index)) continue;
    check(!origin?.amount || c.amount===origin.amount,'The original transaction and node disagree on value.');
    check(!record?.sompi || record.sompi===c.amount, 'The package amount differs from the node.');
    coins.push({txid:id.transactionId,index:id.index,sompi:c.amount,covenant_id:c.covenantId ?? null,
      daa:c.blockDaaScore,coinbase:c.isCoinbase!==false,script,address,redeem:exact?.redeem || ''});
  }
  check(coins.length,'No matching unspent output. Check the original lock, index, binding and network. A pending or spent output may be absent.');
  return coins;
}

export function argument(item) {
  if (item.type==='signature') {
    check(hash.test(item.value),'Enter the required 32-byte public signer key.');
    return {signer:item.value,param:'signature'};
  }
  if (item.type==='integer') {
    check(/^-?(0|[1-9]\d{0,18})$/.test(item.value),'Enter an integer in the script number range.');
    return bytesToHex(scriptNum(item.value));
  }
  if (item.type==='boolean') {
    check(['true','false'].includes(item.value),'Choose true or false.');
    return item.value==='true' ? '01' : '';
  }
  check(item.type==='bytes' && /^(?:[a-fA-F0-9]{2})*$/.test(item.value),'Enter bytes as complete hex pairs.');
  return item.value.toLowerCase();
}

export function guidedPlan(coin,{to,amount,args,budget,sequence,lockTime}) {
  check(!coin.coinbase && inspectRedeem(coin.redeem).script===coin.script,'Use a non-coinbase output and its matching redeem.');
  check(/^[1-9]\d{0,18}$/.test(amount) && BigInt(amount)<BigInt(coin.sompi),'Allocate the output in sompi and leave enough for fees.');
  check(/^(0|[1-9]\d{0,4})$/.test(budget) && +budget<=65535,'Use a compute budget from 0 to 65535.');
  check(decimal.test(sequence) && decimal.test(lockTime),'Sequence and lock time require unsigned integers.');
  return {network:'mainnet',tx_version:1,inputs:[{
    previous_outpoint:{transaction_id:coin.txid,index:coin.index}, value_sompi:coin.sompi,
    covenant_id:coin.covenant_id,daa_score:coin.daa,compute_budget:+budget,sequence,
    redeem_hex:coin.redeem,unlocking_args:args.map(argument)
  }],outputs:[{script_public_key_hex:destinationLock(to.trim()),value_sompi:amount}],lock_time:lockTime,payload_hex:''};
}
