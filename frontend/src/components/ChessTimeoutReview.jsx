import { useLayoutEffect, useRef } from 'react';
import { sompiText } from '../lib/coinMerge.js';
import { SEAT_TIMEOUT_FEE } from '../lib/chessSeatTimeout.js';
import './ChessTimeoutReview.css';

export default function ChessTimeoutReview({request}) {
  const box = useRef(null);
  const { row, output, address, result, sequence, block, daa, finish } = request;
  const coin = row.current_coin;
  useLayoutEffect(() => {
    const dialog = box.current;
    try { dialog.showModal(); } catch { finish(false); }
    return () => dialog.close?.();
  }, [finish]);
  return (
    <dialog ref={box} className="chg-timeout-review" aria-labelledby="chg-timeout-title"
      onCancel={e => { e.preventDefault(); finish(false); }}>
      <section>
        <p>Game timeout on Kaspa mainnet</p>
        <h2 id="chg-timeout-title">{result === 'draw' ? 'Record a draw?' : `Record a win for ${result === 'white' ? 'White' : 'Black'}?`}</h2>
        <p>Anyone may submit this result after the clock expires. Sending can end the game. Payout is separate.</p>
        <dl>
          <div><dt>Game coin</dt><dd>{sompiText(coin.value_sompi)} KAS</dd></div>
          <div><dt>Network fee from game</dt><dd>−{sompiText(SEAT_TIMEOUT_FEE)} KAS</dd></div>
          <div><dt>One output, still locked</dt><dd>{sompiText(output.value_sompi)} KAS</dd></div>
        </dl>
        <p>Same game covenant. No wallet signature, wallet spend or change.</p>
        <strong>Only destination</strong><code>{output.address}</code>
        <details>
          <summary>Account and transaction details</summary>
          Connected account<code>{address}</code>
          Input<code>{coin.tx_id}:{coin.index}</code>
          Covenant ID<code>{row.covenant_id}</code>
          Output lock<code>{output.script_public_key_hex}</code>
          <p>Coin age {daa-block} DAA, Required {sequence} DAA</p>
          <p>Event fee rate and owner unchanged. No event fee is paid in this step.</p>
        </details>
      </section>
      <div className="chg-timeout-actions">
        <button type="button" className="cg-btn cg-btn-ghost" onClick={()=>finish(false)}>Cancel</button>
        <button type="button" className="cg-btn cg-btn-solid" onClick={()=>finish(true)}>Send timeout</button>
      </div>
    </dialog>
  );
}
