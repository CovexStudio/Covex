// fundRoot.js (buildform stream, gap G6). Funds one root coin of a compiled contract from the
// connected wallet: the plan, the review sheet, the wallet signature, a check-only broadcast and the
// real broadcast. Shared by Deploy to Covex (coins planned to be funded at deploy) and the site editor
// (a draft whose first coin is funded when it is deployed), so there is still one way to fund.
import { verifyPlanSignatures } from '../verifyPlanSignatures.js';
import { walletSignEntries } from '../p2shSignInputs.js';
import { submitCovenantSpend } from '../submitCovenantSpend.js';
import { cleanPlan, chooseFunding, summarize, walletRequest, broadcastBody } from './txSign.js';
import { rootPlan } from './workbench.js';
import { fetchWalletCoins } from '../gamePlay.js';

/**
 * Returns { contract, txid, index, covenant_id }. Throws a plain sentence when the creator declines,
 * the wallet cannot sign, or the network does not accept the transaction.
 * `ask(summary)` shows the review sheet and resolves true or false.
 */
export async function fundRootCoin({ facts, contract, contractIndex, sompi, me, meX, wallet, ask, project = '', fetchImpl = globalThis.fetch, coinsOf = fetchWalletCoins }) {
  if (!me || !meX) throw new Error('Connect your wallet first.');
  if (wallet.canSignCovenant === false) throw new Error(String(wallet.covenantSignReason || 'This wallet cannot sign covenant coins here. Connect a wallet that can.').slice(0, 300));
  const plan = cleanPlan(rootPlan(facts, contractIndex, sompi), meX);
  const coins = await coinsOf(me, meX);
  const funding = chooseFunding(plan, coins);
  if (!(await ask(summarize(plan, funding, meX)))) throw new Error('Declined.');
  const req = walletRequest(plan, funding, meX, { project: project || contract });
  const signed = await wallet.signTransactionInputs(req.txJsonString, walletSignEntries(req.options.signInputs), { covexReview: req.options.covexReview });
  verifyPlanSignatures({ txJsonString:req.txJsonString, signInputs:req.options.signInputs, address:me, answer:signed });
  const body = broadcastBody(plan, req, signed, { walletAddress: me });
  await submitCovenantSpend({ ...body, check_only: true }, { fetchImpl, accountAddress:me });
  const { txid } = await submitCovenantSpend(body, { fetchImpl, accountAddress:me });
  return { contract, txid, index: 0, covenant_id: req.genesisId };
}

/** A stand-in root used only for the shape check before a planned coin exists. Never published. */
export const placeholderRoot = (contract) => ({ contract, txid: '0'.repeat(64), index: 0, covenant_id: '' });
