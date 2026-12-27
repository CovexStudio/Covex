// Browser adapter for the live.k registry: HTTP node, Covex Wallet signer,
// and the extra 1 KAS creator output on each reveal made through this hall.

import { Dotk, OwnerType } from '@dotk/sdk';
import {
  Registrar,
  toSafeJson,
} from '@dotk/sdk-tx';
import { broadcastTransaction } from '../wallet/core/broadcast.js';
import { extractWalletSignatures } from './redeemer/walletSigner.js';
import { bytesToHex, hexToBytes } from './redeemer/covenantRedeemer.js';
import { decodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';
import {
  DOTK_API_PROXY,
  DUST_SOMPI,
  NAMES_HALL_CREATOR_ADDRESS,
  REGISTRATION_BUFFER,
  REGISTRY_ID,
  VENUE_KAS,
  VENUE_SOMPI,
  injectVenueOutput,
  kasToSompiText,
  sompiToKasText,
} from './dotkVenue.js';

const KASPA_API = 'https://api.kaspa.org';
const P2SH_LEN = 68;

export function dotkApiBase() {
  if (typeof window === 'undefined' || !window.location?.origin) return DOTK_API_PROXY;
  return `${window.location.origin}${DOTK_API_PROXY}`;
}

export function readClient() {
  return new Dotk({ api: dotkApiBase(), timeoutMs: 20_000 });
}

function scriptHexOf(entry) {
  const spk = entry?.scriptPublicKey ?? entry?.script_public_key;
  const raw = typeof spk === 'string'
    ? spk
    : (spk && typeof spk === 'object'
      ? (spk.scriptPublicKey || spk.script_public_key || spk.script || '')
      : '');
  const hex = String(raw || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^(?:[0-9a-f]{2})+$/.test(hex)) return '';
  if (hex.length > 4 && hex.startsWith('0000') && /^(?:20|21|aa)/.test(hex.slice(4))) {
    return hex.slice(4);
  }
  return hex;
}

function isRegistryP2sh(scriptHex) {
  const s = String(scriptHex || '').toLowerCase();
  return s.length === P2SH_LEN && s.startsWith('aa20') && s.endsWith('87');
}

function parseUtxo(entry, address) {
  const outpoint = entry?.outpoint || {};
  const utxo = entry?.utxoEntry || entry?.utxo_entry || entry;
  const amountRaw = utxo?.amount ?? entry?.amount;
  if (amountRaw === undefined || amountRaw === null || amountRaw === '') return null;
  let amount;
  try {
    amount = BigInt(String(amountRaw));
  } catch {
    return null;
  }
  if (amount < 0n) return null;
  const scriptPublicKey = scriptHexOf(utxo) || scriptHexOf(entry);
  if (!scriptPublicKey) return null;
  const txid = String(outpoint.transactionId || outpoint.transaction_id || '').toLowerCase();
  const index = Number(outpoint.index);
  if (!/^[0-9a-f]{64}$/.test(txid) || !Number.isInteger(index) || index < 0) return null;
  const daaRaw = utxo?.blockDaaScore ?? utxo?.block_daa_score ?? 0;
  let blockDaaScore = 0n;
  try {
    blockDaaScore = BigInt(String(daaRaw));
  } catch {
    blockDaaScore = 0n;
  }
  return {
    outpoint: { transactionId: txid, index },
    amount,
    scriptPublicKey,
    scriptVersion: Number(utxo?.scriptPublicKey?.version ?? utxo?.script_version ?? 0) || 0,
    blockDaaScore,
    isCoinbase: !!(utxo?.isCoinbase ?? utxo?.is_coinbase),
    covenantId: isRegistryP2sh(scriptPublicKey) ? REGISTRY_ID : undefined,
    address,
  };
}

async function getJson(url, signal) {
  const res = await fetch(url, { signal, headers: { accept: 'application/json' }, cache: 'no-store' });
  if (!res.ok) throw new Error(`Node read failed (HTTP ${res.status}).`);
  return res.json();
}

export function restFromTx(tx) {
  return {
    allowOrphan: false,
    transaction: {
      version: tx.version,
      inputs: tx.inputs.map((input) => ({
        previousOutpoint: {
          transactionId: input.previousOutpoint.transactionId,
          index: input.previousOutpoint.index,
        },
        signatureScript: input.signatureScript,
        sequence: Number(input.sequence),
        sigOpCount: 0,
        computeBudget: input.computeBudget,
      })),
      outputs: tx.outputs.map((output) => ({
        amount: output.value.toString(),
        scriptPublicKey: {
          version: output.scriptVersion,
          scriptPublicKey: output.scriptPublicKey,
        },
      })),
      lockTime: Number(tx.lockTime),
      subnetworkId: tx.subnetworkId,
      gas: Number(tx.gas || 0),
      payload: tx.payload || '',
    },
  };
}

export function createTxNode({ fetchImpl, broadcastOpts, ownerOf } = {}) {
  const doFetch = fetchImpl || fetch;
  return {
    async utxosOf(address, options) {
      const url = `${KASPA_API}/addresses/${encodeURIComponent(address)}/utxos`;
      const res = await doFetch(url, {
        signal: options?.signal,
        headers: { accept: 'application/json' },
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`Could not read UTXOs for this address (HTTP ${res.status}).`);
      const body = await res.json();
      const rows = Array.isArray(body) ? body : [];
      return rows.map((row) => parseUtxo(row, address)).filter(Boolean);
    },
    async feerate(options) {
      const body = await getJson(`${KASPA_API}/info/fee-estimate`, options?.signal);
      const rate = Number(
        body?.normalBuckets?.[0]?.feerate
        ?? body?.priorityBucket?.feerate
        ?? 1,
      );
      return Number.isFinite(rate) && rate > 0 ? rate : 1;
    },
    async daaScore(options) {
      const body = await getJson(`${KASPA_API}/info/blockdag`, options?.signal);
      const raw = body?.virtualDaaScore ?? body?.virtual_daa_score ?? body?.daaScore;
      if (raw === undefined || raw === null) return 0n;
      return BigInt(String(raw));
    },
    async submit(tx) {
      const options = ownerOf ? { ...broadcastOpts, accountAddress: ownerOf(tx) } : broadcastOpts;
      return broadcastTransaction(restFromTx(tx), options);
    },
  };
}

function xonlyFromAddress(address) {
  const parsed = decodeKaspaAddress(address);
  if (parsed.version !== ADDRESS_VERSION.PUBKEY) {
    throw new Error('Connect a schnorr Kaspa address. This hall registers names to that key.');
  }
  return bytesToHex(parsed.payload);
}

function patchOwnerScript(scriptHex, sig64) {
  const script = hexToBytes(scriptHex);
  const sig = hexToBytes(`${sig64}01`);
  if (sig.length !== 65) throw new Error('The wallet signature is not 65 bytes.');
  let at = -1;
  for (let i = 0; i + 65 <= script.length; i += 1) {
    let match = true;
    for (let j = 0; j < 65; j += 1) {
      if (script[i + j] !== 0) {
        match = false;
        break;
      }
    }
    if (match) {
      at = i;
      break;
    }
  }
  if (at < 0) {
    // Some scripts encode the placeholder as a 65-byte push (0x41 then zeros).
    for (let i = 0; i + 66 <= script.length; i += 1) {
      if (script[i] !== 0x41) continue;
      let match = true;
      for (let j = 1; j < 66; j += 1) {
        if (script[i + j] !== 0) {
          match = false;
          break;
        }
      }
      if (match) {
        script.set(sig, i + 1);
        return bytesToHex(script);
      }
    }
    throw new Error('The owner script has no signature placeholder to fill.');
  }
  script.set(sig, at);
  return bytesToHex(script);
}

export function finalizeSignedJson(request, signed, xonlyHex) {
  const tx = JSON.parse(request.txJson);
  const funding = new Set((request.fundingInputs || []).map(Number));
  const owners = new Set((request.ownerSigInputs || []).map(Number));
  const indices = [...new Set([...funding, ...owners])];
  const extracted = extractWalletSignatures(signed, indices, xonlyHex);
  const byIndex = new Map(extracted.map((row) => [Number(row.index), String(row.signature_hex).toLowerCase()]));
  tx.inputs = tx.inputs.map((input, index) => {
    const next = { ...input };
    const sig64 = byIndex.get(index);
    if (funding.has(index)) {
      if (!sig64 || !/^[0-9a-f]{128}$/.test(sig64)) {
        throw new Error(`The wallet did not sign funding input ${index}.`);
      }
      next.signatureScript = `41${sig64}01`;
    } else if (owners.has(index)) {
      if (!sig64 || !/^[0-9a-f]{128}$/.test(sig64)) {
        throw new Error(`The wallet did not sign owner input ${index}.`);
      }
      next.signatureScript = patchOwnerScript(String(input.signatureScript || ''), sig64);
    }
    return next;
  });
  return JSON.stringify(tx);
}

export function createHallSigner({ signTransactionInputs, address }) {
  const xonlyHex = address ? xonlyFromAddress(address) : '';
  return {
    supportsOwnerScheme(ownerType) {
      return ownerType === OwnerType.Pubkey;
    },
    async sign(request) {
      const funding = request.fundingInputs || [];
      const owners = request.ownerSigInputs || [];
      const indices = [...new Set([...funding, ...owners])];
      if (indices.length === 0) return request.txJson;
      if (typeof signTransactionInputs !== 'function') {
        throw new Error('Connect Covex Wallet to sign this name transaction.');
      }
      const signed = await signTransactionInputs(request.txJson, indices);
      return finalizeSignedJson(request, signed, xonlyHex);
    },
  };
}

export function accountFromAddress(dotk, address) {
  const owner = dotk.ownerOf(address);
  return { address, ownerType: owner.ownerType, owner: owner.owner };
}

export function createRegistrar({ address, signTransactionInputs, dotk }) {
  const client = dotk || readClient();
  // The registrar may prepare two transactions together. Keep ownership
  // attached to the exact objects our signer approved, even on a keyless reveal.
  const signedBy = new WeakMap();
  class HallRegistrar extends Registrar {
    async signedTx(planned) {
      const tx = await super.signedTx(planned);
      if (planned.request.fundingInputs?.length || planned.request.ownerSigInputs?.length) signedBy.set(tx, address);
      return tx;
    }
  }
  const node = createTxNode({ ownerOf: tx => signedBy.get(tx) });
  const signer = createHallSigner({ signTransactionInputs, address });
  const account = accountFromAddress(client, address);
  return new HallRegistrar({
    dotk: client,
    node,
    signer,
    account,
    timeoutMs: 20_000,
  });
}

function withVenueOnPlanned(planned, creatorAddress) {
  const injected = injectVenueOutput(planned.assembled, creatorAddress);
  return {
    ...planned,
    assembled: injected,
    request: {
      txJson: toSafeJson(injected.tx),
      fundingInputs: planned.request.fundingInputs,
      ownerSigInputs: planned.request.ownerSigInputs || planned.ownerSigInputs || [],
    },
    ownerSigInputs: planned.ownerSigInputs || [],
  };
}

export function applyVenueToRegistration(plan, creatorAddress) {
  return {
    ...plan,
    reveal: withVenueOnPlanned(plan.reveal, creatorAddress),
  };
}

export function applyVenueToActivate(plan, creatorAddress) {
  return withVenueOnPlanned(plan, creatorAddress);
}

export function hallQuote(sdkQuote, creatorAddress = NAMES_HALL_CREATOR_ADDRESS) {
  const fee = BigInt(sdkQuote?.fee ?? 0);
  const bond = BigInt(sdkQuote?.bond ?? 0);
  const deposit = BigInt(sdkQuote?.deposit ?? 0);
  const locked = BigInt(sdkQuote?.lockedValue ?? (bond + BigInt(sdkQuote?.gapValue ?? 0)));
  const totalToFund = BigInt(sdkQuote?.totalToFund ?? 0);
  const addr = String(creatorAddress || '').trim() || NAMES_HALL_CREATOR_ADDRESS;
  return {
    registryFeeSompi: fee,
    registryFeeKas: sompiToKasText(fee),
    bondSompi: bond,
    bondKas: sompiToKasText(bond),
    depositSompi: deposit,
    lockedSompi: locked,
    lockedKas: sompiToKasText(locked),
    creatorSompi: VENUE_SOMPI,
    creatorKas: String(VENUE_KAS),
    creatorAddress: addr,
    walletSompi: totalToFund + REGISTRATION_BUFFER,
    walletKas: sompiToKasText(totalToFund + REGISTRATION_BUFFER),
    lines: [
      `Registry tier ${kasToSompiText(fee)} to the live .k destfund.`,
      `Page creator ${VENUE_KAS} KAS to ${addr}.`,
      `Bond ${kasToSompiText(bond)} stays in the name and returns on release.`,
      'Network fees are extra, quoted before you sign.',
    ],
  };
}

export async function registerThroughHall({ registrar, name, creatorAddress, onStatus }) {
  const say = typeof onStatus === 'function' ? onStatus : () => {};
  say('Building the commit and the reveal, including 1 KAS for the page creator.');
  const planned = applyVenueToRegistration(
    await registrar.planRegistration(name, { buffer: REGISTRATION_BUFFER }),
    creatorAddress,
  );
  say('Approve the commit in your wallet.');
  const commit = await registrar.submit(planned.commit);
  say(`Commit sent ${commit}. Waiting for it to land before the reveal.`);
  await registrar.waitForCommit(planned);
  say('Approve the reveal in your wallet. This is the transaction that pays the registry and the page creator.');
  const reveal = await registrar.submit(planned.reveal);
  return { commit, reveal, planned };
}

export async function finishPendingThroughHall({ registrar, name, creatorAddress, onStatus }) {
  const say = typeof onStatus === 'function' ? onStatus : () => {};
  say('Rebuilding the reveal, including 1 KAS for the page creator.');
  const planned = applyVenueToActivate(await registrar.planActivate(name), creatorAddress);
  say('Approve the reveal in your wallet.');
  const reveal = await registrar.submit(planned);
  return { reveal, planned };
}

let snapshotHold = null;
let genesisHold = null;

async function loadDotkJson(path) {
  const res = await fetch(`${dotkApiBase()}${path}`, {
    headers: { accept: 'application/json' },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`The name directory did not answer (HTTP ${res.status}).`);
  return res.json();
}

export async function loadHealth() {
  return loadDotkJson('/v1/health');
}

export async function loadGenesis({ force } = {}) {
  const now = Date.now();
  if (!force && genesisHold && now - genesisHold.at < 5 * 60_000) return genesisHold.body;
  const body = await loadDotkJson('/v1/genesis');
  genesisHold = { at: now, body };
  return body;
}

export async function loadSnapshot({ force } = {}) {
  const now = Date.now();
  if (!force && snapshotHold && now - snapshotHold.at < 60_000) return snapshotHold.body;
  const res = await fetch(`${dotkApiBase()}/v1/snapshot?events=false`, {
    headers: { accept: 'application/json' },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`The name directory did not answer (HTTP ${res.status}).`);
  const body = await res.json();
  snapshotHold = { at: now, body };
  return body;
}

export function friendlyError(error) {
  const message = error?.message || String(error || 'The name transaction failed.');
  if (/insufficient/i.test(message) || error?.name === 'InsufficientFundingError') {
    return 'The connected wallet needs the posted tier, 1 extra KAS for the page creator, and the network fee.';
  }
  return message;
}

export { DUST_SOMPI };
