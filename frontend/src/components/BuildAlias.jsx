import { Navigate, useLocation } from 'react-router-dom';

// The nav calls this page Build, so /build has to open it. The editor lives at /sandbox.
// The query (step, rule, s, kind) and the hash travel with the redirect, so a deep link
// such as /build?step=fund lands on the same step.
export default function BuildAlias() {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: '/sandbox', search, hash }} replace />;
}
