import { exactKasFromSompi, lockedSompiFromKas } from '../deployQuote.js';
import { safeUint } from '../exactUint.js';
// Three locks a person can fund from their own wallet. Each spec is the object
// prepare-deploy already accepts, and each one can be rebuilt in the browser
// before the wallet signs (intendedDeployRedeemHex).

import { commitmentHex } from '../deployLocks.js';
import { validateDeadmanConfig, buildDeadmanRedeemSpec } from '../multiparty/deadman.js';
import { memberInputToXonly } from '../multiparty/kaspaAddress.js';
import { DAA_PER_DAY, deadmanRedeemBytes, deadmanRedeemHex, lockDaaFromDays, p2shAddressFromRedeem } from './deadmanScript.js';

export { lockDaaFromDays, deadmanRedeemHex };

export const MAKERS = Object.freeze([
  {
    id: 'switch',
    title: "Dead man's switch",
    sentence: 'You can move it any time. If you stay quiet, the heir can take it after the window.',
  },
  {
    id: 'vault',
    title: 'Time vault',
    sentence: 'Nothing moves before the deadline, including your own wallet. After that, only the wallet that locked it can open it.',
  },
  {
    id: 'sealed',
    title: 'Sealed payment',
    sentence: 'The receiver opens it with a secret you give them. If they never do, you can take it back after the window.',
  },
  {
    id: 'duo',
    title: 'Shared lock',
    sentence: 'Two wallets have to agree to pay it out. If they never do, you can take it back after the window.',
  },
  {
    id: 'cooling',
    title: 'Cooling-off',
    sentence: 'The coins have to age. Only your wallet can take them, and only after the window has passed.',
  },
  {
    id: 'refresh',
    title: 'Refreshing lock',
    sentence: 'Your key can move it only back into this same lock. Each refresh pays a fixed 0.001 KAS fee baked into the script.',
  },
  {
    id: 'paylist',
    title: 'Pay list',
    sentence: 'Your key can pay the whole amount, minus a fixed 0.001 KAS fee, only to the addresses you list.',
  },
  {
    id: 'predict',
    title: 'Named-attestor prediction',
    sentence: 'One coin. Two published hashes. The winning secret plus that side\'s key spends it. A silent attestor refunds after the delay.',
  },
]);

const makerIds = new Set(MAKERS.map((maker) => maker.id));

export function parseDays(value) {
  const days = safeUint(value);
  if (!Number.isInteger(days) || days < 1 || days > 365) {
    throw new Error('The window is 1 to 365 whole days.');
  }
  return days;
}

export function parseStake(value) {
  const sompi = lockedSompiFromKas(typeof value === 'number' ? String(value) : value);
  if (sompi == null) throw new Error('Amount is in KAS, with at most 8 decimal places.');
  if (sompi < 100000000n) throw new Error('Amount at least 1 KAS.');
  // Legacy display API. New plans use fundingAmount and exact integer sompi.
  const text = exactKasFromSompi(sompi);
  const kas = Number(text);
  if (sompi > BigInt(Number.MAX_SAFE_INTEGER) || lockedSompiFromKas(String(kas)) !== sompi || kas.toFixed(8) !== text) {
    throw new Error('Amount cannot preserve exact sompi in this numeric field.');
  }
  return kas;
}

function partyKey(input, network, label) {
  try {
    return memberInputToXonly(String(input || '').trim(), network);
  } catch (error) {
    throw new Error(`${label}: ${error?.message || error}`, { cause: error });
  }
}

export function normalizePreimage(value) {
  const hex = String(value || '').trim().toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]+$/.test(hex) || hex.length < 2 || hex.length % 2 !== 0 || hex.length > 128) {
    throw new Error('The secret must be 1 to 64 bytes of hex.');
  }
  return hex;
}

export function addressToXonly(input, network = 'mainnet') {
  return memberInputToXonly(String(input || '').trim(), network);
}

export function randomPreimageHex() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The prepare-deploy redeem for one maker.
 * The owner is always the connected wallet. The server derives that key from
 * the funding address; this object only names the other party and the window.
 */
