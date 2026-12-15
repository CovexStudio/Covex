import { Navigate, useParams } from 'react-router-dom';
import StudioCanvas from './StudioCanvas.jsx';

function parseCovenantId(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/^0x/, '');
  const m = s.match(/[0-9a-f]{64}/);
  return m ? m[0] : '';
}

function lastCreatedId() {
  try {
    return parseCovenantId(sessionStorage.getItem('covex.lastCovenant') || '');
  } catch {
    return '';
  }
}

/** /studio is the empty canvas and the tools. /studio/:id opens that lock's Studio.
 *  /templates still redirects to Build. There is no template, recipe, or look here. */
export default function StudioWorkspace() {
  const { id } = useParams();
  const bound = parseCovenantId(id);
  if (bound) return <Navigate to={`/covenant/${bound}/studio`} replace />;
  return <StudioCanvas lastLockId={lastCreatedId()} />;
}
