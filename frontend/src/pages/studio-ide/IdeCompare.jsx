import { useEffect, useRef } from 'react';
import { startBridge } from '../../lib/platform/bridge.js';

export const COMPARE = [
  { id: 'phone', label: 'Phone', w: 390, h: 844 },
  { id: 'tablet', label: 'Tablet', w: 768, h: 1024 },
  { id: 'desktop', label: 'Desktop', w: 1440, h: 900 },
  { id: 'tv', label: 'TV', w: 3840, h: 2160 },
];

/** Uniform scale and layout for the three frames inside a box: side by side when it fits, else stacked. */
export function compareLayout(boxW, boxH, turned = false, gap = 18, label = 26) {
  const devs = COMPARE.map((d) => (turned && (d.id === 'phone' || d.id === 'tablet') ? { ...d, w: d.h, h: d.w } : d));
  const rowW = devs.reduce((s, d) => s + d.w, 0) + gap * (devs.length - 1);
  const maxH = Math.max(...devs.map((d) => d.h));
  const row = Math.min((boxW - 8) / rowW, (boxH - label - 8) / maxH);
  if (row >= 0.2) return { mode: 'row', scale: Math.min(1, row), devs };
  const col = Math.min(1, (boxW - 8) / Math.max(...devs.map((d) => d.w)));
  return { mode: 'column', scale: Math.max(0.12, col), devs };
}

function Extra({ src, dev, scale, handlersRef, onLog }) {
  const ref = useRef(null);
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return undefined;
    const handlers = new Proxy({}, { get: (_, k) => handlersRef.current?.[k] });
    const stop = startBridge({ frame, handlers, onLog: ({ level, text }) => { if (level === 'error') onLog?.(`${dev.label}: ${text}`); } });
    return () => stop();
  }, [src, dev.label, handlersRef, onLog]);
  return <iframe ref={ref} className="ide-frame" title={`Preview, ${dev.label}`} src={src} sandbox="allow-scripts allow-forms allow-pointer-lock" referrerPolicy="no-referrer" allow="" style={{ width: dev.w, height: dev.h, transform: `scale(${scale})` }} />;
}

export default function IdeCompare({ src, frameKey, mainRef, handlersRef, box, turned, onLog }) {
  const L = compareLayout(box.w, box.h, turned);
  return (
    <div className={`ide-compare is-${L.mode}`} data-testid="ide-compare">
      {L.devs.map((d, i) => (
        <figure key={d.id} className="ide-compare-item">
          <figcaption className="ide-compare-cap"><span>{d.label}</span><span className="ide-compare-px">{d.w} by {d.h}</span></figcaption>
          <div className={`ide-device is-${d.id}${turned && (d.id === 'phone' || d.id === 'tablet') ? ' is-turned' : ''}`} style={{ width: d.w * L.scale, height: d.h * L.scale }}>
            {i === 0
              ? <iframe key={frameKey} ref={mainRef} className="ide-frame" title={`Preview, ${d.label}`} src={src} sandbox="allow-scripts allow-forms allow-pointer-lock" referrerPolicy="no-referrer" allow="" style={{ width: d.w, height: d.h, transform: `scale(${L.scale})` }} />
              : <Extra key={`${frameKey}-${d.id}`} src={src} dev={d} scale={L.scale} handlersRef={handlersRef} onLog={onLog} />}
          </div>
        </figure>
      ))}
    </div>
  );
}
