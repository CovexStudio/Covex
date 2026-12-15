import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// One page rendered inside a real frame of a fixed width, so its breakpoints
// answer to that width (390 or 1440) and not to the editor's window. The frame
// is a same-origin blank document that borrows this page's stylesheets.
function WidthFrame({ width, scale, title, testId, children }) {
  const frameRef = useRef(null);
  const [body, setBody] = useState(null);
  const [height, setHeight] = useState(720);
  useEffect(() => {
    const frame = frameRef.current;
    const doc = frame?.contentDocument;
    if (!doc) return undefined;
    doc.open();
    doc.write('<!doctype html><html class="dark" lang="en"><head><meta charset="utf-8"></head><body style="margin:0;background:#07080c;color:#f7f8fa"></body></html>');
    doc.close();
    document.querySelectorAll('link[rel="stylesheet"], style').forEach((node) => {
      doc.head.appendChild(node.cloneNode(true));
    });
    const mount = doc.createElement('div');
    doc.body.appendChild(mount);
    setBody(mount);
    const RO = frame.contentWindow?.ResizeObserver || window.ResizeObserver;
    const measure = () => setHeight(Math.max(480, Math.ceil(doc.documentElement.scrollHeight)));
    const ro = RO ? new RO(measure) : null;
    ro?.observe(doc.body);
    const timer = setTimeout(measure, 400);
    return () => { ro?.disconnect(); clearTimeout(timer); };
  }, []);
  return (
    <figure className="m-0 min-w-0" data-testid={testId}>
      <figcaption className="mb-2 font-mono text-[11px] font-bold uppercase tracking-[0.16em] text-[#f3f5f8]">{title}</figcaption>
      <div className="relative overflow-hidden rounded-xl border border-white/10" style={{ width: Math.round(width * scale), height: Math.round(height * scale) }}>
        <iframe
          ref={frameRef}
          title={`${title} preview`}
          style={{ width, height, border: 0, transform: `scale(${scale})`, transformOrigin: '0 0', display: 'block' }}
        />
        {body ? createPortal(children, body) : null}
      </div>
    </figure>
  );
}

/**
 * The page at 390 and at 1440, side by side. `render` is called once per frame,
 * so each frame gets its own tree with the same data.
 */
export default function StudioSideBySide({ render }) {
  const wrapRef = useRef(null);
  const [avail, setAvail] = useState(1100);
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const measure = () => setAvail(el.clientWidth || 1100);
    measure();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);
  const gap = 24;
  const phoneScale = Math.min(1, Math.max(0.5, (avail * 0.3) / 390));
  const deskScale = Math.max(0.2, Math.min(1, (avail - 390 * phoneScale - gap) / 1440));
  return (
    <div ref={wrapRef} className="flex items-start gap-6 p-4 sm:p-5" data-testid="studio-preview-side-by-side">
      <WidthFrame width={390} scale={phoneScale} title="Phone, 390 wide" testId="studio-preview-390">{render()}</WidthFrame>
      <WidthFrame width={1440} scale={deskScale} title="Desktop, 1440 wide" testId="studio-preview-1440">{render()}</WidthFrame>
    </div>
  );
}
