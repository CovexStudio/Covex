// fundRoot.js (buildform stream, gap G6). Funds one root coin of a compiled contract from the
// connected wallet: the plan, the review sheet, the wallet signature, a check-only broadcast and the
// real broadcast. Shared by Deploy to Covex (coins planned to be funded at deploy) and the site editor
// (a draft whose first coin is funded when it is deployed), so there is still one way to fund.
import { walletSignEntries } from '../p2shSignInputs.js';
import { apiUrl } from '../apiBase.js';
import { cleanPlan, chooseFunding, summarize, walletRequest, broadcastBody } from './txSign.js';
import { rootPlan } from './workbench.js';
import { fetchWalletCoins, verdictOf } from '../gamePlay.js';

async function postBroadcast(body, fetchImpl) {
  const r = await fetchImpl(apiUrl('/covenant/broadcast'), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
  return { ok: r.ok, status: r.status, body: await r.json().catch(() => null) };
}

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
  const body = broadcastBody(plan, req, signed, { walletAddress: me });
  const check = await postBroadcast({ ...body, check_only: true }, fetchImpl);
  const v = verdictOf(check);
  if (!v.accepted) throw new Error(v.reason);
  const sent = await postBroadcast(body, fetchImpl);
  const txid = sent.body?.tx_id || sent.body?.transactionId;
  if (!sent.ok || !txid) throw new Error(sent.body?.error || 'The network did not accept the transaction.');
  return { contract, txid, index: 0, covenant_id: req.genesisId };
}

/** A stand-in root used only for the shape check before a planned coin exists. Never published. */
export const placeholderRoot = (contract) => ({ contract, txid: '0'.repeat(64), index: 0, covenant_id: '' });
