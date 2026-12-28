import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

// BIP340 vector 1 public key as the connected player (public test data only).
const PK1 = 'dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659';
const PK0 = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
vi.mock('../WalletContext', () => ({ useWallet: () => ({ address: 'kaspa:qtest', signTransactionInputs: async () => ({}) }) }));
vi.mock('../../lib/multiparty/kaspaAddress.js', () => ({ schnorrXonlyHexFromAddress: () => 'dff1d77f2a671c5f36183726db2341be58feae1da2deced843240f7b502ba659' }));
import { TicPlayPanel, CreateSign, GameRunMessage, EventDepositPanel } from '../GamePlay.jsx';

const row = (state) => ({ covenant_id: 'ab'.repeat(32), redeem_hex: '00', current_coin: { tx_id: 'cd'.repeat(32), index: 0, value_sompi: 200000000 }, state: { amount: 100, fee_bps: 200, join_deadline: 5000, play_deadline: 9000, turn: 1, moves: 0, winner: 0, c0: 0, c1: 0, c2: 0, c3: 0, c4: 0, c5: 0, c6: 0, c7: 0, c8: 0, x_pk: PK0, o_pk: '00'.repeat(32), ...state } });

describe('play a tic tac toe coin with the wallet', () => {
  it('shows the board from chain state with 9 labelled 44px squares', () => {
    const html = renderToStaticMarkup(<TicPlayPanel row={row({ phase: 1, o_pk: PK1, turn: 2, moves: 1, c4: 1 })} daa={1000} />);
    expect((html.match(/role="gridcell"/g) || []).length).toBe(9);
    expect(html).toContain('Square 5, X');
    expect(html).toContain('Your move');
    expect(html).toContain('Resign');
  });

  it('offers Join to a second player with no waiting note now that funding inputs are on', () => {
    const html = renderToStaticMarkup(<TicPlayPanel row={row({ phase: 0 })} daa={1000} />);
    expect(html).toContain('Join with 1 KAS');
    expect(html).not.toContain('server engine has replayed a signed join');
    expect(html).toMatch(/<button type="button" class="cg-btn cg-btn-solid cg-btn-wide">Join with 1 KAS/);
    expect(html).not.toMatch(/Covex pays/i);
  });

  it('a finished match offers the payout the script fixes, without a wallet signature', () => {
    const html = renderToStaticMarkup(<TicPlayPanel row={row({ phase: 2, winner: 3, o_pk: PK1 })} daa={1000} />);
    expect(html).toContain('Return both amounts');
    expect(html).toContain('Draw.');
  });

  it('create offers wallet signing', () => {
    const html = renderToStaticMarkup(<CreateSign kind="tic_match" gameTitle="Tic tac toe" body={{ state: {} }} stakeSompi={100000000} />);
    expect(html).toContain('Sign with your wallet');
    expect(html).not.toContain('your coin can always come back');
  });
});

describe('game submission feedback', () => {
  it('shows a copyable ID and check-only confirmation action for an uncertain send', () => {
    const id = '45'.repeat(32);
    const html = renderToStaticMarkup(<GameRunMessage runner={{ message: 'Check the transaction.', uncertainId: id }} />);
    expect(html).toContain(`title="${id}"`);
    expect(html).toContain('Check confirmation');
    expect(html).not.toMatch(/Retry Sign|>Send<|confirmed on chain|already accepted/i);
  });
  it('does not present a lookup for an ordinary failed review', () => {
    const html = renderToStaticMarkup(<GameRunMessage runner={{ message: 'Review declined.' }} />);
    expect(html).toContain('Review declined.');
    expect(html).not.toContain('Check confirmation');
  });
});

