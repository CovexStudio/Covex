// EnforcedDeploy is a one-recipient form. Use the shared verifier for a
// single mainnet signer, and derive joint quorums from the chosen script.
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { readRoomProgram } from './covenantProfile.js';
import { commitmentHex } from './deployLocks.js';
import { lockedSompiFromKas, fundingAmount } from './deployQuote.js';
import { safeUint, uint64 } from './exactUint.js';
import { redeemLeaf } from './composer/redeem.js';
import { parseMultisigRedeem } from './multiparty/multisigSpend.js';
import { parseTimedecayRedeem } from './redeemer/timedecaySpend.js';
import { expectedP2shScriptHex, hexToBytes, parseRedeemPubkeys } from './redeemer/covenantRedeemer.js';
import { outputScriptForAddress, spendPlanSighashHex } from './redeemer/spendSighash.js';
import { spendFeeWithinBound } from './redeemer/spendFeeBound.js';
import { requestJson } from './submitCovenantSpend.js';
import { beforeDispatchError, consistentSubmission, pendingChain } from '../wallet/core/pendingChain.js';
import { transactionIdFor } from '../wallet/core/broadcast.js';

const marker = '636f7665782d703273682d7370656e64';
const id = /^[a-f0-9]{64}$/;
const testnet = /^testnet-[0-9]+$/;
const post = (body) => ({
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  redirect: 'error', body: JSON.stringify(body),
});

export function lockWitness(prep, intent, preimage) {
  const { kind, branch, redeemHex, signerXonly } = intent;
  const needs = kind === 'hashlock' ||
    ((kind === 'htlc' || kind === 'binary_oracle_select') && branch !== 'refund');
  if (Boolean(prep.needs_preimage) !== needs) throw new Error('The requested witness differs from this branch.');
  if (!needs) return {};
  const leaf = bytesToHex(redeemLeaf('hashlock', { hash32: commitmentHex(preimage), pubkey: signerXonly }));
  const start = branch === 'reveal_b' ? 2 + leaf.length + 4 : kind === 'hashlock' ? 0 : 2;
  if (!redeemHex?.startsWith(leaf, start)) throw new Error('The secret does not open this branch. Check it before signing.');
  return { preimage_hex: preimage };
}

function quorum(plan, intent) {
  const { kind, redeemHex, branch } = intent;
  if (kind === 'multisig') return parseMultisigRedeem(redeemHex);
  if (kind === 'timedecay') {
    const arms = parseTimedecayRedeem(redeemHex);
    const after = branch === 'after';
    if ((branch && branch !== 'now' && !after) || safeUint(plan.lock_time) !== (after ? arms.lockDaa : 0)) {
      throw new Error('The selected quorum does not match the reviewed time lock.');
    }
    return after ? arms.after : arms.now;
  }
  if (kind === 'channel' && branch !== 'refund') {
    const [one, two, funder] = parseRedeemPubkeys(hexToBytes(redeemHex), true).map(k => bytesToHex(k));
    const program = readRoomProgram(redeemHex);
    if ((branch && branch !== 'close') || program?.kind !== 'channel' || program.params.p1 !== one ||
        program.params.p2 !== two || uint64(plan.lock_time) !== 0n || uint64(plan.sequence) !== 0n ||
        !one || !two || one === two || funder !== one) {
      throw new Error('The cooperative branch must name two distinct channel members.');
    }
    return { members: [one, two], required: 2 };
  }
  throw new Error('Use single-signer review for this request.');
}

export function reviewJointSpend(prep, intent, chain = pendingChain) {
  const plan = prep?.spend_plan;
  const input = plan?.input;
  const { transactionId, index, redeemHex, networkId, intendedDest, signerXonly, amountSompi, lockAddress, branch, kind } = intent;
  const prefix = 'kaspa:';
  if (networkId !== 'mainnet' || !intendedDest?.startsWith(prefix) || prep?.success !== true || !prep.session_id ||
      !input || !id.test(transactionId) || input.transaction_id !== transactionId ||
      !Number.isInteger(index) || index < 0 || index > 0xffffffff || safeUint(input.index) !== index ||
      plan.version !== 0 || prep.split || plan.split_destination_addr || plan.payload_hex !== marker ||
      plan.destination_addr !== intendedDest || (prep.destination && prep.destination !== intendedDest) ||
      !/^(?:[a-f0-9]{2})+$/.test(redeemHex) || plan.redeem_hex !== redeemHex || kind !== plan.kind_base ||
      (plan.branch || '') !== (branch || '') || (prep.branch && branch && prep.branch !== branch)) {
    throw new Error('The source, branch, network or destination differs from the selected spend.');
  }
  const lock = expectedP2shScriptHex(hexToBytes(redeemHex));
  for (const address of [lockAddress, prep.p2sh_address]) {
    if (address != null && (!address.startsWith(prefix) || outputScriptForAddress(address).scriptHex !== lock)) {
      throw new Error('The selected script does not match the funded address.');
    }
  }
  const amount = uint64(input.amount_sompi);
  const output = uint64(plan.output_amount_sompi);
  const fee = uint64(plan.fee_sompi);
  const sequence = uint64(plan.sequence);
  const lockTime = uint64(plan.lock_time);
  if (!amount || !output || !fee || output + fee !== amount || sequence == null || lockTime == null ||
      (amountSompi !== undefined && uint64(amountSompi) !== amount) ||
      (prep.amount_sompi !== undefined && uint64(prep.amount_sompi) !== amount) ||
      !spendFeeWithinBound(plan, plan.sig_op_count).ok) {
    throw new Error('The reviewed coin, amount, fee or lock time is invalid.');
  }
  const { members, required } = quorum(plan, intent);
  const listed = prep.required_signers;
  if (!members.includes(signerXonly) || (listed != null && (!Array.isArray(listed) ||
      listed.length !== members.length || listed.some((r,i) => r.xonly !== members[i]))) ||
      (members.length > 1 && !listed) ||
      ((kind === 'multisig' || kind === 'timedecay') && plan.total != null && plan.total !== members.length)) {
    throw new Error('The selected key or requested members differ from this lock.');
  }
  // The Rust response omits total for time-decay. Both branches commit
  // the same ordered member set, checked by parseTimedecayRedeem above.
  const counted = kind === 'timedecay' ? { ...plan, total: members.length } : plan;
  const digest = spendPlanSighashHex(counted, { intendedDest, payloadHex: marker });
  if (digest !== prep.sighash) throw new Error('The prepared signature message differs from the reviewed spend.');
  const script = outputScriptForAddress(intendedDest);
  const transaction = {
    version: 0, lockTime: String(lockTime), gas: '0', payload: marker,
    inputs: [{ previousOutpoint: { transactionId, index }, sequence: String(sequence) }],
    outputs: [{ amount: String(output), scriptPublicKey: { scriptPublicKey: script.scriptHex, version: script.version } }],
  };
  chain.assertAvailable(transaction.inputs);
  return { transaction, txid: transactionIdFor({ transaction }), digest, session: prep.session_id, members, required };
}

