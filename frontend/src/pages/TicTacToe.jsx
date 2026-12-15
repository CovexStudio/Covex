import {
  TttHallProvider,
  TttHallChrome,
  TttHallBoard,
  TttHallLobby,
  TttHallClaim,
  TttHallMoves,
} from '../components/TicTacToeHall.jsx';

const SENTENCE = 'Two equal sides. Three in a row. The script pays the side that wins under the rules. 2% fee.';

function TttHallPage() {
  return (
    <div className="cvx-ttt-site pb-16">
      <section className="cvx-cover-stage" data-studio-block="cover-stage">
        <img src="/event-photos/ttt-cover.jpg" alt="" className="cvx-cover-stage-photo" />
        <div className="cvx-cover-stage-veil" aria-hidden="true" />
        <div className="cvx-cover-stage-copy">
          <p className="cvx-cover-stage-kicker">Two sides</p>
          <h1 className="cvx-cover-stage-title">Tic-tac-<span className="text-kaspa-green light:text-teal-700">toe</span></h1>
          <p className="cvx-cover-stage-lead">{SENTENCE}</p>
        </div>
      </section>
      <div className="mx-auto grid w-full max-w-6xl gap-6 px-4 py-8 lg:grid-cols-[minmax(0,1.15fr)_minmax(17rem,22rem)]">
        <div className="order-2 min-w-0 lg:order-1">
          <TttHallBoard />
        </div>
        <div className="order-1 space-y-6 lg:order-2">
          <TttHallLobby />
          <TttHallClaim />
          <TttHallMoves />
        </div>
      </div>
    </div>
  );
}

export default function TicTacToe() {
  return (
    <TttHallProvider>
      <TttHallChrome />
      <TttHallPage />
    </TttHallProvider>
  );
}
