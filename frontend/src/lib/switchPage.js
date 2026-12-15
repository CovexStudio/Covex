// Shared deadman board: parse the Studio form, then arm / restart / spend.
// Destinations come from the visitor's connected wallet or the heir they type.
// Creator-placed buttons never carry a payee.

import { apiUrl } from './apiBase.js';
import { hexToBytes } from './redeemer/covenantRedeemer.js';
import { encodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';
import { fundingKeyXonly, intendedDeployRedeemHex } from './redeemer/intendedDeployRedeem.js';
import { buildMakerRedeem, nextSwitchAddress } from './studio/makers.js';
import { DAA_PER_DAY, deadmanRedeemHex } from './studio/deadmanScript.js';

export { DAA_PER_DAY };

export function xonlyToAddress(hex) {
  try {
    const h = String(hex || '').toLowerCase().replace(/^0x/, '');
    if (!/^[0-9a-f]{64}$/.test(h)) return '';
    return encodeKaspaAddress(hexToBytes(h), { version: ADDRESS_VERSION.PUBKEY });
  } catch {
    return '';
  }
}
export const SWITCH_AMOUNT_CHIPS = Object.freeze(['1', '5', '10', '25', '50']);
export const SWITCH_DAY_CHIPS = Object.freeze(['1', '7', '14', '30', '90', '180']);

export function parseSwitchKas(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+(\.\d{1,8})?$/.test(text)) throw new Error('Amount is in KAS, with at most 8 decimal places.');
  const [whole, frac = ''] = text.split('.');
  const sompi = BigInt(whole) * 100000000n + BigInt((frac + '00000000').slice(0, 8));
  if (sompi < 100000000n) throw new Error('Lock at least 1 KAS.');
  return Number(sompi) / 1e8;
}

export function parseSwitchLockDaa({ mode, days, daa, tip } = {}) {
  if (mode === 'daa') {
    const score = Number(String(daa || '').replace(/[^\d]/g, ''));
    if (!Number.isSafeInteger(score) || score <= 0) throw new Error('Type the DAA score the heir waits for.');
    if (Number.isSafeInteger(tip) && tip > 0 && score <= tip) {
      throw new Error('The heir score must be after the live DAA tip.');
    }
    return score;
  }
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > 3650) {
    throw new Error('The window is 1 to 3650 whole days, or type a DAA score.');
  }
  if (!Number.isSafeInteger(tip) || tip <= 0) throw new Error('Wait for the live DAA tip, then arm the switch.');
  return tip + n * DAA_PER_DAY;
}

export function readSwitchBoard(root = globalThis.document) {
  const el = root?.querySelector?.('[data-switch-board="1"]');
  if (!el) throw new Error('This page has no switch board.');
  return {
    act: el.getAttribute('data-pending-act') || 'arm',
    heir: String(el.querySelector('[name="heir"]')?.value || '').trim(),
    stake: String(el.querySelector('[name="stake"]')?.value || '').trim(),
    days: String(el.querySelector('[name="days"]')?.value || '').trim(),
    daa: String(el.querySelector('[name="daa"]')?.value || '').trim(),
    mode: el.getAttribute('data-wait-mode') === 'daa' ? 'daa' : 'days',
  };
}

export function markSwitchAct(act, root = globalThis.document) {
  const el = root?.querySelector?.('[data-switch-board="1"]');
  if (el) el.setAttribute('data-pending-act', String(act || 'arm'));
}

