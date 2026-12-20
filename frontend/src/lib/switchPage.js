// Shared deadman board: parse the Studio form, then arm / restart / spend.
// Destinations come from the visitor's connected wallet or the heir they type.
// Creator-placed buttons never carry a payee.

import { safeUint } from './exactUint.js';
import { fundingAmount, lockedSompiFromKas } from './deployQuote.js';
import { prepareFunding, requestDeploySignature, submitPreparedDeploy } from './deploySubmission.js';
import { localRecordUnsaved, unsavedRecordMessage } from './ledger/broadcastRecord.js';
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
  const sompi = lockedSompiFromKas(text);
  if (sompi === null || safeUint(sompi) === null) throw new Error('Choose a smaller amount to preserve exact sompi.');
  if (sompi < 100000000n) throw new Error('Lock at least 1 KAS.');
  const kas = Number(sompi) / 1e8;
  if (lockedSompiFromKas(String(kas)) !== sompi || lockedSompiFromKas(kas.toFixed(8)) !== sompi) {
    throw new Error('This amount cannot preserve exact sompi in the numeric form.');
  }
  return kas;
}

export function parseSwitchLockDaa({ mode, days, daa, tip } = {}) {
  if (!Number.isSafeInteger(tip) || tip <= 0) throw new Error('Wait for the live DAA tip, then arm the switch.');
  if (mode === 'daa') {
    const score = safeUint(daa);
    if (!Number.isSafeInteger(score) || score <= 0) throw new Error('Type the DAA score the heir waits for.');
    if (Number.isSafeInteger(tip) && tip > 0 && score <= tip) {
      throw new Error('The heir score must be after the live DAA tip.');
    }
    return score;
  }
  const n = safeUint(days);
  if (!Number.isInteger(n) || n < 1 || n > 3650) {
    throw new Error('The window is 1 to 3650 whole days, or type a DAA score.');
  }
  const score = tip + n * DAA_PER_DAY;
  if (!Number.isSafeInteger(score)) throw new Error('The requested DAA exceeds the supported range.');
  return score;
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

export async function armSwitchFromBoard({
  payer,
  form,
  tipDaa,
  signCovenantDeploy, request,
}) {
  const owner = fundingKeyXonly(payer);
  const { stakeKas, stakeSompi } = fundingAmount(form.stake, 100000000n);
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
  const prep = await prepareFunding(apiUrl('/covenant/p2sh/prepare-deploy'), {
    network: 'mainnet',
    deployer_addr: payer,
    stake_kas: stakeKas,
    redeem: built.redeem,
  }, request);
  if (!prep.success) throw new Error(prep.error || 'The switch could not be prepared.');
  const intent = {
    signerXonly: owner, signal: request?.signal,
    intendedRedeemHex: redeemHex,
    deployerAddress: payer,
    stakeSompi,
  };
  request?.requireCurrent();
  const signed = await requestDeploySignature(signCovenantDeploy, prep, intent);
  const submitted = await submitPreparedDeploy(apiUrl('/covenant/p2sh/submit-deploy'), prep, intent, signed.signatures, request);
  if (localRecordUnsaved(submitted)) throw new Error(unsavedRecordMessage(submitted.deploy_tx_id));
  return {
    txId: String(submitted.deploy_tx_id || '').split(':')[0],
    p2sh: submitted.p2sh_address || '',
    redeemHex,
    lockDaa: built.lockDaa,
    kind: `deadman:${built.lockDaa}`,
  };
}

export async function renewSwitchFromBoard({
  payer,
  form,
  tipDaa,
  pageTx, requestSpend,
}) {
  const owner = fundingKeyXonly(payer);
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
  return requestSpend({
    deployTxId: pageTx, destination, branch: 'owner', nextRedeemHex: nextHex, nextKind: `deadman:${built.lockDaa}`,
  });
}

export async function spendSwitchFromBoard({ payer, branch, pageTx, requestSpend }) {
  if (!['owner', 'heir'].includes(branch) || !payer?.startsWith('kaspa:')) {
    throw new Error('Connect a Kaspa mainnet wallet and choose the owner or heir.');
  }
  return requestSpend({ deployTxId: pageTx, destination: payer, branch });
}
