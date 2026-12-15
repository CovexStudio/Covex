import { inspectRedeem } from './script.js';
import { replay } from './guest.js';
import { WINNER_BLACK, WINNER_DRAW, WINNER_WHITE } from './engine.js';

export class ClaimRefused extends Error {
  constructor(message) {
    super(message);
    this.name = 'ClaimRefused';
    this.failClosed = true;
  }
}

/**
 * Winner-only claim. Never a 2-of-2, never a server key, never a hashlock.
 * Without a Groth16 proof that verifies against the baked VK, this throws
 * and does not return a transaction to sign.
 */
export function buildWinnerClaim({
  match,
  log,
  proof,
  callerAddr,
}) {
  if (!match?.p1 || !match?.p2) {
    throw new ClaimRefused('Not seated. Both keys must be baked before claim.');
  }
  if (match.network && !String(match.network).toLowerCase().startsWith('mainnet')) {
    throw new ClaimRefused('Kaspa only.');
  }
  const judged = replay({
    log,
    whiteAddr: match.white,
    blackAddr: match.black,
    initialClockMs: match.initialClockMs,
    incrementMs: match.incrementMs,
    p1: match.p1,
    p2: match.p2,
    stakeSompi: match.stakeSompi,
    potId: match.potId,
  });
  if (judged.publicInputs.pot_id !== match.potId) {
    throw new ClaimRefused('Proof for the wrong match is rejected.');
  }
  if (judged.winner === WINNER_DRAW) {
    throw new ClaimRefused('Draw: 50/50 is the timeout return path. Nobody can take the full locked amount.');
  }
  const winnerAddr = judged.winner === WINNER_WHITE ? match.white : match.black;
  const winnerKey = judged.winner === WINNER_WHITE
    ? (match.whiteKey || match.p1)
    : (match.blackKey || match.p2);
  if (String(callerAddr || '').toLowerCase() !== String(winnerAddr).toLowerCase()) {
    throw new ClaimRefused('Claim is shown only to the winner.');
  }
  if (winnerKey !== match.p1 && winnerKey !== match.p2) {
    throw new ClaimRefused('Winner key is not a baked seat.');
  }
  if (match.redeemHex) {
    const info = inspectRedeem(match.redeemHex);
    if (info.winnerHasCheckSig) {
      throw new ClaimRefused('Win branch must not require a second signature.');
    }
    if (!info.winnerUnsatisfiable && !proof?.groth16) {
      throw new ClaimRefused('Win branch is not Groth16-live and is not fail-closed.');
    }
  }
  if (!proof || !proof.groth16 || !proof.verified) {
    throw new ClaimRefused(
      'Claim stays unsigned. No Groth16 proof of this match verifies against the baked key. The loser does not sign. Fail closed.',
    );
  }
  if (proof.publicInputs?.pot_id && proof.publicInputs.pot_id !== match.potId) {
    throw new ClaimRefused('Proof for the wrong match is rejected.');
  }
  if (proof.publicInputs?.winner_code != null && proof.publicInputs.winner_code !== judged.winner) {
    throw new ClaimRefused('Proof names the other player as winner.');
  }
  // No constructed proof artifact is on file. A caller flag, an empty buffer,
  // a dummy, or any hex stays unsigned. This function does not return a spend.
  throw new ClaimRefused(
    'Claim stays unsigned. No constructed Groth16 proof is on file. An empty or dummy proof is refused.',
  );
}

export function claimPanel(match, judged, callerAddr) {
  if (!judged) return { visible: false };
  const winnerAddr = judged.winner === WINNER_WHITE ? match.white
    : judged.winner === WINNER_BLACK ? match.black
      : null;
  const isDraw = judged.winner === WINNER_DRAW;
  const isWinner = callerAddr && winnerAddr && String(callerAddr).toLowerCase() === String(winnerAddr).toLowerCase();
  return {
    visible: isDraw || isWinner,
    isDraw,
    paid: isDraw ? '50/50 refund (timeout path)' : winnerAddr,
    amountSompi: isDraw ? match.stakeSompi : match.stakeSompi * 2,
    feeSompi: 0,
    loserSignature: 'not required',
    branch: isDraw ? 'timeout' : 'winner',
  };
}
