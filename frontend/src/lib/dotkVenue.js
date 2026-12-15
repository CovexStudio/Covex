// Page-creator venue for a Studio .k names board.
//
// The live registry still receives the posted tier at destfund_spk. This hall
// adds one extra 1 KAS output on the reveal (activate) transaction. That extra
// KAS is for the wallet that published this page, not for Covex.

import { decodeKaspaAddress, ADDRESS_VERSION } from './multiparty/kaspaAddress.js';
import { bytesToHex } from './redeemer/covenantRedeemer.js';
import { apiUrl } from './apiBase.js';

export const NAMES_HALL_CREATOR_ADDRESS =
  'kaspa:qzy92k0zrazjjlahckaqlkt00xavrlr6kmms4fxtwm95adrsphmjv2wd2eszv';

export const NAMES_HALL_CREATOR_XONLY =
  '885559e21f45297fb7c5ba0fd96f79bac1fc7ab6f70aa4cb76cb4eb4700df726';

export const VENUE_SOMPI = 100_000_000n;
export const VENUE_KAS = 1;

/** P2PK script that pays the default names-hall creator. */
export const VENUE_SCRIPT_HEX = `20${NAMES_HALL_CREATOR_XONLY}ac`;

/** P2PK script that pays a Studio page creator the 1 KAS hall fee. */
export function venueScriptHexFromAddress(address) {
  const parsed = decodeKaspaAddress(String(address || ''));
  if (parsed.version !== ADDRESS_VERSION.PUBKEY) {
    throw new Error('The page creator must be a schnorr kaspa:q address to receive the 1 KAS hall fee.');
  }
  return `20${bytesToHex(parsed.payload)}ac`;
}

export const REGISTRY_ID =
  'ee2128c03dfac7f6d74734bb3c879bd999434c47a55945b8a6daae2a1e4a21de';

/** Default SDK registration buffer (0.2 KAS). */
export const DEFAULT_REGISTRATION_BUFFER = 20_000_000n;

/** Extra headroom so the reveal change can pay the 1 KAS creator output. */
export const REGISTRATION_BUFFER = DEFAULT_REGISTRATION_BUFFER + VENUE_SOMPI;

/** Same dust floor @dotk/sdk-tx uses. Change below this folds into fee. */
export const DUST_SOMPI = 2_000_000n;

/** Small extra fee after adding the creator output, so mass still relays. */
export const VENUE_MASS_FEE_SOMPI = 200_000n;

export const POSTED_TIERS = Object.freeze([
  { length: '5 characters or more', priceKas: 40 },
  { length: '4 characters', priceKas: 250 },
  { length: '3 characters', priceKas: 1000 },
  { length: '2 characters', priceKas: 2000 },
  { length: '1 character', priceKas: 4000 },
]);

/** Whole KAS: destfund fee plus the 1 KAS bond and 1 KAS gap that sit in the name. */
export function postedKasBundle(feeSompi, params) {
  try {
    const fee = BigInt(feeSompi ?? 0);
    const bond = BigInt(params?.bond ?? 100_000_000);
    const gap = BigInt(params?.gap_value ?? 100_000_000);
    return Number((fee + bond + gap) / 100_000_000n);
  } catch {
    return 0;
  }
}

export function postedTiersFromGenesis(params) {
  if (!params) return POSTED_TIERS;
  const rows = [
    { length: '5 characters or more', priceKas: postedKasBundle(params.fee_5plus, params) },
    { length: '4 characters', priceKas: postedKasBundle(params.fee_4ch, params) },
    { length: '3 characters', priceKas: postedKasBundle(params.fee_3ch, params) },
    { length: '2 characters', priceKas: postedKasBundle(params.fee_2ch, params) },
    { length: '1 character', priceKas: postedKasBundle(params.fee_1ch, params) },
  ];
  if (rows.some((row) => !row.priceKas)) return POSTED_TIERS;
  return rows;
}

