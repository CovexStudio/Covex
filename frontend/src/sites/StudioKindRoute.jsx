// /studio/games/:kind: the 7 kinds with a site open their site's Create step (owner t45u).
// Other kinds (chess, CC-3) keep the Studio games page.
import { Navigate, useParams } from 'react-router-dom';
import StudioGames from '../pages/StudioGames.jsx';
import { siteKindOf } from './siteKinds.js';

export default function StudioKindRoute() {
  const { kind } = useParams();
  const k = siteKindOf(kind);
  // CC-54: no built-in create step any more; the kind page only finishes coins opened before.
  if (k) return <Navigate to={`/studio/c/${k}`} replace />;
  return <StudioGames />;
}
