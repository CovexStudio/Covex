import { spendPlanSighashHex } from '../redeemer/spendSighash.js';
import { COVENANT_SPK_HEX, DEPLOYER_XONLY, encodeKaspaAddress, signDigests, spendPlan, spendOpts } from '../redeemer/__tests__/walletSignerFixtures.js';

export function reviewedFixture() {
  const plan = spendPlan();
  const intent = spendOpts({
    kind: plan.kind_base, redeemHex: plan.redeem_hex, transactionId: plan.input.transaction_id,
    index: plan.input.index, branch: plan.branch, amountSompi: plan.input.amount_sompi,
  });
  const bytes = COVENANT_SPK_HEX.slice(8, -2).match(/../g).map(h => parseInt(h, 16));
  const prep = { session_id: 'fixture', success: true, spend_plan: plan, signer_xonly: DEPLOYER_XONLY,
    p2sh_address: encodeKaspaAddress('kaspa', 8, Uint8Array.from(bytes)),
    sighash: spendPlanSighashHex(plan, { ...intent, payloadHex: plan.payload_hex }) };
  const [signature] = signDigests([prep.sighash]);
  const body = { session_id: prep.session_id, signature_hex: signature.signature_hex,
    signatures: [{ ...signature, signer_xonly: DEPLOYER_XONLY }] };
  return { prep, intent, body };
}
