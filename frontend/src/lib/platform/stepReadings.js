import { getInstancesFull } from './api.js';
import { readChainTip } from '../composer/nowDaa.js';
import { instanceAmount } from './eventCoins.js';
import { safeUint } from '../exactUint.js';
import { p2shSpkHex, redeemFor } from './codec.js';
import { dueSteps } from './keeper.js';

const incomplete = () => new Error('Current outputs are incomplete. Refresh the event before running a step.');

/** Use only the node observation for this outpoint, value and script. Older
 * servers and cached rows can still be displayed as historical information. */
export function observedStepCoins(project, response) {
  const relevant = new Set((project.record.steps || []).map(s => s.contract));
  if (response?.project !== project.id || response.node_read === false || response.truncated ||
      !Array.isArray(response.instances)) throw incomplete();
  const daa = new Map(), rows = [];
  for (const coin of response.instances) {
    if (!relevant.has(coin?.contract)) continue;
    if (coin.unspent_from || typeof coin.unspent !== 'boolean') throw incomplete();
    if (!coin.unspent) continue;
    const obs = coin.observation;
    const amount = instanceAmount(coin);
    const index = safeUint(coin.index);
    const score = safeUint(obs?.block_daa_score);
    const key = coin.txid + ':' + index;
    if (!obs || !amount || !score || daa.has(key) || !/^[0-9a-f]{64}$/.test(coin.txid) ||
        coin.txid !== obs.txid || index == null || index > 0xffffffff || index !== obs.index) throw incomplete();
    const script = redeemFor(project.compiled?.[coin.contract], coin.state_hex);
    if (p2shSpkHex(script) !== obs.script_public_key_hex) throw incomplete();
    daa.set(key, String(score));
    rows.push({ ...coin, index, value: String(amount) });
  }
  return { rows, daa };
}

export async function findDue(project, signal, read = getInstancesFull, readTip = readChainTip) {
  if (!project?.record?.steps?.length) return [];
  const [tip, response] = await Promise.all([readTip('mainnet', { signal }), read(project.id, { signal })]);
  signal?.throwIfAborted();
  const { rows, daa } = observedStepCoins(project, response);
  return dueSteps(project, rows, tip, daa).map(step => ({ ...step, tip }));
}

/** Re-read at the point of action. A newer tip can make a previously
 * presented step ineligible or modify an output expression. */
export function matchDue(steps, selection) {
  const matches = steps.filter(x => x.rule.label === selection.rule.label &&
    x.inst.txid === selection.inst.txid && x.inst.index === selection.inst.index &&
    x.inst.covenant_id === selection.inst.covenant_id &&
    JSON.stringify(x.plan) === JSON.stringify(selection.plan));
  if (matches.length !== 1) throw new Error('The step changed or expired. Refresh and review the current outputs.');
  return matches[0];
}
