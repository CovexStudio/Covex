import { describe, it, expect } from 'vitest';
import fx from './tableCoins.fixture.json';
import { openedByMe, tableContract, openingCoin } from '../tableCoins.js';
import { planInput, planOutput } from '../platform/covenantKit.js';
import { lockOf } from '../platform/manageHelpers.js';

const OPENER = 'f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb';
const body = { templates: [fx.template] };

describe('other open coins on /studio/manage (owner t273u, old chess openings)', () => {
  it('lists the unspent opening of the wallet that opened it, and nobody else sees it', () => {
    const mine = openedByMe(body, OPENER);
    expect(mine).toHaveLength(1);
    expect(mine[0].coin.value_sompi).toBe(70000000);
    expect(openedByMe(body, '11'.repeat(32))).toHaveLength(0);
    expect(openedByMe(body, '')).toHaveLength(0);
  });
  it('skips a table that somebody joined', () => {
    const t = JSON.parse(JSON.stringify(fx.template));
    t.instances.waiting[0].black_pk = '22'.repeat(32);
    expect(openedByMe({ templates: [t] }, OPENER)).toHaveLength(0);
  });
  it('builds the cancel spend from the covenant own entry with one wallet signature slot', () => {
    const [row] = openedByMe(body, OPENER);
    const contract = tableContract(fx.family_open);
    expect(Object.keys(contract.entries)[0]).toBe('cancel');
    expect(contract.entries.cancel.tag).toBe('a0893109');
    expect(row.coin.redeem_hex.includes(contract.entries.cancel.tag)).toBe(true);
    const coin = openingCoin(row, { utxoEntry: { amount: '70000000', blockDaaScore: '600000000' } });
    const input = planInput(contract, coin, 'cancel', {}, { budget: 40, signer: OPENER });
    expect(input.sig_slots).toHaveLength(1);
    expect(input.value_sompi).toBe('70000000');
    expect(input.covenant_id).toBe(row.covenant_id);
    const out = planOutput(lockOf('me', OPENER), 68000000);
    expect(out.script_public_key_hex).toBe(`20${OPENER}ac`);
  });
});
