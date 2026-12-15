// These buttons place the Studio tools. They do not publish, and they do not
// change what a lock will accept.

import { STUDIO_ESSENTIAL_GROUPS } from '../lib/studioEssentialGroups.js';

export default function StudioEssentials({ onAdd }) {
  return (
    <section aria-label="Essential page tools" className="mb-3 rounded-xl border border-white/[0.08] light:border-slate-200 bg-[#10131a] light:bg-slate-50 p-2.5">
      <p className="px-1 pb-1 text-[10px] font-bold uppercase tracking-[0.16em] text-kaspa-green light:text-teal-700">
        Tools
      </p>
      <p className="px-1 pb-2 text-[11px] leading-snug text-[#f7f8fa] light:text-slate-600">
        Each tool places one block. Stack, Row, and Grid hold other blocks.
      </p>
      <div className="space-y-2">
        {STUDIO_ESSENTIAL_GROUPS.map((group) => (
          <div key={group.title}>
            <p className="px-1 pb-1 text-[10px] font-semibold text-gray-300 light:text-slate-700">{group.title}</p>
            <div className="flex flex-wrap gap-1">
              {group.tools.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-label={`Add a ${label} block`}
                  data-testid={`studio-tool-${id}`}
                  onClick={() => onAdd?.(id)}
                  className="inline-flex min-h-11 items-center rounded-lg border border-white/10 light:border-slate-300 bg-white/[0.03] light:bg-white px-3 text-[12px] font-semibold text-gray-100 light:text-slate-800 hover:border-kaspa-green/45 hover:text-kaspa-green light:hover:text-teal-700 transition-colors"
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
