// /studio/games/:kind: the 7 kinds with a site open their site's Create step.
// Other kinds (chess) keep the Studio games page.
import { Navigate, useParams } from 'react-router-dom';
import StudioGames from '../pages/StudioGames.jsx';
import { siteKindOf } from './siteKinds.js';

export default function StudioKindRoute() {
  const { kind } = useParams();
  const k = siteKindOf(kind);
  // no built-in create step any more; the kind page only finishes coins opened before.
  if (k) return <Navigate to={`/studio/c/${k}`} replace />;
  return <StudioGames />;
}
