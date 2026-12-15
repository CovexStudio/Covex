import { Navigate, useLocation, useParams } from 'react-router-dom';
import { shareRedirectTarget } from '../lib/platform/siteRoute.js';

// The address of a shared event: /covenant/e/<id> (and /covenant/e/<id>/<covenant id>). Link previews
// on X and Telegram read it from the server; a person who opens it lands on the event page, at the
// top (RouteMeta resets the scroll on every navigation), with the page and route values the link carried.
export default function EventShareRedirect() {
  const { id = '', covenantId = '' } = useParams();
  const { search } = useLocation();
  return <Navigate to={shareRedirectTarget(id, covenantId, search)} replace />;
}