describe('legacy event observation options', () => {
  const panel = (phase, kind = 'price_event', daa = 20) => renderToStaticMarkup(
    <EventDepositPanel kind={kind} title="Sample" daa={daa}
      row={{ ...row({ phase }), ctor_values: { threshold_e8: 5000000, attest_daa: 20 } }} />,
  );
  it('keeps archive lookup and local import separate, with no pending transaction', () => {
    const html = panel(1);
    expect(html).toContain('Propose the signed price round');
    expect(html).toContain('Import a signed round');
    expect(html).toContain('Verify pasted round');
    expect(html).not.toContain('Prepare transaction');
    expect(html).not.toContain('>Send<');
  });
  it('removes import after resolution or before attestation is available', () => {
    expect(panel(3)).not.toContain('Import a signed round');
    expect(panel(1, 'guess_cent', 19)).not.toContain('Import a signed round');
    expect(panel(1, 'guess_cent', 20)).toContain('Import a signed round');
  });
});

it('keeps new entries on retired built-in routes closed and preserves the existing refund path', () => {
  const waiting = row({phase:0});
  const match={...waiting,kind:'tic_match',current_coin:{...waiting.current_coin,unspent:true}};
  const html=renderToStaticMarkup(<TicPlayPanel row={match} daa={5000} />);
  expect(html).toContain('New joins are closed');
  expect(html).not.toContain('Join with');
  expect(html).toContain('Return the amount to the creator');
  expect(html).toContain('1.975 KAS');
  for (const unspent of [undefined, null, false, 'true']) {
    const unread={...match,current_coin:{...match.current_coin,unspent}};
    const held=renderToStaticMarkup(<TicPlayPanel row={unread} daa={5000} />);
    expect(held).not.toContain('Return the amount to the creator');
  }
  for(const kind of ['price_event','pool_event','guess_cent','guess_pips']) {
    const html=renderToStaticMarkup(<EventDepositPanel kind={kind} row={{...row({phase:0}),kind,ctor_values:{close_daa:1000}}} daa={1000}/>);
    expect(html).toContain('New deposits are closed');
    expect(html).not.toMatch(/Sign the (deposit|guess)|Open for (deposits|guesses)/);
  }
});

it('shows the exact last receipt payout, including remainder and fee, and distinguishes local submissions', () => {
  const txid='ef'.repeat(32);
  const receipt={covenant_id:'ab'.repeat(32),tx_id:'cc'.repeat(32),index:1,value_sompi:50000000,
    redeem_hex:'6b08'+'00'.repeat(8)+'0864'+'00'.repeat(7)+'20'+PK0+'6c',submitted_tx_id:txid};
  const paint=()=>renderToStaticMarkup(<EventDepositPanel kind="price_event" daa={50} row={{
    ...row({phase:4,total_h:100,total_b:0,n_h:1,n_b:0,claimed:0,prop_side:-1}),
    current_coin:{tx_id:'bd'.repeat(32),index:0,value_sompi:100000003},
    receipts:[receipt],ctor_values:{threshold_e8:5000000},
  }}/>);
  const html=paint();
  expect(html).toContain('Net payout 1.47500003 KAS');
  expect(html).toContain('0.5 KAS receipt');
  expect(html).toContain('0.025 KAS network fee');
  expect(html).not.toContain('Check confirmation');
  vi.stubGlobal('localStorage',{getItem:key=>key==='covex.event.receipts.v1'?JSON.stringify([{...receipt,value_sompi:70000000}]):null});
  try {
    expect(paint()).toContain('Check confirmation');
    expect(paint()).toContain('Net payout 1.47500003 KAS');
    expect(paint()).not.toContain('0.7 KAS receipt');
    expect(paint()).toContain('title="'+txid+'"');
  } finally { vi.unstubAllGlobals(); }
});

it('describes the reveal window without promising an automatic tic match result', () => {
  const seated = { ...row({ phase: 4, o_pk: PK1 }), kind: 'tic_match' };
  const rendered = renderToStaticMarkup(<TicPlayPanel row={seated} daa={8000} entryClosed />);
  expect(rendered).toContain('6,000 DAA');
  expect(rendered).toContain('Forfeit after the reveal window');
  expect(rendered).not.toMatch(/automatic|Forfeit now/);
});
