import { Link } from 'react-router-dom';
import { buildClaimPath } from '../../lib/claim/publishHandoff.js';

export default function IdeNeedSource({ tool, coin, cid, busy, err }) {
  const target = coin?.address || cid || '';
  if (busy) return <div className="ide-pad"><p className="ide-fine" role="status">Reading the covenant...</p></div>;
  return (
    <div className="ide-pad ide-need" data-testid="ide-need-source">
      <p className="ide-need-kicker">{tool}</p>
      <h3 className="ide-need-title">Studio needs this covenant's source</h3>
      <p className="ide-fine">{tool} reads the entries, arguments and state from the SilverScript source and its starting values. This browser has neither for this covenant yet.</p>
      {err ? <p className="ide-err" role="alert">{err}</p> : null}
      <ol className="ide-need-steps">
        <li><strong>Claim it in Build.</strong> Paste or load the source there. Build reads the starting values from the chain and checks that the compiled script matches this coin exactly.</li>
        <li><strong>Come back here.</strong> The covenant is then in My covenants with its source, and every Studio tool opens.</li>
      </ol>
      <div className="ide-row ide-gap-s">
        <Link className="ide-btn ide-btn-mint" to={buildClaimPath(target)}>Claim it in Build</Link>
        <Link className="ide-btn" to="/studio/my-covenants">My covenants</Link>
      </div>
      <p className="ide-fine">Signed in to Studio on another device? Sign in here with the same Covex Wallet and the source saved with your workspace loads by itself.</p>
    </div>
  );
}