export function postedKasFromGenesis(name, params) {
  const n = String(name || '').length;
  const fee = n <= 1
    ? params?.fee_1ch
    : n === 2
      ? params?.fee_2ch
      : n === 3
        ? params?.fee_3ch
        : n === 4
          ? params?.fee_4ch
          : params?.fee_5plus;
  const kas = postedKasBundle(fee, params);
  if (kas) return kas;
  if (n <= 1) return 4000;
  if (n === 2) return 2000;
  if (n === 3) return 1000;
  if (n === 4) return 250;
  return 40;
}

export const DOTK_API_PROXY = apiUrl('/dotk');

export function namesHallPath(pathname) {
  const path = String(pathname || '').split('?')[0].split('#')[0];
  const bare = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  return bare === '/names' || bare.startsWith('/names/');
}

export function sompiToKasText(sompi) {
  const n = BigInt(sompi);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const whole = abs / 100000000n;
  const frac = abs % 100000000n;
  const body = frac === 0n
    ? whole.toString()
    : `${whole}.${frac.toString().padStart(8, '0').replace(/0+$/, '')}`;
  return neg ? `-${body}` : body;
}

export function kasToSompiText(sompi) {
  return `${sompiToKasText(sompi)} KAS`;
}

function cloneOutput(output) {
  return {
    value: BigInt(output.value),
    scriptPublicKey: String(output.scriptPublicKey),
    scriptVersion: Number(output.scriptVersion ?? 0),
    ...(output.covenant ? { covenant: { ...output.covenant } } : {}),
  };
}

/**
 * Take 1 KAS from the reveal change and insert a creator output after the
 * protocol seats (deed at 0, destfund at 1). Inputs and protocol outputs stay
 * as the registry wrote them.
 */
export function injectVenueOutput(assembled, creatorAddress = NAMES_HALL_CREATOR_ADDRESS) {
  if (!assembled || !assembled.tx || !Array.isArray(assembled.tx.outputs)) {
    throw new Error('This registration has no assembled reveal to pay the page creator from.');
  }
  const outputs = assembled.tx.outputs.map(cloneOutput);
  if (outputs.length < 2) {
    throw new Error('This reveal is missing the registry deed or destfund output.');
  }
  const changeIndex = Number(assembled.changeIndex);
  if (!Number.isInteger(changeIndex) || changeIndex < 2 || !outputs[changeIndex]) {
    throw new Error('This registration has no change to pay the page creator 1 KAS from. Fund the wallet with at least 1.2 KAS more.');
  }
  const change = outputs[changeIndex];
  const needed = VENUE_SOMPI + DUST_SOMPI;
  if (change.value < needed) {
    throw new Error('This registration needs 1 extra KAS for the page creator. Fund the wallet with at least 1.2 KAS more.');
  }
  let remaining = change.value - VENUE_SOMPI;
  if (remaining > VENUE_MASS_FEE_SOMPI + DUST_SOMPI) {
    remaining -= VENUE_MASS_FEE_SOMPI;
  }
  const scriptPublicKey = String(creatorAddress || '') === NAMES_HALL_CREATOR_ADDRESS
    ? VENUE_SCRIPT_HEX
    : venueScriptHexFromAddress(creatorAddress);
  const venue = {
    value: VENUE_SOMPI,
    scriptPublicKey,
    scriptVersion: 0,
  };
  const protocol = outputs.slice(0, 2);
  const middle = outputs.slice(2, changeIndex);
  const after = outputs.slice(changeIndex + 1);
  const next = [...protocol, venue, ...middle, ...after];
  let nextChangeIndex = -1;
  if (remaining >= DUST_SOMPI) {
    nextChangeIndex = next.length;
    next.push({ ...change, value: remaining, covenant: undefined });
  }
  return {
    ...assembled,
    tx: { ...assembled.tx, outputs: next },
    changeIndex: nextChangeIndex,
  };
}

export function venueLine(creatorAddress = NAMES_HALL_CREATOR_ADDRESS) {
  const addr = String(creatorAddress || '').trim() || NAMES_HALL_CREATOR_ADDRESS;
  return `1 extra KAS goes to the page creator at ${addr}. The live .k registry still receives the posted tier in full.`;
}
