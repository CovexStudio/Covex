import {
  ChessHallProvider,
  ChessHallChrome,
  ChessHallBoard,
  ChessHallLobby,
  ChessHallClaim,
  ChessHallMoves,
} from '../components/ChessHall.jsx';

const SENTENCE = 'Pick the amount and the clock. Two equal sides. The script pays the side that wins under the rules. 2% fee.';

function ChessHallPage() {
  return (
    <div className="cvx-chess-site pb-16">
      <div className="cvx-chess-atmosphere" aria-hidden="true">
        <img src="/event-photos/chess-cover.jpg" alt="" />
      </div>
      <section className="cvx-cover-stage cvx-chess-masthead" data-studio-block="cover-stage">
        <div className="cvx-cover-stage-copy">
          <p className="cvx-cover-stage-kicker">Equal sides</p>
          <h1 className="cvx-cover-stage-title"><span className="text-kaspa-green light:text-teal-700">Kaspa</span> Chess</h1>
          <p className="cvx-cover-stage-lead">{SENTENCE}</p>
        </div>
      </section>
      <div className="cvx-chess-arena">
        <div className="cvx-chess-arena-board">
          <ChessHallBoard />
        </div>
        <div className="cvx-chess-arena-side">
          <ChessHallLobby />
          <ChessHallClaim />
          <ChessHallMoves />
        </div>
      </div>
    </div>
  );
}

export default function Chess() {
  return (
    <ChessHallProvider>
      <ChessHallChrome />
      <ChessHallPage />
    </ChessHallProvider>
  );
}
