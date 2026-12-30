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
  it('shows the signed step with one explicit import and no automatic source or prepared transaction', () => {
    const html = panel(1);
    expect(html).toContain('Propose the signed price round');
    expect(html).toContain('<h3>Propose the signed price round</h3>');
    expect(html).not.toContain('>Propose the signed price round</button>');
    expect(html.match(/type="file"/g)).toHaveLength(1);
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
