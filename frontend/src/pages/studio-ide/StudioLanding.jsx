import { lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import WalletButton from '../../components/WalletButton';
import CovexLogo from '../../components/CovexLogo';
import { listMine } from '../../lib/platform/myCovenants.js';
import { listDrafts } from '../../lib/platform/studioDrafts.js';
import IdeNotice, { useIdeOpen } from './IdeNotice.jsx';
import IdePicker, { pickerRows } from './IdePicker.jsx';
import './ide.css';
import './ideCraft.css';
import './ideHeader.css';
import './idePhoneFix.css';
import './ideStart.css';

const Editor = lazy(() => import('../LogicStudio.jsx'));

export default function StudioLanding() {
  useIdeOpen();
  const [params] = useSearchParams();
  const newest = !params.has('pick') && !params.has('project') && !params.has('view') && pickerRows(listMine(), listDrafts())[0];
  if (newest) return <Navigate to={`/studio/w/${newest.id}`} replace />;
  return createPortal(
    <div className="ide-root ide-picker-root" data-testid="studio-ide">
      <header className="ide-top">
        <Link to="/" className="ide-logo" aria-label="Covex home"><CovexLogo size={26} /></Link>
        <span className="ide-studio is-static">Studio</span>
        <span className="ide-grow" />
        <div className="ide-wallet"><WalletButton /></div>
      </header>
      <IdeNotice />
      <main className="ide-picker-stage">
        <Suspense fallback={<div role="status">Opening Studio…</div>}>
          <Editor explorer={<IdePicker />}/>
        </Suspense>
      </main>
    </div>,
    document.body,
  );
}
