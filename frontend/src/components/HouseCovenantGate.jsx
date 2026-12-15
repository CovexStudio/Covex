// /covenant/:id and /embed/covenant/:id for one of Covex's own pre-made rooms (owner
// rule t55u). No room UI mounts: no board, seats, tickets or picks. A plain record and
// the two pages that let a holder reclaim.
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { apiUrl } from '../lib/apiBase';
import { bareCovenantId, HOUSE_COVENANT_IDS, isHouseCovenant } from '../lib/houseCovenants.js';

// R4-G9: long ids are cut in the middle so the card fits a 390 px screen. The
// full value stays in the title and in the copyable text.
export function midTruncate(value, head = 14, tail = 10) {
  const v = String(value || '');
  return v.length > head + tail + 1 ? `${v.slice(0, head)}\u2026${v.slice(-tail)}` : v;
}

export function HouseRecord({ id, covenant }) {
  const address = covenant?.address || '';
  return (
    <main className="mx-auto w-full min-w-0 max-w-2xl px-4 py-16" data-house-record="1">
      <div className="min-w-0 rounded-xl border border-white/10 bg-[#0c0e14] p-5 sm:p-6">
        <p className="text-[12px] font-semibold uppercase tracking-[0.14em] text-[#9aa6b2]">Covenant record</p>
        <p className="mt-3 min-w-0 break-words font-mono text-[13px] text-[#f7f8fa]" title={id} data-record-id={id}>{midTruncate(id)}</p>
        {address ? <p className="mt-2 min-w-0 break-words font-mono text-[13px] text-[#c8ccd2]" title={address}>{midTruncate(address, 16, 10)}</p> : null}
        <p className="mt-4 min-w-0 break-words text-[15px] leading-relaxed text-[#f7f8fa]">
          This page shows the record only. If you hold KAS in this covenant, spend it on Recover. If you made it, claim it in Build.
        </p>
        <div className="mt-5 flex flex-wrap gap-3">
          <Link to="/sandbox#claim" className="inline-flex min-h-11 items-center rounded-xl bg-[#49eacb] px-5 text-[14px] font-semibold text-black outline-none focus-visible:ring-2 focus-visible:ring-[#49eacb]/60">Claim in Build</Link>
          <Link to="/recover" className="inline-flex min-h-11 items-center rounded-xl border border-white/15 px-5 text-[14px] font-semibold text-[#f7f8fa] outline-none focus-visible:ring-2 focus-visible:ring-[#49eacb]">Recover</Link>
        </div>
      </div>
    </main>
  );
}

/** Renders children for every covenant that is not Covex's own; a plain record otherwise. */
export default function HouseCovenantGate({ children }) {
  const { id: raw } = useParams();
  const id = bareCovenantId(decodeURIComponent(String(raw || '')));
  const known = HOUSE_COVENANT_IDS.has(id);
  const [state, setState] = useState(() => (known ? { house: true, covenant: null } : null));
  useEffect(() => {
    if (known || !/^[0-9a-f]{64}$/.test(id)) return undefined;
    let stop = false;
    fetch(apiUrl(`/covenants/${encodeURIComponent(id)}?network=mainnet`))
      .then((r) => (r.ok ? r.json() : {}))
      .then((d) => { if (!stop) setState({ house: isHouseCovenant(d?.covenant), covenant: d?.covenant || null }); })
      .catch(() => { if (!stop) setState({ house: false, covenant: null }); });
    return () => { stop = true; };
  }, [id, known]);
  if (!known && !/^[0-9a-f]{64}$/.test(id)) return children;
  if (!state) return <div className="min-h-[60vh]" aria-busy="true" />;
  if (state.house) return <HouseRecord id={id} covenant={state.covenant} />;
  return children;
}
