import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import ATLAS_CORE from '../generated/covenant-atlas.core.json';
import {
  filterOpcodes,
  gatedKinds,
  humanizeKey,
  kindAnchor,
  mainnetKinds,
  mainnetPinReconciliation,
  opcodeClasses,
  paramName,
  statusRow,
  statusTally,
} from '../lib/atlas';
import { opcodeWiresButton } from '../lib/studioOpcodeKit.js';

/*
 * /atlas - the covenant engine's own specification, rendered for a reader.
 *
 * THE SOURCE OF TRUTH IS docs/covenant-lab/covenant-atlas.json, generated from eight backend
 * and frontend sources by scripts/generate-covenant-atlas.mjs and byte-compared against a fresh
 * regeneration by scripts/check-covenant-atlas-drift.sh. This page renders a copy of that
 * document that the build produces:
 *
 *   src/generated/covenant-atlas.core.json  the document minus its opcode table. Imported
 *                                           statically, so it ships inside this route's chunk.
 *   src/generated/covenant-atlas.json       the document byte for byte. Imported DYNAMICALLY by
 *                                           loadOpcodeTable below, so the 256-row table is
 *                                           fetched only when this route mounts.
 *
 * Both are written by frontend/scripts/generate-atlas-data.mjs on every build (package.json
 * prebuild) and both are committed. HAND-EDITING EITHER COPY IS WHAT
 * scripts/check-atlas-frontend-copy.sh CATCHES: it compares the copy with the source byte for
 * byte, regenerates both artifacts and byte-compares those too, and greps THIS FILE for every
 * covenant kind, builder variant and opcode name the Atlas carries, so a heading that types a
 * name instead of reading it is a red gate, not a code review opinion.
 *
 * That is also why there is not a single number typed below. Counts, status verdicts, the
 * mainnet list and the opcode total all come out of the document: if the roster grows to
 * fourteen kinds this page says fourteen with no edit here.
 *
 * The atlas / loadOpcodes props exist so a test can render this page against a mutated document
 * and watch the assertions move. Production passes neither.
 */

const loadOpcodeTable = () =>
  import('../generated/covenant-atlas.json').then((mod) => (mod.default ?? mod).opcodes.table);

function OverlayName({ overlay }) {
  if (!overlay) return null;
  return (
    <span className="font-mono">
      {overlay.name} ({overlay.kip}, {overlay.mainnet_live ? 'live on mainnet' : 'not live on mainnet'})
    </span>
  );
}

function Yes({ value }) {
  return value ? (
    <span data-atlas-status="yes" className="font-semibold text-[#49eacb] light:text-teal-700">
      yes
    </span>
  ) : (
    <span data-atlas-status="no" className="font-semibold text-amber-200 light:text-amber-700">
      no
    </span>
  );
}

function Mono({ children }) {
  const text = typeof children === 'string' || typeof children === 'number' ? String(children) : null;
  const body = text && text.includes('/')
    ? text.split('/').map((part, i, parts) => (
        <Fragment key={`${part}-${i}`}>
          {part}
          {i < parts.length - 1 ? <>/<wbr /></> : null}
        </Fragment>
      ))
    : children;
  return (
    <code className="break-words font-mono text-[12px] text-[#d7fff6] light:text-slate-800">
      {body}
    </code>
  );
}

function Stat({ value, label }) {
  return (
    <div className="min-w-[4.5rem]">
      <p className="font-mono text-[15px] font-medium tabular-nums leading-none text-white light:text-slate-900">{value}</p>
      <p className="mt-1 text-[13px] leading-tight text-[#8b919a] light:text-slate-500">{label}</p>
    </div>
  );
}

function SectionHeading({ id, eyebrow, title, children }) {
  return (
    <div className="mb-5">
      {eyebrow ? (
        <p className="mb-3 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">{eyebrow}</p>
      ) : null}
      <h2 id={id} className="scroll-mt-28 h-page text-white light:text-slate-900">
        {title}
      </h2>
      {children ? (
        <div className="mt-3 max-w-3xl space-y-3 text-[15px] leading-relaxed text-[#d7dbe2] light:text-slate-700">{children}</div>
      ) : null}
    </div>
  );
}

function opcodeCellClass(row, on, dim) {
  const base = 'flex aspect-square min-h-11 min-w-11 sm:!min-h-0 sm:!min-w-0 !p-0 items-center justify-center rounded-[4px] font-mono text-[11px] uppercase outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#49eacb]';
  if (on) return `${base} bg-[#49eacb] text-[#06221c]`;
  const quiet = dim ? 'opacity-25' : '';
  if (row.engine_executable === true) {
    return `${base} ${quiet} border border-[#49eacb]/25 bg-[#49eacb]/10 text-[#d7fff6] hover:border-[#49eacb]/60 hover:bg-[#49eacb]/20`;
  }
  if (row.class && String(row.class).includes('illegal')) {
    return `${base} ${quiet} border border-red-400/40 bg-red-500/15 text-red-100`;
  }
  if (row.class && String(row.class).includes('disabled')) {
    return `${base} ${quiet} border border-amber-300/40 bg-amber-400/10 text-amber-100`;
  }
  return `${base} ${quiet} border border-white/10 bg-white/[0.03] text-[#8b919a]`;
}

