// Local / DEV fixture of an in-progress chess game for layout review.
// No spending. Not linked from production navigation.
import { p2shAddressFromRedeem } from '../lib/studio/deadmanScript.js';
import { ChessGameView } from '../components/ChessGamePage.jsx';
import { TOKENS } from '../components/ExploreCovenantGames.jsx';
import '../components/ExploreCovenantGames.css';
import '../components/ChessGamePage.css';
import '../sites/eventMotion.css';

const BOARD = '0402030506000004010101010001010100000000000200000000000001000000000300000900000009000a000000000000090909000909090c000b0d0e0b0a0c';
const WHITE = 'a11ce00000000000000000000000000000000000000000000000000000000001';
const BLACK = 'b0b0000000000000000000000000000000000000000000000000000000000002';
const GTX = 'c1f0000000000000000000000000000000000000000000000000000000000003';
const HASH = 'd15c000000000000000000000000000000000000000000000000000000000004';
const DAA = 602700000;

const fields = {
  board: BOARD,
  turn: 0,
  castle_rights: '01010101',
  en_passant_idx: -1,
  ply: 6,
  status: 0,
  white_player: WHITE,
  black_player: BLACK,
  white_left: 54000,
  black_left: 55800,
  last_move_daa: DAA - 80,
  fee_bps: 200,
};

const row = {
  covenant_id: 'e000000000000000000000000000000000000000000000000000000000000005',
  genesis_tx_id: GTX,
  deposit_sompi: 500000000,
  white_pk: WHITE,
  black_pk: BLACK,
  status: 'active',
  state: { member: 'router', fields },
  current_coin: {
    address: p2shAddressFromRedeem(Uint8Array.of(0)),
    tx_id: 'f000000000000000000000000000000000000000000000000000000000000006',
    index: 0,
    value_sompi: 1000000000,
    redeem_hex: '00',
  },
};

export default function ChessPlayFixturePage() {
  const data = {
    row,
    daa: DAA,
    table: { clock_initial_daa: 6000, fee: { default_bps: 200 }, title: '10 minutes' },
    error: '',
    loading: false,
  };
  return (
    <main className="sg-page chg-page chg-hall" style={TOKENS} data-chess-fixture="1">
      <p className="cg-fine" style={{ padding: '4px 16px', margin: 0 }}>Fixture. Nothing here spends.</p>
      <ChessGameView hash={HASH} gtx={GTX} data={data} />
    </main>
  );
}
