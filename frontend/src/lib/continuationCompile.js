// The 1,000 ticket draw. silverc cannot emit the continuation machine, so
// Studio compiles it here, from the same bytes the live address commits to.

import { bytesToHex } from './redeemer/covenantRedeemer.js';
import {
  openPool,
  payloadFor,
  poolAddress,
  p2shScriptHex,
  redeemBytes,
} from './pool10k.js';

export const DRAW_SOURCE = `pragma covex-continuation pool10k;

contract TicketDraw() {
    // One ticket is 10 KAS. A payment buys that many tickets and continues this lock.
    // The creator share can be taken on its own.
    // At 1,000 tickets the committed secret names one ticket and pays it 9,800 KAS.
    // After DAA score 580000000 an unfilled draw returns the newest purchase.
    entry spend() {
    }
}
`;

export function isContinuationSource(source) {
  return /^\s*pragma covex-continuation pool10k\s*;/m.test(String(source || ''));
}

/** Compile the open draw. Returns null when the source is not this covenant. */
export function compileContinuation(source) {
  if (!isContinuationSource(source)) return null;
  const pool = openPool();
  const script = redeemBytes(pool);
  const scriptHex = bytesToHex(script);
  const lock = p2shScriptHex(pool);
  return {
    success: true,
    language: 'continuation',
    contract_name: 'TicketDraw',
    script_hex: scriptHex,
    p2sh_script_hex: lock,
    payload_hex: bytesToHex(payloadFor(pool)),
    bytecode_len: script.length,
    address: poolAddress(pool),
  };
}
