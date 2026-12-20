// Public inputs only. Keep the claim secret separate from all request metadata.
import { safeUint } from './exactUint.js';
import { outputScriptForAddress } from './redeemer/spendSighash.js';
import { reviewJointSpend, postJointSpend } from './lockSpend.js';
import { reviewWalletSpend, checkClaimSecret, prepareWalletSpend, postSubmitSigned } from './p2shSubmit.js';
import { apiUrl } from './apiBase.js';
import { requestJson } from './submitCovenantSpend.js';

const TTL = 9 * 60 * 1000;

export function roomOutpoint(value, hint) {
  const match = /^([a-f0-9]{64})(?::([0-9]{1,10}))?$/i.exec(String(value || '').trim());
  const index = safeUint(hint ?? match?.[2] ?? 0);
  if (!match || index === null || index > 0xffffffff ||
      (match[2] !== undefined && safeUint(match[2]) !== index)) {
    throw new Error('Review the exact transaction ID and output number.');
  }
  return { transactionId:match[1].toLowerCase(), index };
}

export async function lookupRoomCoin(input, {signal,fetchImpl} = {}) {
  let text = String(input).trim();
  if (/^https:\/\//i.test(text)) {
    const link = new URL(text);
    if (link.origin !== globalThis.location?.origin || !/^\/covenant\/[a-f0-9]{64}(:\d+)?\/?$/i.test(link.pathname)) {
      throw new Error('Paste a transaction ID or a Covex lock link.');
    }
    text = link.pathname.split('/')[2];
  }
  const { transactionId, index } = roomOutpoint(text);
  const key = transactionId + (index ? ':' + index : '');
  const response = await requestJson('/covenants/' + key, {method:'GET',cache:'no-store',redirect:'error'},
    {signal,fetchImpl,timeoutMs:15000});
  if (!response.ok) throw new Error('That lock is unavailable. Check its transaction and try again later.');
  const row = response.body?.covenant || response.body;
  const seen = roomOutpoint(row?.tx_id,row?.outpoint_index);
  if (row?.network !== 'mainnet' || seen.transactionId !== transactionId || index !== seen.index ||
      !/^(?:[a-f0-9]{2})+$/i.test(row?.redeem_script_hex || '') || !row.redeem_kind) {
    throw new Error('The record does not match the mainnet lock you requested. Check the original payment.');
  }
  return {row,transactionId,index};
}

export async function reviewRoom({coin, payer, signer, branch, destination, secret, next, request}) {
  const {networkId,transactionId,index,kind,redeemHex} = coin;
  if (networkId !== 'mainnet' || !destination?.startsWith('kaspa:') || !redeemHex) {
    throw new Error('Review the mainnet lock, its script and its recipient before signing.');
  }
  outputScriptForAddress(destination);
  if (kind === 'htlc' && branch === 'claim') checkClaimSecret(redeemHex,secret);
  else if (secret) throw new Error('Remove the claim secret for this spending path.');
  const expires = Date.now()+TTL;
  const prep = await prepareWalletSpend(apiUrl('/covenant/p2sh/prepare-spend'), {
    network:networkId,deploy_tx_id:transactionId,outpoint_index:index,destination_addr:destination,
    redeem_script_hex:redeemHex,redeem_kind:coin.redeemKind,branch,
  },request);
  request.requireCurrent();
  if (!prep.success) throw new Error(prep.error || 'The spend could not be prepared.');
  const intent = { ...coin,intendedDest:destination,signerXonly:signer,branch };
  const cooperative = kind === 'channel' && branch === 'close';
  const reviewed = (cooperative ? reviewJointSpend : reviewWalletSpend)(prep,intent);
  return {expires,payer,prep,intent,reviewed,cooperative,next};
}

function sameRoom(draft,coin) {
  return ['networkId','transactionId','index','redeemHex','redeemKind','lockAddress','kind']
    .every(k=>draft.intent[k] === coin[k]);
}

export function requireRoomReview(draft,coin,payer,signer,secret,now=Date.now()) {
  if (!draft || now >= draft.expires || now < draft.expires-TTL || !sameRoom(draft,coin)) {
    throw new Error('The payment plan changed or expired. Prepare the spend again.');
  }
  const {prep,intent,reviewed,first} = draft;
  if (first) {
    if (!draft.cooperative || !reviewed.members.includes(signer) || first.signer_xonly === signer) {
      throw new Error('Connect the other wallet named in this agreement.');
    }
  } else if (payer !== draft.payer || signer !== intent.signerXonly) {
    throw new Error('The account changed. Prepare the spend with the current account.');
  }
  if (intent.kind === 'htlc' && intent.branch === 'claim') checkClaimSecret(intent.redeemHex,secret);
  const check = (draft.cooperative ? reviewJointSpend : reviewWalletSpend)(prep,{...intent,signerXonly:signer});
  if (reviewed.session !== check.session || reviewed.txid !== check.txid || reviewed.digest !== check.digest) {
    throw new Error('The reviewed payment changed. Request a fresh spend.');
  }
}

// Review again on each side of the trusted wallet and before submission.
// The first signature is memory-only and can authorize only this plan.
export async function signRoom({ draft, coin, payer, signer, secret, request, sign, fetchImpl }) {
  const requireCurrent = () => {
    request.requireCurrent();
    requireRoomReview(draft,coin,payer,signer,secret);
  };
  requireCurrent();
  const {prep,intent,reviewed,first,cooperative} = draft;
  const intendedDest = intent.intendedDest;
  const { verifyWalletSignedSpend } = await import('./redeemer/walletSigner.js');
  const verify = entry=>verifyWalletSignedSpend(prep.spend_plan,entry.signature_hex,
    { signerXonly:entry.signer_xonly, intendedDest, networkId:coin.networkId });
  if (first) await verify(first);
  requireCurrent();
  const signed = await sign(prep.spend_plan, { intendedDest, signerXonly:signer, signal:request.signal });
  requireCurrent();
  const sig = signed?.signatures?.[0];
  if (signed?.signatures?.length !== 1 || (sig?.index != null && sig.index !== 0) ||
      !/^[0-9a-f]{128}$/i.test(sig?.signature_hex || '')) throw new Error('The wallet did not sign the selected input.');
  const entry = { signer_xonly:signer, signature_hex:sig.signature_hex };
  await verify(entry);
  requireCurrent();
  if (cooperative && !first) return { partial:{ ...draft,first:entry } };
  // The pending-chain reservation is already held inside the submission
  // callback. Recheck account and expiry there without reserving twice.
  const options = {prep,intent,reviewed,signal:request.signal,fetchImpl,requireCurrent(){
    request.requireCurrent();
    if (Date.now() >= draft.expires) throw new Error('Payment review expired. Prepare the spend again.');
  }};
  if (cooperative) {
    const signatures=reviewed.members.map(key=>key === first.signer_xonly ? first : entry);
    return {submitted:await postJointSpend(signatures,options)};
  }
  const claim = intent.kind === 'htlc' && intent.branch === 'claim';
  const submitted = await postSubmitSigned(apiUrl('/covenant/p2sh/submit-signed'), {
    session_id:reviewed.session,signature_hex:entry.signature_hex,signatures:[entry],
    ...(claim ? {preimage_hex:secret} : {}),
  }, options);
  return {submitted};
}