async function postJson(path, body) {
  const res = await fetch(apiUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}

export async function armSwitchFromBoard({
  payer,
  form,
  tipDaa,
  signCovenantDeploy,
}) {
  const owner = fundingKeyXonly(payer);
  const stakeKas = parseSwitchKas(form.stake);
  const lockDaa = parseSwitchLockDaa({
    mode: form.mode,
    days: form.days,
    daa: form.daa,
    tip: tipDaa,
  });
  const built = buildMakerRedeem({
    maker: 'switch',
    ownerXonly: owner,
    counterparty: form.heir,
    days: 1,
    tipDaa,
    absoluteLockDaa: lockDaa,
    network: 'mainnet',
  });
  const redeemHex = intendedDeployRedeemHex(built.redeem, owner);
  const prep = await postJson('/covenant/p2sh/prepare-deploy', {
    network: 'mainnet',
    deployer_addr: payer,
    stake_kas: stakeKas,
    redeem: built.redeem,
  });
  if (!prep.success) throw new Error(prep.error || 'The switch could not be prepared.');
  const signed = await signCovenantDeploy(prep, {
    signerXonly: prep.signer_xonly || owner,
    intendedRedeemHex: redeemHex,
    deployerAddress: payer,
    stakeSompi: Math.round(stakeKas * 1e8),
  });
  const submitted = await postJson('/covenant/p2sh/submit-deploy', {
    session_id: prep.session_id,
    signatures: signed.signatures,
  });
  if (!submitted.success) throw new Error(submitted.error || 'The switch was not broadcast.');
  return {
    txId: String(submitted.deploy_tx_id || '').split(':')[0],
    p2sh: submitted.p2sh_address || '',
    redeemHex,
    lockDaa: built.lockDaa,
    kind: String(prep.redeem_kind || `deadman:${built.lockDaa}`),
  };
}

export async function renewSwitchFromBoard({
  payer,
  form,
  tipDaa,
  pageTx,
  pageRedeem,
  pageKind,
  signCovenantSpend,
}) {
  const owner = fundingKeyXonly(payer);
  if (!pageTx || !pageRedeem) throw new Error('This page needs the live switch coin.');
  const lockDaa = parseSwitchLockDaa({
    mode: form.mode,
    days: form.days || '7',
    daa: form.daa,
    tip: tipDaa,
  });
  const built = buildMakerRedeem({
    maker: 'switch',
    ownerXonly: owner,
    counterparty: form.heir,
    days: 1,
    tipDaa,
    absoluteLockDaa: lockDaa,
    network: 'mainnet',
  });
  const destination = nextSwitchAddress(owner, built.counterparty, built.lockDaa);
  const nextHex = deadmanRedeemHex(owner, built.counterparty, built.lockDaa);
  const prep = await postJson('/covenant/p2sh/prepare-spend', {
    network: 'mainnet',
    deploy_tx_id: pageTx,
    destination_addr: destination,
    redeem_script_hex: pageRedeem,
    redeem_kind: pageKind,
    branch: 'owner',
  });
  if (!prep.success) throw new Error(prep.error || 'The restart could not be prepared.');
  const signed = await signCovenantSpend(prep.spend_plan, {
    intendedDest: destination,
    signerXonly: owner,
  });
  const submitted = await postJson('/covenant/p2sh/submit-signed', {
    session_id: prep.session_id,
    signature_hex: signed.signatures?.[0]?.signature_hex,
    signatures: signed.signatures,
    next_redeem_hex: nextHex,
  });
  if (!submitted.success) throw new Error(submitted.error || 'The restart was not broadcast.');
  return {
    txId: String(submitted.spend_tx_id || submitted.txid || '').split(':')[0],
    p2sh: destination,
    redeemHex: nextHex,
    lockDaa: built.lockDaa,
    kind: `deadman:${built.lockDaa}`,
  };
}

export async function spendSwitchFromBoard({
  payer,
  branch,
  pageTx,
  pageRedeem,
  pageKind,
  signCovenantSpend,
}) {
  const owner = fundingKeyXonly(payer);
  if (!pageTx || !pageRedeem || !pageKind) throw new Error('This page needs the live switch coin.');
  if (!/^kaspa:[a-z0-9]+$/i.test(payer)) throw new Error('Connect a kaspa address.');
  const prep = await postJson('/covenant/p2sh/prepare-spend', {
    network: 'mainnet',
    deploy_tx_id: pageTx,
    destination_addr: payer,
    redeem_script_hex: pageRedeem,
    redeem_kind: pageKind,
    branch,
  });
  if (!prep.success) throw new Error(prep.error || 'The spend could not be prepared.');
  const signed = await signCovenantSpend(prep.spend_plan, {
    intendedDest: payer,
    signerXonly: owner,
  });
  const signature = signed.signatures?.[0]?.signature_hex;
  if (!signature) throw new Error('The wallet did not return a signature.');
  const submitted = await postJson('/covenant/p2sh/submit-signed', {
    session_id: prep.session_id,
    signature_hex: signature,
    signatures: [{ signer_xonly: owner, signature_hex: signature }],
  });
  if (!submitted.success) throw new Error(submitted.error || 'The spend was not broadcast.');
  return { txId: String(submitted.spend_tx_id || submitted.txid || '') };
}
