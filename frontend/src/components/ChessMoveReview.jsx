import { useLayoutEffect, useRef } from 'react';
import { sompiText } from '../lib/coinMerge.js';
import './ChessTimeoutReview.css';

export default function ChessMoveReview({ request }) {
  const box = useRef(null);
  const { row, address, label, quote, payout, finish } = request;
  const coin = row.current_coin;
  useLayoutEffect(() => {
    const node = box.current;
    try { node.showModal(); } catch { finish(false); }
    return () => node.close?.();
  }, [finish]);
  return (
    <dialog ref={box} className="chg-timeout-review" aria-labelledby="chg-move-title"
      onCancel={e => { e.preventDefault(); finish(false); }}>
      <section>
        <p>Chess on Kaspa mainnet</p>
        <h2 id="chg-move-title">{label}</h2>
        <dl>
          <div><dt>{payout ? 'Game value' : 'Game value kept locked'}</dt><dd>{sompiText(coin.value_sompi)} KAS</dd></div>
          {payout && quote.awards.map(award => <div key={award.to}><dt>{award.to === 'white' ? 'White' : 'Black'} receives</dt><dd>{sompiText(award.sompi)} KAS</dd></div>)}
          {payout && !quote.wallet && <div><dt>{quote.vault ? 'Event vault' : 'Creator fee kept locked'}</dt><dd>{sompiText(quote.retained)} KAS</dd></div>}
          <div><dt>{payout && !quote.wallet ? 'Network fee from game' : 'Your network fee now'}</dt><dd>{sompiText(quote.fee)} KAS</dd></div>
          {quote.nextFee && <div><dt>Next check, estimated fee</dt><dd>{sompiText(quote.nextFee)} KAS</dd></div>}
        </dl>
        {quote.nextFee && <p>After confirmation, reopen this board and choose Finish the move. Anyone can pay for the next check with a separate approval. {quote.more && 'Castling requires a further check.'}</p>}
        {payout ? <p>{quote.wallet ? 'No event fee. Your wallet pays the network fee. Signing authorizes submission.' : 'Sending distributes the game coin. No wallet signature or additional wallet funds are required.'}</p> :
          <p>Your wallet signature authorizes submission of this step only. The game continues after the node confirms its output.</p>}
        <details>
          <summary>Account and transaction details</summary>
          {address && <>Connected account<code>{address}</code></>}
          {payout && quote.awards.map(award => <div key={award.to}>{award.to} player key<code>{award.pk}</code></div>)}
          Game input<code>{coin.tx_id}:{coin.index}</code>
          Covenant ID<code>{row.covenant_id}</code>
          {quote.id && <>Proposed transaction<code>{quote.id}</code></>}
        </details>
      </section>
      <div className="chg-timeout-actions">
        <button type="button" className="cg-btn cg-btn-ghost" onClick={()=>finish(false)}>Cancel</button>
        <button type="button" className="cg-btn cg-btn-solid" onClick={()=>finish(true)}>{payout && !quote.wallet ? 'Send payout' : 'Review in wallet'}</button>
      </div>
    </dialog>
  );
}
