import { describe, expect, it, vi } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { deadmanRedeemHex } from './studio/deadmanScript.js';
import { nextSwitchAddress } from './studio/makers.js';
import { renewSwitchFromBoard, spendSwitchFromBoard, xonlyToAddress } from './switchPage.js';
import { boundedPageRead, p2shScript, verifiedPageCoins } from './pageOutpoint.js';
import { confirmedFollow, pageSourceFor, recheckPageCoin, reviewRenewal } from './pageOutpointReview.js';

const pub = () => bytesToHex(schnorr.getPublicKey(schnorr.utils.randomPrivateKey()));
const owner = pub();
const heir = pub();
const other = pub();
const lock = (key, height, id) => ({
  tx_id: id.repeat(64), outpoint_index: 0, network: 'mainnet',
  redeem_script_hex: deadmanRedeemHex(key, heir, height),
  redeem_kind: 'deadman:' + height,
  address: nextSwitchAddress(key, heir, height),
});
const page = { ...lock(owner, 501000000, 'a'), outpoint_index: 3 };
const next = lock(owner, 503000000, 'b');
const hop = { hop: 1, index: 0, txId: next.tx_id, address: next.address, amountSompi: 99990000n };
const base = { page, txid: page.tx_id, reference: page.tx_id, branch: 'owner', signerXonly: owner };

describe('Independent live page output review', () => {
  it('pins ID, output number and script to the intended lock, including nonzero funding positions', () => {
    expect(pageSourceFor(base)).toMatchObject({ txid: page.tx_id, index: 3, address: page.address });
    for (const change of [
      { reference: page.tx_id + ':0' }, { signerXonly: other }, { branch: 'heir' }, { txid: next.tx_id },
      { txid: next.tx_id, linked: next, reference: next.tx_id + ':3' },
      { page: { ...page, address: next.address } }, { suppliedRedeem: next.redeem_script_hex },
      { page: { ...page, p2sh_address: next.address } }, { page: { ...page, network: 'testnet-10' } },
    ]) expect(() => pageSourceFor({ ...base, ...change })).toThrow();
    expect(pageSourceFor({ ...base, branch: 'heir', signerXonly: heir }).index).toBe(3);
  });

  it('requires the successor’s own script and owner continuity for an inferred switch renewal', () => {
    const followed = confirmedFollow(page, next, hop);
    expect(followed).toMatchObject({ current_balance_sompi: '99990000', redeem_script_hex: next.redeem_script_hex });
    const target = { ...base, followed, reference: next.tx_id, txid: next.tx_id };
    expect(pageSourceFor(target).program.params.lockDaa).toBe(503000000);
    for (const redeem_script_hex of ['', page.redeem_script_hex]) {
      const bad = { ...next, redeem_script_hex };
      expect(confirmedFollow(page, bad, hop)).toBeNull();
      expect(() => pageSourceFor({ ...target, followed: bad })).toThrow();
    }
    const unrelated = lock(other, 503000000, 'b');
    expect(confirmedFollow(page, unrelated, { ...hop, address: unrelated.address })).toBeNull();
    expect(confirmedFollow(page, next, { ...hop, index: 1 })).toBeNull();
  });

  it('routes renewal and withdrawal through the exact shared review and refuses changed renewal terms', async () => {
    const requestSpend = vi.fn();
    const payer = xonlyToAddress(owner);
    const pageTx = page.tx_id + ':3';
    await renewSwitchFromBoard({ payer, pageTx, requestSpend, tipDaa: 502000000,
      form: { mode: 'daa', daa: '503000000', heir: xonlyToAddress(heir) } });
    const [data] = requestSpend.mock.calls[0];
    const source = pageSourceFor(base);
    expect(data).toMatchObject({ deployTxId: pageTx, branch: 'owner', destination: next.address });
    expect(reviewRenewal(data, source, owner)).toMatchObject({ lockDaa: 503000000, heir });
    for (const change of [{ nextKind: page.redeem_kind }, { destination: page.address }, { branch: 'heir' },
      { nextRedeemHex: page.redeem_script_hex }, { nextRedeemHex: '' }]) {
      expect(() => reviewRenewal({ ...data, ...change }, source, owner)).toThrow();
    }
    await spendSwitchFromBoard({ payer, pageTx, requestSpend, branch: 'owner' });
    expect(requestSpend).toHaveBeenLastCalledWith({ deployTxId: pageTx, destination: payer, branch: 'owner' });
    await expect(spendSwitchFromBoard({ payer, pageTx, requestSpend, branch: 'wrong' })).rejects.toThrow();
    expect(requestSpend).toHaveBeenCalledTimes(2);
  });

  it('aborts on disappeared, duplicated, stale, incompatible or changed amounts before submission', () => {
    const row = { txid: page.tx_id, index: 3, amountSompi: '9007199254740993', scriptHex: p2shScript(page.address) };
    const [selected] = verifiedPageCoins([row], page.address);
    expect(selected.amountSompi).toBe(9007199254740993n);
    expect(() => verifiedPageCoins([row, row], page.address)).toThrow();
    for (const change of [{ scriptHex: '' }, { amountSompi: Number(row.amountSompi) }, { isCoinbase: true },
      { txid: 'bad' }, { pending: true }, { index: false }, { index: null }, { covenantId: next.tx_id }]) {
      expect(() => verifiedPageCoins([{ ...row, ...change }], page.address)).toThrow();
    }
    expect(() => recheckPageCoin([], selected)).toThrow();
    expect(() => recheckPageCoin([{ ...selected, amountSompi: selected.amountSompi - 1n }], selected)).toThrow();
    expect(() => recheckPageCoin([selected], selected)).not.toThrow();
  });

  it('a stale coin read cannot resume a cancelled or suspended request', async () => {
    const controller = new AbortController();
    const ask = boundedPageRead(() => new Promise(() => {}), controller.signal);
    controller.abort();
    await expect(ask).rejects.toThrow(/cancelled/);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
    try {
      await expect(boundedPageRead(() => { clock.mockReturnValue(11000); return []; })).rejects.toThrow(/expired/);
    } finally { clock.mockRestore(); }
  });
});

