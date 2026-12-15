// Lists the contracts of a group (lib/contractGroup.js) with one button per entry. Studio
// groundwork, not mounted on any route yet. A button that Covex cannot send today stays
// disabled and says why, so nothing pretends to work. Dark only, no grey boxes behind text.
// Nothing here signs or sends KAS; a ready button calls onEntry and the parent hands the
// request to Covex Wallet.
import { entryButtons, entryReadyToday, normalizeGroup, validateGroup } from '../lib/contractGroup.js';

export default function ContractGroupPanel({ group: raw, ready = entryReadyToday, onEntry, activeRole = '' }) {
  const group = normalizeGroup(raw);
  const check = validateGroup(group);
  return (
    <section className="w-full min-w-0" data-contract-group={check.ok ? 'ok' : 'invalid'} aria-label="Contracts in this covenant">
      {check.errors.length ? (
        <ul className="mb-3 min-w-0 list-none space-y-1 text-[14px] text-[#ff9b9b]">
          {check.errors.map((e) => <li key={e} className="break-words">{e}</li>)}
        </ul>
      ) : null}
      {check.warnings.length ? (
        <ul className="mb-3 min-w-0 list-none space-y-1 text-[13px] text-[#e8af34]" data-group-warnings="1">
          {check.warnings.map((w) => <li key={w} className="break-words">{w}</li>)}
        </ul>
      ) : null}
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        {group.members.map((m) => (
          <div
            key={m.role}
            data-member={m.role}
            className={`min-w-0 rounded-xl border p-4 ${m.role === activeRole ? 'border-[#49eacb]/60' : 'border-white/10'}`}
          >
            <p className="min-w-0 break-words text-[15px] font-semibold text-[#f7f8fa]">{m.label || m.role}</p>
            {m.role === activeRole ? <p className="mt-1 text-[12px] text-[#49eacb]">Holds the coin now</p> : null}
            <div className="mt-3 flex min-w-0 flex-wrap gap-2">
              {entryButtons(group, m.role, { ready }).map((b) => (
                <button
                  key={b.id}
                  type="button"
                  data-entry={b.id}
                  disabled={!b.ready}
                  title={b.reason || undefined}
                  onClick={() => { if (b.ready && typeof onEntry === 'function') onEntry(b); }}
                  className="inline-flex min-h-11 items-center rounded-xl border border-[#49eacb]/40 px-4 text-[14px] font-semibold text-[#f7f8fa] outline-none focus-visible:ring-2 focus-visible:ring-[#49eacb] disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {b.label}
                </button>
              ))}
            </div>
            {entryButtons(group, m.role, { ready }).filter((b) => !b.ready).map((b) => (
              <p key={`${b.id}-why`} className="mt-2 min-w-0 break-words text-[12px] text-[#c8ccd2]">{b.label}: {b.reason}</p>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