export function buildMakerRedeem({
  maker,
  ownerXonly,
  counterparty = '',
  days,
  tipDaa,
  preimageHex = '',
  network = 'mainnet',
  hashA = '',
  hashB = '',
  yesKey = '',
  noKey = '',
  refundBlocks = 0,
  absoluteLockDaa = 0,
} = {}) {
  if (!makerIds.has(maker)) throw new Error('Choose a lock first.');
  const owner = partyKey(ownerXonly, network, 'Your wallet');
  const absDaa = safeUint(absoluteLockDaa);
  if (absDaa === null) throw new Error('Use a whole decimal DAA score for the deadline.');
  const lockDaa = Number.isSafeInteger(absDaa) && absDaa > 0
    ? absDaa
    : lockDaaFromDays(safeUint(tipDaa), parseDays(days));
  if (!Number.isSafeInteger(lockDaa)) throw new Error('The lock DAA is outside the supported range.');
  if (maker === 'vault') {
    return { redeem: { kind: 'timelock', lock_daa: lockDaa }, lockDaa, owner };
  }
  if (maker === 'cooling') {
    const minSequence = parseDays(days) * DAA_PER_DAY;
    return { redeem: { kind: 'relative_timelock', lock_daa: minSequence }, lockDaa: minSequence, owner, relative: true };
  }
  if (maker === 'refresh') {
    return { redeem: { kind: 'keep', fee_sompi: 100000 }, lockDaa: 0, owner, feeSompi: 100000 };
  }
  if (maker === 'paylist') {
    const parts = String(counterparty || '').split(/[\s,]+/).map((part) => part.trim()).filter(Boolean);
    if (parts.length < 1 || parts.length > 8) throw new Error('List 1 to 8 allowed addresses.');
    const keys = parts.map((part) => partyKey(part, network, 'An allowed address'));
    if (new Set(keys).size !== keys.length) throw new Error('An allowed address is repeated.');
    return { redeem: { kind: 'whitelist', fee_sompi: 100000, pubkeys_hex: keys }, lockDaa: 0, owner, recipients: keys };
  }
  if (maker === 'duo') {
    const other = partyKey(counterparty, network, 'The other wallet');
    if (other === owner) throw new Error('The other wallet is the same key as yours. A shared lock needs a second wallet.');
    return {
      redeem: {
        kind: 'channel',
        pubkeys_hex: [owner, other],
        p1_pubkey_hex: owner,
        p2_pubkey_hex: other,
        lock_daa: lockDaa,
      },
      lockDaa,
      owner,
      counterparty: other,
    };
  }
  if (maker === 'switch') {
    const checked = validateDeadmanConfig(counterparty, network, { ownerXonly: owner });
    if (!checked.ok) throw new Error(checked.error);
    if (Number.isSafeInteger(Number(tipDaa)) && Number(tipDaa) > 0 && lockDaa <= Number(tipDaa)) {
      throw new Error('The heir score must be after the live DAA tip.');
    }
    return {
      redeem: buildDeadmanRedeemSpec({ heirXonly: checked.heir_xonly, lockDaa }),
      lockDaa,
      owner,
      counterparty: checked.heir_xonly,
    };
  }
  if (maker === 'predict') {
    const hashYes = String(hashA || '').trim().toLowerCase();
    const hashNo = String(hashB || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hashYes) || !/^[0-9a-f]{64}$/.test(hashNo)) {
      throw new Error('Load two 32-byte outcome hashes from a paid attestor booking.');
    }
    if (hashYes === hashNo) throw new Error('The two outcome hashes must differ.');
    const yes = partyKey(yesKey || owner, network, 'YES key');
    const no = partyKey(noKey || owner, network, 'NO key');
    const blocks = safeUint(refundBlocks);
    if (blocks === null) throw new Error('Use whole blocks for the refund delay.');
    const minSeq = blocks > 0
      ? blocks
      : parseDays(days) * DAA_PER_DAY;
    if (!Number.isSafeInteger(minSeq) || minSeq < 1) {
      throw new Error('The silent-attestor refund needs a positive block count.');
    }
    return {
      redeem: {
        kind: 'binary_oracle_select',
        hash_a_hex: hashYes,
        hash_b_hex: hashNo,
        pubkeys_hex: [yes, no],
        lock_daa: minSeq,
      },
      lockDaa: minSeq,
      owner,
      relative: true,
      yes,
      no,
    };
  }
  const receiver = partyKey(counterparty, network, 'Receiver');
  if (receiver === owner) {
    throw new Error('The receiver is the same key as the sender. A sealed payment needs someone else to open it.');
  }
  const preimage = normalizePreimage(preimageHex);
  return {
    redeem: {
      kind: 'htlc',
      hash_hex: commitmentHex(preimage),
      lock_daa: lockDaa,
      receiver_pubkey_hex: receiver,
      sender_pubkey_hex: owner,
    },
    lockDaa,
    owner,
    counterparty: receiver,
    preimage,
  };
}

/** The next switch address. Paying the current coin here is what restarts the clock. */
export function nextSwitchAddress(ownerXonly, heirXonly, lockDaa) {
  return p2shAddressFromRedeem(deadmanRedeemBytes(ownerXonly, heirXonly, lockDaa));
}
