import { useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import source from '../../../../docs/showcase/nightwalk.studio.json?raw';
import { createLocalDesign, importDesign } from '../../lib/platform/studioDraftProject.js';
import { previewDocument } from './localPreview.js';

// Show the same files that the editor opens. This static frame never gets
// access to project storage, the host bridge or a script permission.
export default function StudioExample({compact=false}) {
  const navigate = useNavigate();
  const stage = useRef(null);
  const action = useRef(null);
  const opening = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview] = useState(() => compact ? null : previewDocument(importDesign(source).files, 'index.html', ''));
  useLayoutEffect(() => {
    const node = stage.current;
    if (!node) return;
    const fit = () => node.style.setProperty('--example-scale', String(node.clientWidth / 1440));
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    fit();
    return () => observer.disconnect();
  }, []);

  async function open() {
    if (opening.current) return;
    opening.current = true;
    setBusy(true);
    setError('');
    try {
      const path = await createLocalDesign(importDesign(source));
      if (action.current) navigate(path);
    } catch (reason) {
      setError(reason.name === 'QuotaExceededError'
        ? 'There isn’t enough space to save a copy. Free some browser storage and try again.'
        : 'Studio couldn’t save a copy. Enable browser storage for Covex and try again.');
    } finally {
      opening.current = false;
      setBusy(false);
    }
  }
  const button=<button ref={action} type="button" onClick={open} disabled={busy}>{busy ? 'Saving copy…' : 'Open example'}</button>;
  if(compact) return <>{button}{error && <p role="alert">{error}</p>}</>;
  return <figure className="studio-example">
    <div className="studio-example-stage" ref={stage} aria-hidden="true" inert>
      <iframe title="Nightwalk page preview" tabIndex={-1} sandbox="" referrerPolicy="no-referrer" srcDoc={preview.srcDoc} />
    </div>
    <figcaption>
      <span>Nightwalk <small>Editable example</small></span>
      {button}
    </figcaption>
    {error && <p role="alert">{error}</p>}
  </figure>;
}
