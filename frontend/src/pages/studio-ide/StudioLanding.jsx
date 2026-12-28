import { WorkspaceDetails } from '../../components/details/WorkspaceDetails.jsx';
import { lazy, Suspense, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';

import { isLocalProject, projectLink } from '../../lib/platform/studioDraftProject.js';
import IdeNotice, { useIdeOpen } from './IdeNotice.jsx';
const IdePicker = lazy(() => import('./IdePicker.jsx'));
import { useWallet } from '../../components/WalletContext';
import './ide.css';
import './ideCraft.css';
import './ideHeader.css';
import './idePhoneFix.css';
import './ideStart.css';
import './library.css';

const Spend = lazy(() => import('../Spend.jsx'));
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
  if (!build && params.has('vprog')) {
    // Drop the retired selector and any private data on the way to the
    // article. A real editor link retains its own parameters and fragment.
    const rest = new URLSearchParams(params);
    rest.delete('vprog');
    const editor = ['new', 'import', 'pick', 'project', 'view', 'start', 'file', 'editor'].some(key => rest.has(key));
    if (editor) return <Navigate replace to={{pathname:'/studio',search:rest.toString(),hash}}/>;
    return <Navigate replace to="/roadmap#bigger-picture"/>;
  }
  if (!build && (params.get('editor') === 'source' || params.has('file'))) {
    return <Navigate replace to={{pathname:'/build',search:params.toString(),hash}}/>;
  }
  if (!build && (params.has('project') || params.has('view') || params.has('start'))) {
    return <Navigate replace to={{pathname:'/design',search:params.toString(),hash}}/>;
  }

  const spend = build && params.get('mode')==='spend';
  return createPortal(
    <div className={build ? "ide-root ide-picker-root ide-build" : "ide-root ide-picker-root"} data-testid="studio-ide">
      {spend ? <WorkspaceDetails title="Spend" fields={[]} >Review the selected output and identify the spending path. Check the recipient, change and network fee before requesting approval.</WorkspaceDetails> :
        build && params.has('draft') ? <WorkspaceDetails title="Draft funding" fields={[]}>Review the selected draft and compiled spending rules. A preview alone cannot establish that the output is funded.</WorkspaceDetails> : null}
      {build && !spend && <div className="build-title-row"><h1 className="bd-heading">
        <svg aria-hidden="true" className="w-7 h-7" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="m2 5 7 7-7 7m10 0h10"/>
        </svg>
        Build a <strong>covenant</strong>
      </h1></div>}
      {build && params.has('file') && isLocalProject(params.get('studio')) &&
        <Link className="ide-btn local-back" to={projectLink(params.get('studio'))}>Return to Studio to compare edits</Link>}
      <IdeNotice />
      <div id="workspace-main" tabIndex={-1} className="ide-picker-stage">
        <Suspense fallback={<div role="status">Opening workspace</div>}>
          {spend ? <Spend key={JSON.stringify([address,appNetwork,!!networkMismatch])}/> : build && params.has('draft') ? <DraftFunding/> : build ? <SourceDesk id={params.get('file')}/> : <IdePicker/>}
        </Suspense>
      </div>
    </div>,
    document.body,
  );
}
