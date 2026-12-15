import { ArrowDown, ArrowUp, Copy, Layers, Trash2, X } from '../lib/routeIcons.js';
import { useDialog } from '../lib/useDialog';
import { duplicateStudioLayer, moveStudioLayer, removeStudioLayer, studioLayerLabel } from '../lib/studioLayers.js';

export default function StudioLayersDrawer({ data, onChange, onClose }) {
  const dialogRef = useDialog({ open: true, onClose });
  const layers = Array.isArray(data?.content) ? data.content : [];

  const apply = (next, message) => {
    onChange?.(next);
    if (message) {
      /* parent toasts */
    }
  };

  return (
    <aside
      ref={dialogRef}
      className="fixed inset-y-0 right-0 z-[80] w-full max-w-md border-l border-white/10 light:border-slate-200 bg-[#0b0d13] light:bg-white shadow-ambient overflow-y-auto outline-none"
      role="dialog"
      aria-modal="true"
      aria-label="Page layers"
    >
      <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-white/10 light:border-slate-200">
        <div className="flex items-center gap-2 min-w-0">
          <Layers size={16} className="text-kaspa-green shrink-0" />
          <h2 className="text-sm font-bold text-white light:text-slate-900 truncate">Layers</h2>
        </div>
        <button type="button" onClick={onClose} className="p-1.5 rounded-xl hover:bg-white/5 light:hover:bg-slate-100 text-gray-400" aria-label="Close">
          <X size={16} />
        </button>
      </div>
      <div className="px-5 py-4 space-y-3">
        <p className="text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-600">
          The outline of this page. Reorder, duplicate, or remove a block. Spend tools still come from the redeem script.
        </p>
        {layers.length === 0 ? (
          <p className="text-sm text-[#f7f8fa]/70">The canvas is empty. Insert a block or a section.</p>
        ) : (
          <ol className="space-y-2">
            {layers.map((block, index) => (
              <li key={block?.props?.id || `${block?.type}-${index}`} className="rounded-xl border border-white/10 light:border-slate-200 bg-white/[0.03] light:bg-slate-50 p-3">
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 text-[13px] font-semibold text-white light:text-slate-900">
                    <span className="mr-2 font-mono text-[11px] text-[#49eacb]">{index + 1}</span>
                    {studioLayerLabel(block)}
                  </p>
                </div>
                <div className="mt-2 flex flex-wrap gap-1">
                  <button
                    type="button"
                    disabled={index === 0}
                    onClick={() => apply(moveStudioLayer(data, index, index - 1))}
                    className="inline-flex h-9 min-w-9 items-center justify-center rounded-lg border border-white/10 text-[#f7f8fa] hover:border-[#49eacb]/40 disabled:opacity-30"
                    aria-label={`Move ${studioLayerLabel(block)} up`}
                  >
                    <ArrowUp size={14} />
                  </button>
                  <button
                    type="button"
                    disabled={index === layers.length - 1}
                    onClick={() => apply(moveStudioLayer(data, index, index + 1))}
                    className="inline-flex h-9 min-w-9 items-center justify-center rounded-lg border border-white/10 text-[#f7f8fa] hover:border-[#49eacb]/40 disabled:opacity-30"
                    aria-label={`Move ${studioLayerLabel(block)} down`}
                  >
                    <ArrowDown size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => apply(duplicateStudioLayer(data, index))}
                    className="inline-flex h-9 min-w-9 items-center justify-center rounded-lg border border-white/10 text-[#f7f8fa] hover:border-[#49eacb]/40"
                    aria-label={`Duplicate ${studioLayerLabel(block)}`}
                  >
                    <Copy size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => apply(removeStudioLayer(data, index))}
                    className="inline-flex h-9 min-w-9 items-center justify-center rounded-lg border border-white/10 text-[#f7f8fa] hover:border-rose-400/50"
                    aria-label={`Remove ${studioLayerLabel(block)}`}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>
    </aside>
  );
}
