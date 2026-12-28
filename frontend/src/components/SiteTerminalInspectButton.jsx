import { flushSync } from 'react-dom';
import DetailsSheet from './details/DetailsSheet.jsx';

// Keep the spending terminal in its lazy route chunk. Only public, read-only
// context crosses into the shell. Never start a wallet action on inspection.
export function SiteTerminalInspectButton({ open, onClick, inline = false, record }) {
  if(open)return <button type="button" className="site-terminal-bar-close cxd-btn cxd-btn-icon"
    aria-label="Close details" aria-controls="site-terminal-sheet" aria-expanded="true"
    data-site-terminal="close" onClick={onClick}><span aria-hidden="true" className="site-terminal-x">×</span></button>;
  return <DetailsSheet icon terminal>{close=><article className="cxd-reference">
    <h3>Covenant record</h3>
    {record ? <>
      <p>Listing title <bdi>{record.name}</bdi></p>
      <dl>
        <div><dt>Public transaction</dt><dd><bdi>{record.tx || 'Unavailable'}</bdi></dd></div>
        <div><dt>Balance reading</dt><dd>{record.hasBalance ? 'Available in the terminal' : 'Unconfirmed'}</dd></div>
      </dl>
      <p>Check the script, current output and settlement history before relying on a listing. Keep your recovery kit independent of this page.</p>
    </> : <p>The covenant record is unavailable. Check the original transaction and output before relying on a reported balance.</p>}
    {onClick && <button className="cxd-terminal-link" type="button"
      aria-controls={inline ? 'covenant-terminal' : 'site-terminal-sheet'} onClick={()=>{
        // Restore the document before moving focus to its terminal.
        flushSync(close);
        onClick();
      }}>Spending rules and activity</button>}
  </article>}</DetailsSheet>;
}

export default SiteTerminalInspectButton;