function uncertain(txid) {
  return Object.assign(new Error(`Submission status is unknown. Check ${txid || 'the testnet wallet'} before trying again.`),
    { txid, outcomeUnknown: true });
}

function matches(reply, field, txid) {
  return id.test(txid) && reply?.success === true && reply[field] === txid &&
    consistentSubmission(reply, txid);
}

export async function postJointSpend(signatures, { prep, intent, reviewed, signal, requireCurrent,
  chain = pendingChain, fetchImpl, timeoutMs = 25000, preimage } = {}) {
  const { transaction, txid, session, digest, members, required } = reviewJointSpend(prep, intent, chain);
  if (session !== reviewed.session || txid !== reviewed.txid || digest !== reviewed.digest ||
      !Array.isArray(signatures) || signatures.length !== required) throw new Error('Review the exact spend and quorum again.');
  let previous = -1;
  const checked = signatures.map(({ signer_xonly, signature_hex, index }) => {
    const seat = members.indexOf(signer_xonly);
    if ((index != null && index !== 0) || seat <= previous || typeof signature_hex !== 'string' || !/^[a-f0-9]{128}$/i.test(signature_hex) || !schnorr.verify(signature_hex, digest, signer_xonly)) {
      throw new Error('Invalid or out-of-order co-signature. Check the members and reviewed transaction.');
    }
    previous = seat;
    return { signer_xonly, signature_hex };
  });
  const body = post({
    session_id: session, signatures: checked,
    ...(members.length === 1 ? { signature_hex: checked[0].signature_hex } : {}),
    ...lockWitness(prep, intent, preimage),
  });
  return chain.submit(txid, transaction, async () => {
    try {
      requireCurrent?.();
      signal?.throwIfAborted();
    } catch (error) { throw beforeDispatchError(error); }
    try {
      const result = await requestJson('/covenant/p2sh/submit-signed', body, { signal, fetchImpl, timeoutMs });
      if (!result.ok || !matches(result.body, 'spend_tx_id', txid)) throw uncertain(txid);
      return result.body;
    } catch { throw uncertain(txid); }
  });
}

// Demo routes use only the server's own fixture wallets. They cannot
// prove a locally built txid, and must never receive local key material.
export async function fixtureRequest(action, data, options) {
  if (!testnet.test(data.network) || data.use_dev_mode !== true || !['deploy','spend'].includes(action)) {
    throw new Error('Server fixtures are available on testnet only.');
  }
  const deploy = action === 'deploy';
  const { network, deployer_addr, stake_kas, redeem, deploy_tx_id, destination_addr } = data;
  const payload = deploy ? { network, deployer_addr, stake_kas, redeem } : { network, deploy_tx_id, destination_addr };
  const expected = deploy ? fundingAmount(stake_kas) : null;
  // Keep the mainnet-only address decoder and wallet policy unchanged.
  // Only a keyless server fixture can report a testnet P2SH. Decode the
  // checked response using the existing SDK, loaded before the POST.
  const sdk = deploy ? await (await import('./kasSigner.js')).requireKaspaWasm() : null;
  options?.requireCurrent?.();
  try {
    const result = await requestJson('/covenant/p2sh/' + action, post({ ...payload, use_dev_mode: true }), options);
    const reply = result.body;
    const field = deploy ? 'deploy_tx_id' : 'spend_tx_id';
    if (!result.ok || !matches(reply, field, reply?.[field])) throw uncertain();
    if (deploy) {
      if (reply.outpoint !== reply.deploy_tx_id + ':0' || uint64(reply.locked_sompi) !== BigInt(expected.stakeSompi) ||
          (reply.locked_kas_exact != null && lockedSompiFromKas(reply.locked_kas_exact) !== BigInt(expected.stakeSompi)) ||
          !reply.p2sh_address?.startsWith('kaspatest:')) throw uncertain();
      const lock = sdk.payToAddressScript(reply.p2sh_address);
      try {
        if (lock.version !== 0 || lock.script !== expectedP2shScriptHex(hexToBytes(reply.redeem_script_hex))) throw uncertain();
      } finally { lock.free(); }
    }
    return reply;
  } catch { throw uncertain(); }
}
