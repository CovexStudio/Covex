import { lazy, Suspense, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import WalletButton from '../../components/WalletButton';
import CovexLogo from '../../components/CovexLogo';
import IdeNotice, { useIdeOpen } from './IdeNotice.jsx';
import IdePicker from './IdePicker.jsx';
import { useWallet } from '../../components/WalletContext';
import './ide.css';
import './ideCraft.css';
import './ideHeader.css';
import './idePhoneFix.css';
import './ideStart.css';

const SourceDesk = lazy(() => import('../SourceDesk.jsx'));
const DraftFunding = lazy(() => import('./StudioIDE.jsx').then(m => ({ default: m.DraftFunding })));

export default function StudioLanding({build = false}) {
  useIdeOpen();
  const [params] = useSearchParams();
  const {hash, search} = useLocation();
  const { address, appNetwork, networkMismatch } = useWallet();
  const navigate = useNavigate();
  useEffect(() => {
    // Restore only an interrupted transition, never supersede a deep link.
    if (!address || search || hash || appNetwork !== 'mainnet' || networkMismatch) return;
    let active = true;
    import('../../lib/genesisWorkspace.js').then(({ interruptedHandoff }) => {
      if (!active) return;
      const path = interruptedHandoff({ address, appNetwork, networkMismatch });
      if (path) navigate(path, { replace:true });
    }).catch(() => { /* Keep the picker available if restoration is offline. */ });
    return () => { active = false; };
  }, [address, appNetwork, networkMismatch, search, hash, navigate]);
  if (!build && (params.get('editor') === 'source' || params.has('file'))) {
    return <Navigate replace to={{pathname:'/build',search:params.toString(),hash}}/>;
  }
  if (!build && (params.has('project') || params.has('view') || params.has('start'))) {
    return <Navigate replace to={{pathname:'/design',search:params.toString(),hash}}/>;
  }

  return createPortal(
    <div className={build ? "ide-root ide-picker-root ide-build" : "ide-root ide-picker-root"} data-testid="studio-ide">
      <header className="ide-top">
        <Link to="/" className="ide-logo" aria-label="Covex home"><CovexLogo size={26} /></Link>
        {build ? <h1 className="bd-heading">Build<span> a <strong>covenant</strong></span></h1> : <>
          <span className="ide-studio is-static">Studio</span>
          <Link className="workspace-switch" to="/build">Build</Link>
        </>}
        <span className="ide-grow" />
        <div className="ide-wallet"><WalletButton /></div>
      </header>
      <IdeNotice />
      <div className="ide-picker-stage">
        <Suspense fallback={<div role="status">Opening workspace…</div>}>
          {build && params.has('draft') ? <DraftFunding/> : build ? <SourceDesk id={params.get('file')}/> : <IdePicker/>}
        </Suspense>
      </div>
    </div>,
    document.body,
  );
}
