import { useLocation, useNavigate } from 'react-router-dom';

// The build flow (owner directive 2026-08-13): the Sandbox is ONE SilverScript
// workspace that owns write, compile AND deploy on a single screen; the
// website/share steps stay on the per-covenant routes. The old ?phase= query
// params and the standalone deploy step are gone.
export const BUILD_STEPS = [
  { id: 'write',   n: 1, label: 'Script',  title: 'Write, compile and deploy the covenant',
    match: (loc) => loc.pathname === '/sandbox' },
  { id: 'design',  n: 2, label: 'Interface',  title: 'Design the public interface',
    match: (loc) => /^\/covenant\/[^/]+\/studio/.test(loc.pathname) },
  { id: 'share',   n: 3, label: 'Share', title: 'Preview and share',
    match: (loc) => /^\/covenant\/[^/]+(\/|$)/.test(loc.pathname) && !/\/studio$/.test(loc.pathname) },
];

// The id is the first path segment after /covenant/. Site and Share both need it.
export function covenantIdFromPath(pathname) {
  const match = /^\/covenant\/([^/]+)/.exec(String(pathname || ''));
  if (!match) return '';
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/**
 * Contract consumed by BuildStepsRail:
 *   current : the step NUMBER (1..4) or null when no step matches
 *   step    : the step object (or null) for callers that want metadata
 *   idx     : index in BUILD_STEPS or -1
 *   all     : BUILD_STEPS
 *   isDone  : (n) => true when the current flow position is past step n
 *   goTo    : (n) => Script goes to /sandbox. Site and Share move only when the
 *             URL already names a covenant.
 */
export function useBuildStep() {
  const loc = useLocation();
  const navigate = useNavigate();
  const idx = BUILD_STEPS.findIndex((s) => s.match(loc));
  const step = idx >= 0 ? BUILD_STEPS[idx] : null;
  const currentN = step ? step.n : null;

  const isDone = (n) => currentN != null && n < currentN;
  const goTo = (n) => {
    if (n === 1) {
      navigate('/sandbox');
      return;
    }
    const id = covenantIdFromPath(loc.pathname);
    if (!id) return;
    const encoded = encodeURIComponent(id);
    if (n === 2) navigate(`/covenant/${encoded}/studio`);
    if (n === 3) navigate(`/covenant/${encoded}`);
  };

  return { current: currentN, step, idx, all: BUILD_STEPS, isDone, goTo };
}
