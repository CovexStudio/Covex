import { Link, useNavigate } from 'react-router-dom';
import CopyValue from './CopyValue.jsx';
import { explorerTxUrl, explorerAddressUrl } from '../lib/explorer.js';
import { kasText } from '../lib/claim/genesisPlan.js';
import { studioPathOf } from '../lib/platform/myCovenants.js';
import './buildDeploy.css';

export default function DeployLaunch({ name, address, txid, covenantId, scriptHash, sompi, claimed = false, saved = '', network = 'mainnet' }) {
  const navigate = useNavigate();
  const to = studioPathOf({ covenant_id: covenantId || scriptHash, txid });
  return (
    <div role="region" className="bd-launch" data-testid="deploy-done" aria-labelledby="bd-launch-title">
      <div className="bd-launch-mark" aria-hidden="true"><svg width="26" height="26" viewBox="0 0 24 24" fill="none"><path d="M5 12.5l4.5 4.5L19 7.5" stroke="#49eacb" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></svg></div>
      <p className="bd-kicker">{claimed ? 'Claimed' : 'Deployed'}</p>
      <h2 id="bd-launch-title" className="bd-launch-title">{name} is live on <span className="text-kaspa-green light:text-teal-700">Kaspa</span></h2>
      <p className="bd-lead">{sompi ? `${kasText(BigInt(sompi))} KAS is locked in it. ` : ''}Only its own rules can move that coin.</p>
      <dl className="bd-rows">
        {address ? <div className="bd-r"><dt>Address</dt><dd><CopyValue value={address} href={explorerAddressUrl(address, network)} /></dd></div> : null}
        {txid ? <div className="bd-r"><dt>Transaction</dt><dd><CopyValue value={txid} href={explorerTxUrl(txid, network)} /></dd></div> : null}
        {covenantId ? <div className="bd-r"><dt>Covenant id</dt><dd><CopyValue value={covenantId} /></dd></div> : null}
      </dl>
      {saved ? <p className="bd-note">{saved}</p> : null}
      <div className="bd-next">
        <p className="bd-next-k">What happens next</p>
        <ol className="bd-next-list">
          <li><b>Open Studio.</b> A full workspace for this covenant: files, code and a live preview against its coin.</li>
          <li><b>Build its interface.</b> Anything you want, from a blank page.</li>
          <li><b>Deploy to Covex</b> when it is ready. Until then it stays private.</li>
        </ol>
      </div>
      <div className="bd-actions">
        <button type="button" className="bd-btn bd-btn-main" onClick={() => navigate(to)} data-testid="deploy-open-studio">Open Studio</button>
        <Link className="bd-btn bd-btn-alt" to="/studio/my-covenants" data-testid="deploy-later">Later</Link>
      </div>
    </div>
  );
}