describe('same transaction page and current lock', () => {
  const sibling = { ...next, tx_id:page.tx_id, outpoint_index:7 };
  const siblingRequest = { ...base, linked:sibling };

  it('requires an exact reference when records sharing a hash identify different outputs', () => {
    expect(() => pageSourceFor(siblingRequest)).toThrow();
    expect(() => pageSourceFor({ ...siblingRequest, reference:page.tx_id+':07' })).toThrow();
    expect(() => pageSourceFor({ ...siblingRequest, reference:next.tx_id })).toThrow();
    expect(pageSourceFor({ ...siblingRequest, reference:page.tx_id+':3' }))
      .toMatchObject({index:3, address:page.address, redeemHex:page.redeem_script_hex});
    expect(pageSourceFor({ ...siblingRequest, reference:page.tx_id+':7' }))
      .toMatchObject({index:7, address:next.address, redeemHex:next.redeem_script_hex});
  });

  it('never infers an unqualified nonzero alias from an explicit sibling or a malformed current lock', () => {
    const explicit = { ...page, tx_id:page.tx_id+':3' };
    expect(() => pageSourceFor({ ...base, page:explicit })).toThrow();
    expect(pageSourceFor({ ...base, page:explicit, reference:explicit.tx_id }).index).toBe(3);
    expect(() => pageSourceFor({ ...base, linked:{...sibling,tx_id:page.tx_id+':07'} })).toThrow();
  });

  it('rejects a conflicting follow while preserving consistent records for the same coin', () => {
    const exact = { ...base, reference:page.tx_id+':3' };
    expect(() => pageSourceFor({ ...exact, followed:{ ...sibling, outpoint_index:3 } })).toThrow();
    expect(pageSourceFor({ ...exact, followed:{ ...page, amount_sompi:'17' } }))
      .toMatchObject({index:3, amountSompi:17n});
    expect(() => pageSourceFor({ ...exact, page:{ ...page,amount_sompi:'19' },
      followed:{ ...page, amount_sompi:'17' } })).toThrow();
  });
});
