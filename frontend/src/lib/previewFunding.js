import {legacyKasDecimal,lockedSompiFromKas} from './deployQuote.js';
import {holdingKas} from './explorerResponse.js';
import {uint64} from './exactUint.js';
import {hopAwareFunding,FUNDED,EMPTY,UNVERIFIED} from './covenantFunding.js';

function decimalSompi(value) {
  return lockedSompiFromKas(typeof value === 'number' ? legacyKasDecimal(value) : value);
}

// Published page metadata may point at a successor address. Its address
// balance alone cannot establish that its output belongs to this covenant.
export function previewFunding({cov,live,kitKas,alternate=false}) {
  const fresh = live?.status === 'ok' ? uint64(live.sompi) : null;
  if (alternate && fresh !== null) {
    return {state:UNVERIFIED, label:'Published address balance', amount:holdingKas(fresh)};
  }
  if (fresh !== null) {
    return {state:fresh > 0n ? FUNDED : EMPTY, label:'Address balance', amount:holdingKas(fresh)};
  }
  // The shared resolver may use a kit figure for discovery. The preview
  // only compares an indexed amount with the original indexed funding state.
  const {state} = hopAwareFunding({cov});
  const indexed = decimalSompi(cov?.current_balance_kas);
  if (!alternate && ((state===FUNDED && indexed>0n) || (state===EMPTY && indexed===0n))) {
    return {state, label:'Indexed balance', amount:holdingKas(indexed)};
  }
  if (alternate || kitKas > 0) return {state:UNVERIFIED, label:'Current balance', amount:null};
  return {state:UNVERIFIED, label:'Value at deploy', amount:holdingKas(decimalSompi(cov?.amount_kaspa))};
}
