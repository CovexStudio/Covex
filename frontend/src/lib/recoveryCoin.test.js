import { describe, expect, it, vi } from 'vitest';
import { recoveryLockFixture } from '../pages/__tests__/recoveryLockFixture.js';
import { recoveryCoins, recheckRecoveryCoin, recoveryKitIdentityValid } from './recoveryCoin.js';

const txid='ab'.repeat(32);
const redeem='51';
const { address,scriptHex }=recoveryLockFixture(redeem);
const kit={address,redeem_script_hex:redeem,network:'mainnet',tx_id:txid,outpoint_index:7};
const pay={txid,index:7,amountSompi:'9007199254740993',scriptHex};
const sibling={...pay,index:0,amountSompi:'9007199254740992'};

describe('recovery payment binding', () => {
  it('distinguishes a one-sompi change past the safe integer range, a replacement and a reordered list', async () => {
    const {selected}=recoveryCoins(kit,[sibling,pay]);
    expect(selected.amountSompi).toBe(9007199254740993n);
    const recheck=rows=>recheckRecoveryCoin(kit,selected,async()=>rows);
    expect((await recheck([pay,sibling])).id).toBe(txid+':7');
    for (const rows of [[sibling],[],[pay,pay],[{...pay,scriptHex:'51'}],
      [{...pay,amountSompi:sibling.amountSompi}], [{...pay,pending:true}]]) {
      await expect(recheck(rows)).rejects.toThrow();
    }
  });

  it('never defaults back to the original after deliberate selection of a now-missing additional payment', () => {
    const choice=recoveryCoins(kit,[sibling,pay]).coins[0].binding;
    expect(recoveryCoins(kit,[pay,sibling],choice).selected.id).toBe(txid+':0');
    expect(recoveryCoins(kit,[pay],choice).selected).toBeNull();
    expect(recoveryCoins(kit,[pay,{...sibling,amountSompi:5}],choice).selected).toBeNull();
    const standalone={...kit,tx_id:null,outpoint_index:undefined};
    const manual=recoveryCoins(standalone,[sibling]);
    expect(manual.selected).toBeNull();
    expect(recoveryCoins(standalone,[sibling],manual.coins[0].binding).selected.id).toBe(txid+':0');
  });

  it('stops a late read before it can continue an expired or cancelled review', async () => {
    const controller=new AbortController();
    const pending=Promise.withResolvers();
    const read=vi.fn(()=>pending.promise);
    const next=vi.fn();
    const approval=recheckRecoveryCoin(kit,recoveryCoins(kit,[pay]).selected,read,controller.signal).then(next);
    await Promise.resolve();
    expect(read).toHaveBeenCalledOnce();
    controller.abort();
    pending.resolve([pay]);
    await expect(approval).rejects.toThrow();
    expect(next).not.toHaveBeenCalled();
    expect(read.mock.calls[0][0].aborted).toBe(true);
  });

  it('never accepts scriptless multisig observations or a different funding identity', () => {
    const program='51'+'20'+'2a'.repeat(32)+'51ae';
    const lock=recoveryLockFixture(program);
    const multisig={...kit,address:lock.address,redeem_script_hex:program};
    expect(()=>recoveryCoins(multisig,[{...pay,scriptHex:undefined}])).toThrow();
    expect(()=>recoveryCoins(multisig,[pay])).toThrow();
    expect(()=>recoveryCoins({...kit,tx_id:txid+':7',outpoint_index:0},[pay])).toThrow();
    expect(recoveryCoins({...kit,tx_id:'cd'.repeat(32)},[pay]).selected).toBeNull();
  });
});

it('requires a choice for an old unqualified kit when the same transaction paid two outputs', () => {
  const legacy={...kit,outpoint_index:undefined};
  expect(recoveryCoins(legacy,[sibling,pay]).selected).toBeNull();
  expect(recoveryCoins({...legacy,tx_id:txid+':0'},[sibling,pay]).selected.index).toBe(0);
  expect(recoveryCoins(legacy,[sibling]).selected.index).toBe(0);
  expect(()=>recoveryCoins({...kit,network:'testnet'},[pay])).toThrow();
});

it('derives an exact total from verified outputs when a rounded balance is unavailable', async () => {
  const { recoveryHoldings } = await import('./recoveryCoin.js');
  const total = 18014398509481985n;
  expect(recoveryHoldings(kit,[sibling,pay],null)).toBe(total);
  expect(recoveryHoldings(kit,[sibling,pay],String(total))).toBe(total);
  expect(()=>recoveryHoldings(kit,[sibling,pay],String(total-1n))).toThrow();
  expect(()=>recoveryHoldings(kit,[sibling,pay],Number(total))).toThrow();
  expect(()=>recoveryHoldings(kit,[sibling,sibling],null)).toThrow();
});

it('rejects conflicting pasted references while accepting compatible legacy field names', () => {
  expect(recoveryKitIdentityValid({address})).toBe(true);
  expect(recoveryKitIdentityValid({p2sh_address:address,txid})).toBe(true);
  expect(recoveryKitIdentityValid({...kit,tx_id:txid+':7',txid})).toBe(true);
  expect(recoveryKitIdentityValid({...kit,txid:'ef'.repeat(32)})).toBe(false);
  expect(recoveryKitIdentityValid({...kit,txid:txid+':8'})).toBe(false);
  expect(recoveryKitIdentityValid({...kit,p2sh_address:'other'})).toBe(false);
});
