// grokbot3 CC-13 (owner t86u, t87u): covenant funding takes ONE wallet coin, so a wallet whose KAS is
// split across several smaller coins could not create, open or join even with plenty of balance.
// When no single coin is big enough but the coins together are, ask Covex Wallet for one plain
// transfer to the player's own address (network fee only), which leaves one coin of the size needed.
// Nothing here signs or spends by itself: the wallet shows the transfer and the player approves it.

export const MERGE_MARGIN_SOMPI = 10000000n; // 0.1 KAS headroom: the funding change stays above the KIP-9 storage mass floor instead of folding into the fee

export function sumSompi(coins) {
  return (coins || []).reduce((s, c) => s + BigInt(c?.amount ?? 0), 0n);
}

export function sompiText(v) {
  const n = BigInt(v);
  const w = n / 100000000n;
  const f = (n % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  return f ? `${w}.${f}` : `${w}`;
}

/** What to do when no single coin covers `need`: 'merge' (coins together cover it) or 'short'. */
export function mergePlan(coins, need, margin = MERGE_MARGIN_SOMPI) {
  const total = sumSompi(coins);
  const want = BigInt(need) + margin;
  const count = (coins || []).length;
  // A merge only helps with at least two coins and enough left for the transfer's own network fee.
  if (count >= 2 && total >= want + 1000000n) return { kind: 'merge', amountSompi: want, total, count };
  return { kind: 'short', total, count, need: BigInt(need) };
}

/** Always throws: after asking the wallet to combine coins, or with the plain shortfall. */
export async function mergeCoinsOrThrow(me, coins, need, { what = 'This step' } = {}) {
  const p = mergePlan(coins, need);
  if (p.kind === 'short' || typeof me?.sendPayment !== 'function' || !me?.address) {
    throw new Error(`${what} needs ${sompiText(BigInt(need))} KAS in one coin and your wallet holds ${sompiText(p.total)} KAS. Add KAS to your wallet, then press the same button again.`);
  }
  let res;
  try {
    res = await me.sendPayment(me.address, sompiText(p.amountSompi), { purpose: 'combine-coins' });
  } catch (e) {
    res = { success: false, error: String(e?.message || e) };
  }
  if (!res?.success) {
    throw new Error(`Your KAS is spread over ${p.count} smaller coins. Combining them was not approved (${String(res?.error || 'declined')}). ${what} needs one coin of at least ${sompiText(BigInt(need))} KAS.`);
  }
  throw new Error(`Your KAS was spread over ${p.count} smaller coins, so your wallet sent ${sompiText(p.amountSompi)} KAS to your own address as one coin (only the network fee left your wallet). Wait about 10 seconds for it to confirm, then press the same button again.`);
}