function KindCard({ atlas, kind, tone }) {
  const rows = statusRow(atlas, kind);
  const branches = kind.branches ?? [];
  const params = kind.params ?? [];
  const evidence = kind.evidence ?? {};
  const live = tone === 'live';

  return (
    <article
      id={kindAnchor(kind)}
      className="flex h-full scroll-mt-28 flex-col border-t border-white/10 py-5 light:border-slate-200"
    >
      <header className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-lg font-semibold text-white light:text-slate-900">{kind.label}</h3>
          <p className="mt-1"><Mono>{kind.kind_id_format}</Mono></p>
        </div>
        <p className="shrink-0 text-[13px] text-[#8b919a] light:text-slate-500">
          {live ? 'On Kaspa' : 'Refused'}
        </p>
      </header>

      <p className="mt-4 text-[14px] leading-relaxed text-[#e6e8ed] light:text-slate-700">{kind.reality}</p>
      <p className="mt-2 text-[12px] leading-relaxed text-[#9aa0a8] light:text-slate-500">
        Recognised by {String(kind.matched_by || '').replace(/fixed template/g, 'a fixed script pattern')}
        {kind.variable_arity ? ', and its key count is not fixed by the script pattern' : ''}.
      </p>

      <ul className="mt-4 flex flex-wrap gap-1.5">
        {rows.map((row) => (
          <li
            key={row.key}
            title={row.rule ?? undefined}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/30 px-2.5 py-1 text-[11px] text-[#c5cad3] light:border-slate-200 light:bg-slate-50 light:text-slate-600"
          >
            <span>{row.label}</span>
            <Yes value={row.value} />
          </li>
        ))}
      </ul>

      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <div>
          <h4 className="text-[13px] text-[#8b919a] light:text-slate-500">Parameters</h4>
          {params.length === 0 ? (
            <p className="mt-2 text-[12px] text-[#9aa0a8] light:text-slate-500">None.</p>
          ) : (
            <ul className="mt-2 space-y-1.5">
              {params.map((param, i) => (
                <li key={`${paramName(param)}-${i}`} className="flex flex-wrap items-baseline gap-x-2 text-[12px]">
                  <Mono>{paramName(param)}</Mono>
                  <span className="text-[#9aa0a8] light:text-slate-500">{param.type}</span>
                  {param.variable_arity ? (
                    <span className="text-[#9aa0a8] light:text-slate-500">(repeats)</span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h4 className="text-[13px] text-[#8b919a] light:text-slate-500">Spend branches</h4>
          {branches.length === 0 ? (
            <p className="mt-2 text-[12px] text-[#9aa0a8] light:text-slate-500">None recorded.</p>
          ) : (
            <ul className="mt-2 space-y-2.5">
              {branches.map((branch) => (
                <li key={branch.name}>
                  <Mono>{branch.name}</Mono>
                  <p className="mt-0.5 text-[13px] leading-snug text-[#e6e8ed] light:text-slate-700">{branch.condition}</p>
                  {branch.satisfier ? (
                    <p className="mt-1 break-all rounded-lg bg-black/45 px-2 py-1 font-mono text-[11px] text-[#8ef3e0] light:bg-slate-100 light:text-teal-800">
                      {branch.satisfier}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <p className="mt-4 text-[12px] leading-relaxed text-[#9aa0a8] light:text-slate-500">
        After deploy, Studio reads the redeem script. Spend buttons appear for every opcode that script contains.
      </p>

      <div className="mt-auto flex flex-wrap gap-2 pt-5">
        {/* grokbot3 CC-55 (owner t220u): Build has no built-in locks, so the Atlas only explains and spends. */}
        {branches.map((branch) => (
          <Link
            key={branch.name}
            to="/sandbox#claim"
            className="inline-flex min-h-11 items-center text-[14px] text-[#9aa0a8] underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-white/40 light:text-slate-600"
          >
            Spend, {branch.name}
          </Link>
        ))}
      </div>

      {(evidence.engine_tests?.length ?? 0) > 0 || (evidence.satisfier_golden_branches?.length ?? 0) > 0 ? (
        <details className="mt-2">
          <summary className="min-h-11 py-3.5 text-xs text-[#f7f8fa]/80 cursor-pointer hover:text-[#49eacb] light:text-slate-600 light:hover:text-teal-700">
            Evidence
          </summary>
          <div className="space-y-1.5 text-[12px]">
            {(evidence.engine_tests?.length ?? 0) > 0 ? (
              <p className="text-[#d7dbe2] light:text-slate-700">
                Engine tests:{' '}
                {evidence.engine_tests.map((t, i) => (
                  <span key={t}>
                    {i > 0 ? ', ' : ''}
                    <Mono>{t}</Mono>
                  </span>
                ))}
              </p>
            ) : null}
            {(evidence.satisfier_golden_branches?.length ?? 0) > 0 ? (
              <p className="text-[#d7dbe2] light:text-slate-700">
                Cross-language satisfier vectors:{' '}
                {evidence.satisfier_golden_branches.map((b, i) => (
                  <span key={b}>
                    {i > 0 ? ', ' : ''}
                    <Mono>{b}</Mono>
                  </span>
                ))}
              </p>
            ) : null}
          </div>
        </details>
      ) : null}
    </article>
  );
}

function OpcodeTable({ atlas, loadOpcodes }) {
  const [rows, setRows] = useState(null);
  const [state, setState] = useState('idle');
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [klass, setKlass] = useState(null);
  const [executableOnly, setExecutableOnly] = useState(false);
  const [picked, setPicked] = useState(null);
  const searchRef = useRef(null);
  const searchId = useId();

  useEffect(() => {
    let cancelled = false;
    setState('loading');
    loadOpcodes()
      .then((table) => {
        if (cancelled) return;
        if (!Array.isArray(table) || table.length === 0) {
          throw new Error('the opcode table arrived empty');
        }
        setRows(table);
        setState('ready');
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err?.message ? String(err.message) : 'the opcode table could not be loaded');
        setState('error');
      });
    return () => {
      cancelled = true;
    };
  }, [loadOpcodes]);

  useEffect(() => {
    function onKey(event) {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (document.activeElement && document.activeElement.isContentEditable) return;
      event.preventDefault();
      searchRef.current?.focus();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const classes = useMemo(() => opcodeClasses(rows), [rows]);
  const visible = useMemo(
    () => filterOpcodes(rows, { query, klass, executableOnly }),
    [rows, query, klass, executableOnly],
  );
  const visibleBytes = useMemo(() => new Set(visible.map((row) => row.byte)), [visible]);
  const executableTotal = rows ? rows.filter((r) => r.engine_executable === true).length : null;
  const classTally = useMemo(() => {
    const tally = new Map();
    for (const row of rows || []) {
      const key = row.class || 'other';
      tally.set(key, (tally.get(key) || 0) + 1);
    }
    return classes.map((c) => ({ klass: c, count: tally.get(c) || 0 }));
  }, [rows, classes]);
  const quietTally = useMemo(() => {
    const tally = new Map();
    for (const row of rows || []) {
      if (row.engine_executable === true) continue;
      const key = row.class || 'other';
      tally.set(key, (tally.get(key) || 0) + 1);
    }
    return [...tally.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ name, count }));
  }, [rows]);
  const selected = rows && picked != null ? rows.find((row) => row.byte === picked) : null;
  const total = atlas?.opcodes?.count ?? null;
  const narrowed = rows ? visible.length !== rows.length : false;

  return (
    <div>
      {state === 'idle' || state === 'loading' ? (
        <p className="text-[14px] text-[#d7dbe2] light:text-slate-700" role="status">
          Loading the opcode table.
        </p>
      ) : null}

      {state === 'error' ? (
        <p className="text-[14px] text-amber-200 light:text-amber-700" role="alert">
          The opcode table could not be loaded ({error}). Nothing below it is being shown, because
          a table with no rows is not the same statement as a table of zero rows.
        </p>
      ) : null}

      {state === 'ready' && rows ? (
        <div>
          <div className="flex flex-wrap gap-x-6 gap-y-4">
            <Stat value={rows.length} label="Bytes" />
            <Stat value={executableTotal} label="Engine executes" />
            {quietTally.map((item) => (
              <Stat key={item.name} value={item.count} label={item.name} />
            ))}
          </div>

          <div className="mt-5 border-t border-white/10 pt-4 light:border-slate-200">
            <label htmlFor={searchId} className="sr-only">Search by byte, hex, name or class</label>
            <div className="relative">
              <input
                ref={searchRef}
                id={searchId}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by byte, hex, name or class"
                autoComplete="off"
                spellCheck={false}
                className="h-11 w-full rounded-xl border border-white/10 bg-black/50 pr-12 pl-4 font-mono text-[15px] text-white outline-none placeholder:text-[#6b7280] focus:border-[#49eacb]/70 light:border-slate-200 light:bg-white light:text-slate-900"
              />
              <kbd className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 rounded-md border border-white/15 px-1.5 py-0.5 font-mono text-[11px] text-[#9aa0a8] light:border-slate-300">/</kbd>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setKlass(null)}
                aria-pressed={klass === null}
                className={`inline-flex min-h-11 items-center text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-white/30 ${
                  klass === null
                    ? 'border-b border-white font-medium text-white light:border-slate-900 light:text-slate-900'
                    : 'border-b border-transparent text-[#9aa0a8] hover:text-white light:text-slate-600'
                }`}
              >
                every class
              </button>
              {classTally.map((item) => (
                <button
                  key={item.klass}
                  type="button"
                  onClick={() => setKlass(klass === item.klass ? null : item.klass)}
                  aria-pressed={klass === item.klass}
                  className={`inline-flex min-h-11 items-center gap-1.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-white/30 ${
                    klass === item.klass
                      ? 'border-b border-white font-medium text-white light:border-slate-900 light:text-slate-900'
                      : 'border-b border-transparent text-[#9aa0a8] hover:text-white light:text-slate-600'
                  }`}
                >
                  {item.klass}
                </button>
              ))}
              <button
                type="button"
                aria-pressed={executableOnly}
                onClick={() => setExecutableOnly((value) => !value)}
                className={executableOnly
                  ? 'inline-flex min-h-11 items-center gap-1.5 border-b border-white text-[13px] font-medium text-white light:border-slate-900 light:text-slate-900'
                  : 'inline-flex min-h-11 items-center gap-1.5 border-b border-transparent text-[13px] text-[#9aa0a8] hover:text-white light:text-slate-600'}
              >
                Only bytes the engine executes
              </button>
            </div>
            <p className="mt-3 font-mono text-[12px] text-[#9aa0a8]" role="status" aria-live="polite">
              {narrowed ? 'Bytes that match this filter.' : 'Every byte in this table.'}
            </p>
          </div>

          <div
            className="mt-4 grid grid-cols-6 gap-1.5 sm:gap-1 sm:grid-cols-[2.25rem_repeat(16,minmax(0,1fr))]"
            role="group"
            aria-label={`Opcode map, ${rows.length} bytes`}
          >
            <span className="hidden sm:block" aria-hidden="true" />
            {Array.from({ length: 16 }, (_, i) => (
              <span key={`col-${i}`} aria-hidden="true" className="hidden text-center font-mono text-[10px] text-[#6b7280] sm:block">
                {i.toString(16)}
              </span>
            ))}
            {rows.map((row) => {
              const on = picked === row.byte;
              const dim = narrowed && !visibleBytes.has(row.byte);
              return (
                <Fragment key={row.byte}>
                  {row.byte % 16 === 0 ? (
                    <span aria-hidden="true" className="hidden items-center font-mono text-[10px] text-[#6b7280] sm:flex">
                      {row.byte.toString(16).padStart(2, '0')}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    aria-pressed={on}
                    aria-label={`${row.name}, ${row.hex}`}
                    title={`${row.hex} ${row.name}`}
                    onClick={() => setPicked(on ? null : row.byte)}
                    className={opcodeCellClass(row, on, dim)}
                  >
                    {row.hex}
                  </button>
                </Fragment>
              );
            })}
          </div>

          <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[#9aa0a8]">
            <li className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px] bg-[#49eacb]/20" /> Runs</li>
            <li className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px] bg-red-500/40" /> Illegal</li>
            <li className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px] bg-amber-400/40" /> Disabled</li>
            <li className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-[3px] border border-white/20" /> Reserved</li>
          </ul>

          <div className="mt-4" aria-live="polite">
            {selected ? (
              <div className="border-t border-white/10 pt-4 light:border-slate-200">
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <p className="font-mono text-2xl font-semibold uppercase leading-none text-white light:text-slate-900">{selected.hex}</p>
                  <p className="font-mono text-[15px] text-[#c5cad3] light:text-slate-700">{selected.name}</p>
                </div>
                <p className="mt-2 text-[13px] text-[#9aa0a8] light:text-slate-600">
                  byte {selected.byte}, {selected.class}
                  {selected.also_known_as?.length ? `, also ${selected.also_known_as.join(', ')}` : ''}
                </p>
                <dl className="mt-4 grid gap-3 sm:grid-cols-2">
                  <div className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
                    <dt className="text-[#9aa0a8]">engine executes</dt>
                    <dd><Yes value={selected.engine_executable === true} /></dd>
                  </div>
                  <div className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
                    <dt className="text-[#9aa0a8]">can drive a button</dt>
                    <dd><Yes value={opcodeWiresButton(selected)} /></dd>
                  </div>
                  {selected.covenant_era_overlay ? (
                    <div className="sm:col-span-2">
                      <dt className="text-[12px] text-[#9aa0a8]">covenant-era overlay</dt>
                      <dd className="mt-0.5 break-words text-[13px] text-[#e6e8ed] light:text-slate-700">
                        <OverlayName overlay={selected.covenant_era_overlay} />
                      </dd>
                    </div>
                  ) : null}
                </dl>
              </div>
            ) : (
              <p className="text-[13px] text-[#9aa0a8] light:text-slate-600">
                Choose a byte on the map to read its name. The map is every byte. Search or pick a class to open the list.
              </p>
            )}
          </div>

          <ul aria-label="Opcode bytes" className={`mt-3 divide-y divide-white/10 overflow-hidden rounded-2xl border border-white/10 md:hidden light:divide-slate-200 light:border-slate-200 ${narrowed ? '' : 'hidden'}`}>
            {visible.map((row) => (
              <li key={row.byte} className="px-3 py-2.5 text-xs">
                <p className="break-all font-mono text-[#f7f8fa] light:text-slate-900">
                  {row.byte} <span className="text-[#9aa0a8]">{row.hex}</span> {row.name}{row.also_known_as?.length ? ` / ${row.also_known_as.join(', ')}` : ''}
                </p>
                <p className="mt-1 text-[#9aa0a8] light:text-slate-600">{row.class}</p>
                <dl className="mt-1.5 space-y-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <dt className="text-[#9aa0a8] light:text-slate-600">engine executes</dt>
                    <dd><Yes value={row.engine_executable === true} /></dd>
                  </div>
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <dt className="text-[#9aa0a8] light:text-slate-600">can drive a button</dt>
                    <dd><Yes value={opcodeWiresButton(row)} /></dd>
                  </div>
                  {row.covenant_era_overlay ? (
                    <div>
                      <dt className="text-[#9aa0a8] light:text-slate-600">covenant-era overlay</dt>
                      <dd className="mt-0.5 break-words text-[#e6e8ed] light:text-slate-700"><OverlayName overlay={row.covenant_era_overlay} /></dd>
                    </div>
                  ) : null}
                </dl>
              </li>
            ))}
          </ul>
          <div className={`mt-3 overflow-x-auto rounded-2xl border border-white/[0.08] light:border-slate-200 ${narrowed ? 'hidden md:block' : 'hidden'}`}>
            <table className="w-full border-collapse text-left text-xs">
              <caption className="sr-only">
                Every byte the disassembler classifies, with the name it decodes to, its class,
                whether the pinned engine executes it, whether that opcode can drive a spend
                button when a redeem script contains its pattern, and the covenant-era overlay
                name where one is published.
              </caption>
              <thead>
                <tr className="text-[#9aa0a8] light:text-slate-600">
                  <th scope="col" className="px-3 py-2.5 font-medium">byte</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">hex</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">name</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">class</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">engine executes</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">can drive a button</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">covenant-era overlay</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => (
                  <tr key={row.byte} className={`border-t border-white/[0.06] light:border-slate-200 ${picked === row.byte ? 'bg-[#49eacb]/10' : ''}`}>
                    <td className="px-3 py-2 font-mono text-[#d7dbe2] light:text-slate-700">{row.byte}</td>
                    <td className="px-3 py-2 font-mono text-[#d7dbe2] light:text-slate-700">{row.hex}</td>
                    <td className="px-3 py-2 font-mono text-white light:text-slate-900">{row.name}{row.also_known_as?.length ? ` / ${row.also_known_as.join(', ')}` : ''}</td>
                    <td className="px-3 py-2 text-[#9aa0a8] light:text-slate-600">{row.class}</td>
                    <td className="px-3 py-2"><Yes value={row.engine_executable === true} /></td>
                    <td className="px-3 py-2"><Yes value={opcodeWiresButton(row)} /></td>
                    <td className="px-3 py-2 break-words text-[#9aa0a8] light:text-slate-600">
                      <OverlayName overlay={row.covenant_era_overlay} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {visible.length === 0 ? (
            <p className="mt-3 text-[13px] text-[#d7dbe2] light:text-slate-700">
              No byte matches that filter.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const ATLAS_NAV = [
  { href: '#atlas-opcodes', label: 'Opcodes' },
  { href: '#atlas-mainnet', label: 'On Kaspa' },
  { href: '#atlas-gated', label: 'Refused' },
  { href: '#atlas-payload', label: 'Payload' },
  { href: '#atlas-inventory', label: 'Builders' },
];

function SpecLine({ label, children }) {
  return (
    <p className="mt-2 text-[12px] leading-relaxed text-[#9aa0a8] light:text-slate-600">
      <span className="text-[#c5cad3] light:text-slate-700">{label} </span>
      {children}
    </p>
  );
}

export default function Atlas({ atlas = ATLAS_CORE, loadOpcodes = loadOpcodeTable, embedded = false }) {
  const meta = atlas?._atlas ?? {};
  const roster = atlas?.kind_roster ?? {};
  const pin = atlas?.mainnet_pin ?? {};
  const engine = atlas?.engine ?? {};
  const grammar = atlas?.payload_grammar ?? {};
  const abi = atlas?.compiler_abi ?? {};
  const goldens = atlas?.satisfier_goldens ?? {};
  const builders = atlas?.builder_variants ?? {};

  const live = mainnetKinds(atlas);
  const gated = gatedKinds(atlas);
  const reconciliation = mainnetPinReconciliation(atlas);
  const gatedTally = statusTally(atlas, gated);
  const deploy = grammar.deploy_payload ?? {};
  const wrapper = grammar.p2sh_wrapper ?? {};
  const commitment = grammar.commitment_check ?? {};

  const kindSections = (
    <>
            <section aria-labelledby="atlas-mainnet">
              <SectionHeading
                id="atlas-mainnet"
                eyebrow="What you can deploy today"
                title={`${live.length} of the ${roster.count} covenant kinds are allowed on the live network`}
              >
                <p>
                  These are the kinds the deploy pin admits on mainnet. The pin lives in{' '}
                  <Mono>{pin.source}</Mono> and this page reads it; it is not a description of the
                  pin, it is the pin&apos;s own list. This list is the deploy pin. Build products
                  are a separate list of 15.
                </p>
                {pin.rule ? (
                  <p className="font-medium text-white light:text-slate-900">{pin.rule}</p>
                ) : null}
              </SectionHeading>

              {reconciliation.unlisted.length > 0 ? (
                <div className="mb-5 rounded-2xl border border-amber-300/30 bg-amber-400/10 px-4 py-3" role="alert">
                  <p className="text-[14px] leading-relaxed text-amber-100 light:text-amber-800">
                    {reconciliation.unlisted.length} entr
                    {reconciliation.unlisted.length === 1 ? 'y' : 'ies'} on the deploy pin match no
                    covenant kind in the roster, so this page cannot show{' '}
                    {reconciliation.unlisted.length === 1 ? 'it' : 'them'}.
                  </p>
                  <ul className="mt-2 flex flex-wrap gap-2">
                    {reconciliation.unlisted.map((entry) => (
                      <li key={entry} className="rounded-full border border-amber-200/30 px-3 py-1">
                        <Mono>{entry}</Mono>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {reconciliation.unpinned.length > 0 ? (
                <p className="mb-4 text-[14px] text-amber-200 light:text-amber-700" role="alert">
                  {reconciliation.unpinned.length} kind
                  {reconciliation.unpinned.length === 1 ? '' : 's'} below claim mainnet capability that
                  no pin entry accounts for. Treat the pin as the answer.
                </p>
              ) : null}

              <ul className="mb-5 flex flex-wrap gap-x-5">
                {reconciliation.covered.map((entry) => (
                  <li key={entry}>
                    <span className="inline-flex min-h-11 items-center font-mono text-[13px] text-[#9aa0a8] light:text-slate-500">
                      {entry}
                    </span>
                  </li>
                ))}
              </ul>

              <div>
                {live.map((kind) => (
                  <KindCard key={kind.id} atlas={atlas} kind={kind} tone="live" />
                ))}
              </div>
            </section>

            <section aria-labelledby="atlas-gated">
              <SectionHeading
                id="atlas-gated"
                eyebrow="Recognised, executable, refused on mainnet"
                title={`${gated.length} more covenant kinds the engine understands but the live network will not take`}
              >
                <p>
                  These are not sketches. Each one is decompiled, executed against the pinned script
                  engine in the backend&apos;s own tests, and refused at deploy time anyway, because it
                  is not on the pin above. The refusal is fail-closed: it is a list of what is allowed,
                  so a kind nobody has thought about is blocked by default rather than let through by
                  default.
                </p>
                <p>
                  How that claim holds up, counted across these {gated.length} kinds rather than
                  asserted:
                </p>
              </SectionHeading>

              <ul className="mb-5 border-t border-white/10 light:border-slate-200">
                {gatedTally.map((row) => (
                  <li
                    key={row.key}
                    className="border-b border-white/10 py-3 light:border-slate-200"
                  >
                    <p className="font-mono text-[15px] tabular-nums text-white light:text-slate-900">
                      {row.yes}<span className="text-[#8b919a]"> / {row.total}</span>
                    </p>
                    <p className="mt-1 text-[14px] text-[#d7dbe2] light:text-slate-700">{row.label}</p>
                    {row.rule ? (
                      <p className="mt-1 text-[13px] leading-relaxed text-[#9aa0a8] light:text-slate-600">{row.rule}</p>
                    ) : null}
                  </li>
                ))}
              </ul>

              <div>
                {gated.map((kind) => (
                  <KindCard key={kind.id} atlas={atlas} kind={kind} tone="gated" />
                ))}
              </div>
            </section>

            <section aria-labelledby="atlas-payload">
              <SectionHeading
                id="atlas-payload"
                eyebrow="Verify a deployment by hand"
                title="Payload grammar"
              >
                <p>
                  Enough to check a deployment against the chain without trusting Covex to tell you
                  what it says.
                </p>
              </SectionHeading>

              <div className="border-t border-white/10 light:border-slate-200 lg:grid lg:grid-cols-2">
                <article className="border-b border-white/10 py-5 light:border-slate-200 lg:border-r lg:pr-8">
                  <h3 className="text-[15px] font-semibold text-white light:text-slate-900">Deploy payload</h3>
                  <p className="mt-2 break-all font-mono text-[15px] text-[#d7dbe2] light:text-slate-800">{deploy.prefix_hex}</p>
                  <p className="mt-2 text-[14px] leading-relaxed text-[#c5cad3] light:text-slate-700">{deploy.rule}</p>
                  <SpecLine label="Source"><Mono>{deploy.source}</Mono></SpecLine>
                </article>

                <article className="border-b border-white/10 py-5 light:border-slate-200 lg:pl-8">
                  <h3 className="text-[15px] font-semibold text-white light:text-slate-900">Script wrapper</h3>
                  <p className="mt-2 break-all font-mono text-[15px] text-[#d7dbe2] light:text-slate-800">
                    {wrapper.starts_with_hex}
                    <span className="text-[#6b7280]">, </span>
                    {wrapper.ends_with_hex}
                  </p>
                  <p className="mt-2 text-[14px] leading-relaxed text-[#c5cad3] light:text-slate-700">{wrapper.rule}</p>
                  <p className="mt-2 text-[13px] leading-relaxed text-[#9aa0a8] light:text-slate-600">
                    {Array.isArray(wrapper.wrapped_len_range) ? (
                      <>Wrapped length <Mono>{wrapper.wrapped_len_range.join(' to ')}</Mono>. </>
                    ) : null}
                    {Array.isArray(wrapper.opcode_shape) ? (
                      <>Shape <Mono>{wrapper.opcode_shape.join(' ')}</Mono>.</>
                    ) : null}
                  </p>
                  {Array.isArray(wrapper.sources) ? (
                    <SpecLine label="Sources">
                      {wrapper.sources.map((s, i) => (
                        <span key={s}>{i > 0 ? ', ' : ''}<Mono>{s}</Mono></span>
                      ))}
                    </SpecLine>
                  ) : null}
                </article>

                <article className="border-b border-white/10 py-5 light:border-slate-200 lg:border-b-0 lg:border-r lg:pr-8">
                  <h3 className="text-[15px] font-semibold text-white light:text-slate-900">Commitment check</h3>
                  <p className="mt-2 text-[14px] leading-relaxed text-[#c5cad3] light:text-slate-700">
                    Accepted lengths <Mono>{(commitment.accepted_lengths ?? []).join(', ')}</Mono>.
                  </p>
                  <ul className="mt-2 space-y-1">
                    {(commitment.pinned_bytes ?? []).map((b) => (
                      <li key={b.index} className="font-mono text-[13px] text-[#d7dbe2] light:text-slate-700">
                        [{b.index}] = {b.byte}
                      </li>
                    ))}
                  </ul>
                  <SpecLine label="Source"><Mono>{commitment.source}</Mono></SpecLine>
                </article>

                <article className="py-5 lg:pl-8">
                  <h3 className="text-[15px] font-semibold text-white light:text-slate-900">Compiler ABI</h3>
                  <p className="mt-2 text-[14px] leading-relaxed text-[#c5cad3] light:text-slate-700">
                    Entry keyword <Mono>{abi.entry_keyword}</Mono>.
                  </p>
                  <SpecLine label="Output keys"><Mono>{(abi.output_schema_keys ?? []).join(', ')}</Mono></SpecLine>
                  <SpecLine label="Decoded parameter types"><Mono>{(abi.decoded_param_types_observed ?? []).join(', ')}</Mono></SpecLine>
                  <SpecLine label="Source"><Mono>{abi.source}</Mono></SpecLine>
                </article>
              </div>
            </section>

    </>
  );
  if (embedded) return <div className="atlas-embedded space-y-24">{kindSections}</div>;

  return (
    <div className="relative pb-24">
      <div className="mx-auto w-full max-w-[88rem] px-4 sm:px-6">
        <header className="max-w-3xl pt-10 sm:pt-14">
          <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">Covenant kinds</p>
          <h1 className="h-display text-white light:text-slate-900">
            Covenant kinds on <span className="text-kaspa-green light:text-teal-700">Kaspa</span>
          </h1>
          <p className="lede mt-5 max-w-2xl">
            The disassembler classifies every script byte. This page is generated from the repository. It names which bytes run, which covenant kinds the live network takes, and the payload shape you need to verify a deployment by hand.
          </p>
          <div className="mt-5 flex items-start gap-8">
            <Stat value={live.length} label="Kinds on Kaspa" />
            <Stat value={gated.length} label="Kinds refused" />
            <Stat value={atlas?.opcodes?.count ?? ''} label="Opcode bytes" />
          </div>
        </header>
        <div className="mt-16 lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:items-start lg:gap-10">
          <aside className="lg:sticky lg:top-[88px] lg:self-start lg:pr-2">
            <nav aria-label="Atlas sections" className="border-t border-white/10 light:border-slate-200">
              {ATLAS_NAV.map((item) => (
                <a
                  key={item.href}
                  href={item.href}
                  className="flex min-h-11 items-center border-b border-white/10 text-[14px] text-[#c5cad3] outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-white/30 light:border-slate-200 light:text-slate-700"
                >
                  {item.label}
                </a>
              ))}
            </nav>
            {Array.isArray(meta.sources) && meta.sources.length > 0 ? (
              <details className="mt-4">
                <summary className="min-h-11 py-3.5 text-xs text-[#f7f8fa] cursor-pointer hover:text-[#49eacb] light:text-slate-700 light:hover:text-teal-700">
                  The {meta.sources.length} sources it is generated from
                </summary>
                <div className="space-y-3 pb-3">
                  <p className="text-[13px] leading-relaxed text-[#d7dbe2] light:text-slate-700">
                    Nothing on this page is written by hand. Every row is read out of the document{' '}
                    <Mono>{meta.generated_by}</Mono> writes from the sources below, which{' '}
                    <Mono>{meta.drift_gate}</Mono> byte-compares against a fresh regeneration on every check
                    run. A second check compares the copy this page reads with that document, byte for byte.
                  </p>
                  {meta.rule ? (
                    <p className="text-[12px] leading-relaxed text-[#9aa0a8] light:text-slate-600">{meta.rule}</p>
                  ) : null}
                  <ul className="space-y-1">
                    {meta.sources.map((s) => (
                      <li key={s}><Mono>{s}</Mono></li>
                    ))}
                  </ul>
                </div>
              </details>
            ) : null}
          </aside>

          <div className="mt-10 space-y-24 lg:mt-0">
            <section aria-labelledby="atlas-opcodes">
              <SectionHeading
                id="atlas-opcodes"
                eyebrow="The script engine"
                title={`All ${atlas?.opcodes?.count ?? ''} bytes, and which of them run`}
              >
                <p>
                  Kaspa names every opcode in this table. Engine executes is a status on each byte. It is not the list.
                </p>
                <p>
                  Engine: <Mono>{engine.dependency}</Mono>, pinned in <Mono>{engine.source}</Mono>.
                </p>
                <details>
                  <summary className="inline-flex min-h-11 cursor-pointer items-center text-[13px] font-semibold text-[#49eacb] hover:text-[#7df6e0]">
                    How these bytes are classified
                  </summary>
                  <div className="mt-1 space-y-3 text-[14px] leading-relaxed text-[#d7dbe2] light:text-slate-700">
                    {engine.note ? <p>{engine.note}</p> : null}
                    {atlas?.opcodes?.catalog_rule ? (
                      <p>{atlas.opcodes.catalog_rule}</p>
                    ) : null}
                    {atlas?.opcodes?.engine_executable_rule ? (
                      <p>{atlas.opcodes.engine_executable_rule}</p>
                    ) : null}
                    {atlas?.opcodes?.covenant_era_overlay_rule ? (
                      <p>{atlas.opcodes.covenant_era_overlay_rule}</p>
                    ) : null}
                  </div>
                </details>
              </SectionHeading>
              <div className="border-t border-white/10 pt-4 light:border-slate-200">
                <OpcodeTable atlas={atlas} loadOpcodes={loadOpcodes} />
              </div>
            </section>

            {kindSections}

            <section aria-labelledby="atlas-inventory">
              <SectionHeading
                id="atlas-inventory"
                eyebrow="The complete map"
                title={`${builders.count ?? ''} builder variants, ${goldens.vector_count ?? ''} cross-language satisfier vectors`}
              >
                {builders.note ? <p>{builders.note}</p> : null}
                <p className="text-[13px] text-[#9aa0a8] light:text-slate-600">
                  Builder variants from <Mono>{builders.source}</Mono>
                  {goldens.file ? <> ; satisfier vectors from <Mono>{goldens.file}</Mono></> : null}.
                </p>
              </SectionHeading>

              <ul aria-label="Builder variants" className="space-y-3 md:hidden">
                {(builders.variants ?? []).map((v) => (
                  <li key={v.variant} className="border-b border-white/10 py-3 text-xs light:border-slate-200">
                    <p className="font-mono text-[14px] font-semibold text-white light:text-slate-900">{v.variant}</p>
                    <dl className="mt-2 space-y-2">
                      <div>
                        <dt className="text-[#9aa0a8] light:text-slate-600">kind id format</dt>
                        <dd className="mt-0.5 break-all font-mono text-[#d7fff6] light:text-slate-700">{v.kind_id_format}</dd>
                      </div>
                      <div>
                        <dt className="text-[#9aa0a8] light:text-slate-600">{humanizeKey('decompile_recognized')}</dt>
                        <dd className="mt-0.5"><Yes value={v.decompile_recognized === true} /></dd>
                      </div>
                      <div>
                        <dt className="text-[#9aa0a8] light:text-slate-600">enforcement reality</dt>
                        <dd className="mt-0.5 break-words text-[#d7dbe2] light:text-slate-700">{v.reality}</dd>
                      </div>
                    </dl>
                  </li>
                ))}
              </ul>
              <div className="hidden md:block overflow-x-auto border-t border-white/10 light:border-slate-200">
                <table className="w-full border-collapse text-left text-[13px]">
                  <caption className="sr-only">
                    Every builder variant the backend can emit, its kind-id format, and whether the
                    decompiler has a verified path back to it.
                  </caption>
                  <thead>
                    <tr className="text-[13px] text-[#8b919a] light:text-slate-600">
                      <th scope="col" className="px-4 py-3 font-semibold">variant</th>
                      <th scope="col" className="px-4 py-3 font-semibold">kind id format</th>
                      <th scope="col" className="px-4 py-3 font-semibold">{humanizeKey('decompile_recognized')}</th>
                      <th scope="col" className="px-4 py-3 font-semibold">enforcement reality</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(builders.variants ?? []).map((v) => (
                      <tr key={v.variant} className="border-t border-white/[0.06] light:border-slate-200">
                        <td className="px-4 py-3 font-mono font-semibold text-white light:text-slate-900">{v.variant}</td>
                        <td className="px-4 py-3 font-mono text-[#d7fff6] light:text-slate-700">{v.kind_id_format}</td>
                        <td className="px-4 py-3"><Yes value={v.decompile_recognized === true} /></td>
                        <td className="px-4 py-3 text-[#c5cad3] light:text-slate-600">{v.reality}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <p className="border-t border-white/10 pt-6 text-[15px] leading-relaxed text-[#c5cad3] light:border-slate-200 light:text-slate-700">
              <Link to="/sandbox" className="inline-flex min-h-11 items-center text-white underline-offset-4 hover:underline light:text-slate-900">
                Write a covenant
              </Link>
              , or read{' '}
              <Link to="/readme" className="inline-flex min-h-11 items-center text-white underline-offset-4 hover:underline light:text-slate-900">
                how Covex works
              </Link>
              .
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
