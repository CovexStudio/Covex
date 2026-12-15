// ProjectSite.jsx: retired (owner t227u to t231u). An event is never a free standing site. Old
// /studio/p/:key links go to the event page Covex assigns, /studio/c/<event id>.
import { Navigate, useParams } from 'react-router-dom';
import { isEventId, eventPath } from '../lib/platform/creatorEvents.js';

export default function ProjectSite() {
  const { key } = useParams();
  return <Navigate to={isEventId(key) ? eventPath(key) : '/'} replace />;
}
