// DrawReveal.jsx - explains and animates the on-chain commit-reveal colour and side draw.
// The result comes from the covenant state; this component only presents it.
import { useCallback, useEffect, useState } from 'react';
import { DRAW_COPY, markDrawAnimationShown, shouldPlayDrawAnimation } from '../../lib/startBoard.js';
import './startBoard.css';

export function useDrawReveal({ id, ready, result, ply = 0 } = {}) {
  const [stage, setStage] = useState(() => {
    if (!ready || !result) return 'idle';
    if (Number(ply) > 0) return 'shown';
    return shouldPlayDrawAnimation({ ready, ply, id }) ? 'draw' : 'shown';
  });
  const role = result?.role || '';
  useEffect(() => {
    if (!ready || !role) { setStage('idle'); return; }
    if (Number(ply) > 0) { setStage('shown'); return; }
    setStage(shouldPlayDrawAnimation({ ready, ply, id }) ? 'draw' : 'shown');
  }, [ready, role, ply, id]);
  const finish = useCallback(() => { markDrawAnimationShown(id); setStage('shown'); }, [id]);
  return { stage, result: ready ? result : null, finish };
}

function prefersReduce() {
  return typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export default function DrawReveal({ stage = 'idle', result, onDone, pending = false }) {
  const [spin, setSpin] = useState(0);
  useEffect(() => {
    if (stage !== 'draw' || !result) return undefined;
    if (prefersReduce()) { onDone?.(); return undefined; }
    setSpin(0);
    const kick = requestAnimationFrame(() => setSpin(1));
    const t = setTimeout(() => onDone?.(), 1600);
    return () => { cancelAnimationFrame(kick); clearTimeout(t); };
  }, [stage, result, onDone]);

  if (stage === 'idle' && !pending) return null;
  const role = result?.role || '';
  const label = result?.label || '';
  return (
    <div className={`sb-draw sb-draw-${stage}${pending && stage === 'idle' ? ' is-pending' : ''}`} data-draw-stage={stage} data-draw-role={role} role="status" aria-live="polite">
      <p className="sb-draw-lead">{stage === 'draw' ? DRAW_COPY.drawing : DRAW_COPY.pending}</p>
      {stage === 'idle' ? null : (
        <div className="sb-token-wrap" aria-hidden={stage !== 'draw'}>
          <div className={`sb-token${spin ? ' is-spin' : ''} sb-token-${role}`} data-land={role}>
            <span className="sb-token-face sb-token-a">{role === 'white' || role === 'black' ? 'White' : 'First'}</span>
            <span className="sb-token-face sb-token-b">{role === 'white' || role === 'black' ? 'Black' : 'Second'}</span>
          </div>
        </div>
      )}
      {stage === 'shown' && result ? (
        <p className="sb-draw-result"><strong>{result.you ? `You play ${label}.` : `${label} was drawn.`}</strong> {result.text}</p>
      ) : null}
      {stage === 'draw' && label ? <p className="sb-draw-sr">{`Drawing ${label}.`}</p> : null}
    </div>
  );
}
