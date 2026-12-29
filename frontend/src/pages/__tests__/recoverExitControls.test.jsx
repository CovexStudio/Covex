import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { recoveryLockFixture } from './recoveryLockFixture.js';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../components/WalletContext', () => ({
  useWallet: () => ({ address:'', isDevMode:false }),
}));
const { ClaimFlow } = await import('../Recover.jsx');
const tx = 'ab'.repeat(32);
const kit = {tx_id:tx,network:'mainnet',address:'fixture',redeem_script_hex:'51'};
const render = (kind,initialBranch) => renderToStaticMarkup(
  <MemoryRouter><ClaimFlow kit={{...kit,redeem_kind:kind}} initialBranch={initialBranch} utxos={[]} /></MemoryRouter>);

it.each([
  ['conditional_pool','claim','data-pool-claim'],
  ['conditional_pool','concede','data-pool-claim'],
  ['parimutuel_bid','settle','data-pari-settle'],
])('offers only path selection and exit information for closed %s %s', (kind,branch,attribute) => {
  const html = render(kind,branch);
  expect(html).toContain(attribute+'="closed"');
  expect(html).toContain('Return this ticket after it ages');
  expect(html).toContain('/tools/cold-recovery/');
  expect(html).not.toMatch(/<(?:input|textarea|select)\b|Sign &amp; (?:broadcast|export)/);
  const refund = render(kind,'refund');
  expect(refund).not.toContain(attribute+'="closed"');
  expect(refund).toContain('Sequence (CSV relative-locktime operand)');
  expect(refund).toContain('Sign &amp; export');
});

describe('recovery of one exact payment', () => {
  const lock = recoveryLockFixture(kit.redeem_script_hex);
  const target = {...kit, address:lock.address, tx_id:tx+':7', redeem_kind:'singlesig'};
  const output = index => ({txid:tx,index,scriptHex:lock.scriptHex,amountSompi:String(100000000+index)});
  const show = (rows, override = {}) => renderToStaticMarkup(
    <MemoryRouter><ClaimFlow kit={{...target,...override}} utxos={rows} /></MemoryRouter>);

  it('pins the exact output even when another coin paid the same address first', () => {
    for (const rows of [[output(0),output(7)],[output(7),output(0)]]) {
      const html = show(rows);
      expect(html).toContain('data-recovery-outpoint="'+tx+':7"');
      expect(html).toContain('100000007 sompi');
      expect(html).not.toContain('the first, shown above');
    }
    expect(show([output(7)],{tx_id:tx,outpoint_index:7})).toContain('data-recovery-outpoint="'+tx+':7"');
  });

  it('requires a deliberate choice for another coin, even when it is the only one', () => {
    for (const rows of [[output(0)], [output(0),output(1)]]) {
      const html = show(rows);
      expect(html).not.toContain('data-recovery-outpoint=');
      expect(html).toContain('Choose a payment');
      expect(html).toContain('recorded output');
    }
    expect(show([output(7)],{tx_id:null})).not.toContain('data-recovery-outpoint=');
  });

  it('rejects scriptless, conflicting, stale, duplicate, unsafe and unsupported observations', () => {
    for (const row of [{scriptHex:''},{scriptHex:'51'},{amountSompi:9007199254740992},{amountSompi:'0'},
      {amountSompi:'18446744073709551616'},{address:'other'},{pending:true},{reorged:true},{is_accepted:false},
      {index:4294967296},{isCoinbase:true},{covenantId:tx}]) {
      const html = show([{...output(7),...row}]);
      expect(html).not.toContain('data-recovery-outpoint=');
      expect(html).not.toContain('<select');
    }
    for (const patch of [{address:'kaspa:qrmain'}, {redeem_script_hex:'52'}, {tx_id:tx+':07'},
      {outpoint_index:0},{amount_sompi:'9999'}]) {
      expect(show([output(7)],patch)).not.toContain('data-recovery-outpoint=');
    }
    expect(show([output(7),output(7)])).not.toContain('data-recovery-outpoint=');
  });
});
