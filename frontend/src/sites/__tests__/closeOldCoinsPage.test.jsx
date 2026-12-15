// Closing old coins (owner t253u): a finished guess pool shows its Pay step with no receipt in this
// browser, and a finished price event with no receipt shows the owner fee withdraw for its creator.
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const OWNER_ADDR = vi.hoisted(() => ({ value: '' }));
vi.mock('../../components/WalletContext', () => ({ useWallet: () => ({ address: OWNER_ADDR.value, signTransactionInputs: async () => '' }) }));
vi.mock('../../lib/multiparty/kaspaAddress.js', () => ({ schnorrXonlyHexFromAddress: () => 'f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb' }));

import { EventDepositPanel } from '../../components/GamePlay.jsx';

const OWNER_BYTES = Array.from(Buffer.from('f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb', 'hex'));
const pips = {
  covenant_id: 'bc'.repeat(32), kind: 'guess_pips', redeem_hex: '00',
  current_coin: { tx_id: 'fd'.repeat(32), index: 0, value_sompi: 136000000 },
  state: { phase: 3, pool: 125, best_set: 1, best_owner: 'f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb', best_pips: 300, best_distance: 55, settled: 245 },
  ctor_values: { fee_bps: 200, stake: 100, close_daa: 607797306, attest_daa: 608661306, refund_daa: 608697306, finalize_daa: 608679306, pay_daa: 608688306, init_pool: 25, init_owner: OWNER_BYTES },
};
const price = {
  covenant_id: '49'.repeat(32), kind: 'price_event', redeem_hex: '00',
  current_coin: { tx_id: 'f9'.repeat(32), index: 0, value_sompi: 12500000 },
  state: { phase: 3, claimed: 0, n_h: 0, n_b: 0, total_h: 0, total_b: 0, prop_side: 1 },
  ctor_values: { close_daa: 603463402, finalize_daa: 603499402, refund_daa: 604327402, keep_bps: 2500, fee_bps: 200, init_owner: OWNER_BYTES },
};

describe('closing old coins from the page', () => {
  it('a finished guess pool offers Pay the closest guess without any receipt', () => {
    OWNER_ADDR.value = '';
    const html = renderToStaticMarkup(<EventDepositPanel kind="guess_pips" title="Guess pool" row={pips} daa={613500000} />);
    expect(html).toMatch(/<button[^>]*>Pay the closest guess<\/button>/);
  });
  it('before pay_daa the pay step is not offered', () => {
    OWNER_ADDR.value = '';
    const html = renderToStaticMarkup(<EventDepositPanel kind="guess_pips" title="Guess pool" row={pips} daa={608688000} />);
    expect(html).not.toContain('Pay the closest guess');
  });
  it('the creator of a finished price event with no receipt sees the fee withdraw', () => {
    OWNER_ADDR.value = 'kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm';
    const html = renderToStaticMarkup(<EventDepositPanel kind="price_event" title="Price" row={price} daa={613500000} />);
    expect(html).toContain('Withdraw the creator fee');
  });
});
