import { X, ShieldCheck } from '../lib/routeIcons.js';
import { useDialog } from '../lib/useDialog';

export default function StudioQualityDrawer({
  report,
  onAddBlock,
  onInsertLockTools,
  onOpenSettings,
  onClose,
}) {
  const dialogRef = useDialog({ open: true, onClose });
  const needed = report?.needed || [];
  const helpful = report?.helpful || [];
  return (
    <aside
      ref={dialogRef}
      className="fixed inset-y-0 right-0 z-[80] w-full max-w-md border-l border-white/10 light:border-slate-200 bg-[#0b0d13] light:bg-white shadow-ambient overflow-y-auto outline-none"
      role="dialog"
      aria-modal="true"
      aria-label="Page quality"
    >
      <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-white/10 light:border-slate-200">
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck size={16} className="text-kaspa-green shrink-0" />
          <h2 className="text-sm font-bold text-white light:text-slate-900">Page quality</h2>
        </div>
        <button type="button" onClick={onClose} className="p-1.5 rounded-xl hover:bg-white/5 text-gray-400" aria-label="Close">
          <X size={16} />
        </button>
      </div>
      <div className="px-5 py-4 space-y-4 text-sm">
        <p className="text-xs leading-relaxed text-gray-400 light:text-slate-600">
          Publish checks three lines, then stops at the wallet. The page cannot move the coin by itself.
        </p>
        <ul className="space-y-2" aria-label="Publish check">
          {(report?.publishLines || []).map((row) => (
            <li key={row.id} className="rounded-xl border border-white/10 p-3 light:border-slate-200">
              <p className={`text-[11px] font-bold uppercase tracking-wider ${row.ok ? 'text-[#49eacb]' : 'text-amber-300'}`}>{row.ok ? 'Ready' : 'Blocked'}</p>
              <p className="mt-1 font-semibold text-white light:text-slate-900">{row.title}</p>
              <p className="mt-1 text-[11px] leading-relaxed text-gray-400 light:text-slate-600">{row.detail}</p>
            </li>
          ))}
        </ul>
        {needed.length === 0 ? (
          <p className="text-xs font-semibold text-[#49eacb]">No needed issues.</p>
        ) : (
          <ul className="space-y-2">
            {needed.map((row) => (
              <li key={row.id} className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-3">
                <p className="font-semibold text-white light:text-slate-900">{row.title}</p>
                <p className="mt-1 text-[11px] leading-relaxed text-gray-400 light:text-slate-600">{row.detail}</p>
                {row.id === 'details' ? (
                  <button type="button" onClick={onOpenSettings} className="mt-2 text-[12px] font-semibold text-[#49eacb]">Open page settings</button>
                ) : null}
                {row.id === 'spend' ? (
                  <button type="button" onClick={onInsertLockTools} className="mt-2 text-[12px] font-semibold text-[#49eacb]">Add lock tools</button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {helpful.length > 0 ? (
          <div>
            <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-gray-400">Helpful</p>
            <ul className="space-y-2">
              {helpful.map((row) => (
                <li key={row.id} className="rounded-xl border border-white/10 p-3 light:border-slate-200">
                  <p className="font-semibold text-white light:text-slate-900">{row.title}</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-gray-400">{row.detail}</p>
                  {row.id.startsWith('rec-') ? (
                    <button
                      type="button"
                      onClick={() => onAddBlock?.(row.id.slice(4))}
                      className="mt-2 text-[12px] font-semibold text-[#49eacb]"
                    >
                      Insert this block
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </aside>
  );
}
