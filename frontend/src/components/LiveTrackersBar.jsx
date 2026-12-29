import { detailKas } from '../lib/covenantDetailRead.js';

export default function LiveTrackersBar({
  lockedKas = null,
  lockedVerified = false,
  tipDaa = null,
  progress = null,
}) {
  const rows = [];
  const amount = typeof lockedKas === 'string' && /^\d+(?:\.\d{1,8})?$/.test(lockedKas) ? Number(lockedKas) : lockedKas;
  if (lockedVerified && Number.isFinite(amount) && (amount === 0 || amount >= 1e-8)) {
    rows.push({ label: 'Locked', value: `${detailKas(amount)} KAS` });
  }
  if (Number.isFinite(tipDaa) && tipDaa > 0) {
    rows.push({ label: 'DAA', value: tipDaa.toLocaleString() });
  }
  if (progress && Number.isFinite(progress.need)) {
    if (progress.kind === 'relative' && Number.isFinite(progress.aged)) {
      rows.push({ label: 'Age', value: `${progress.aged.toLocaleString()} / ${progress.need.toLocaleString()}` });
    }
    if (Number.isFinite(progress.remaining)) {
      rows.push({
        label: progress.elapsed ? 'Unlock' : 'Remaining',
        value: progress.elapsed ? 'Open' : `${progress.remaining.toLocaleString()} blocks`,
      });
    }
  }
  if (!rows.length) return null;
  return (
    <div
      data-live-trackers="1"
      className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-[#49eacb]/20 bg-[#49eacb]/[0.05] px-3 py-2.5"
    >
      {rows.map((row) => (
        <span key={row.label} className="inline-flex min-w-0 max-w-full flex-wrap items-baseline gap-1.5 font-mono text-[12px] text-[#f7f8fa]">
          <span className="text-[10px] uppercase tracking-widest text-[#86868b]">{row.label}</span>
          <span className="tabular-nums font-semibold [overflow-wrap:anywhere]">{row.value}</span>
        </span>
      ))}
    </div>
  );
}
