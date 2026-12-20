import { Navigate, useLocation } from 'react-router-dom';

export default function BuildAlias() {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: '/build', search, hash }} replace />;
}
