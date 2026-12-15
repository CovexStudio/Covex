import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiUrl } from '../lib/apiBase';
import { linkedCovenantIds } from '../lib/linkedCovenants.js';
import { covenantDisplayName } from '../lib/covenantName.js';

export default function LinkedCovenants({ theme, selfId }) {
  const ids = linkedCovenantIds(theme, selfId);
  const [rows, setRows] = useState([]);
  useEffect(() => {
    if (!ids.length) {
      setRows([]);
      return undefined;
    }
    let live = true;
    Promise.all(ids.map(async (id) => {
      try {
        const response = await fetch(apiUrl(`/covenants/${id}`));
        if (!response.ok) return { id, name: id.slice(0, 12) };
        const body = await response.json();
        const row = body.covenant || body;
        return {
          id,
          name: covenantDisplayName(row) || id.slice(0, 12),
          kind: String(row.redeem_kind || row.covenant_type || '').split(':')[0],
          kas: row.current_balance_kas,
        };
      } catch {
        return { id, name: id.slice(0, 12) };
      }
    })).then((next) => { if (live) setRows(next); });
    return () => { live = false; };
  }, [ids.join('|')]);
  if (!ids.length) return null;
  return (
    <section className="mx-auto mt-8 max-w-3xl px-4 sm:px-6" aria-label="Covenants on this page">
      <h2 className="text-[12px] font-semibold uppercase tracking-[0.16em] text-[#49eacb]">Covenants on this page</h2>
      <p className="mt-2 text-[14px] leading-relaxed text-[#f7f8fa]">This page is one lock. The publisher attached these compiled covenants so the page can use more than one.</p>
      <ul className="mt-4 grid gap-2">
        {(rows.length ? rows : ids.map((id) => ({ id, name: id.slice(0, 12) }))).map((row) => (
          <li key={row.id}>
            <Link
              to={`/covenant/${row.id}`}
              className="flex min-h-11 items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#0c0e14] px-4 py-3 text-[#f7f8fa]"
            >
              <span className="min-w-0">
                <span className="block truncate text-[15px] font-semibold">{row.name}</span>
                <span className="mt-0.5 block font-mono text-[12px] text-[#9aa3ad]">{row.id.slice(0, 12)}</span>
              </span>
              <span className="shrink-0 text-[13px] text-[#49eacb]">{row.kas != null ? `${row.kas} KAS` : 'Open'}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
