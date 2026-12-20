import { rememberCompile, refreshAssociated } from '../lib/studioAssociation.js';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import './buildPolish.css';
import { Link, useLocation } from 'react-router-dom';
import { ArrowLeft, KeyRound, Terminal, Activity, PanelRight, Wallet, Wrench, Users, Coins, Clock, GitBranch, Hash, Layers, Code2, BookOpen, ChevronRight, ChevronDown, Plus, Search, X } from '../lib/routeIcons.js';
import { SourceTitle } from '../components/TerminalBar.jsx';
import SourceFiles from '../components/SourceFiles.jsx';
import OpcodeCatalog from '../components/OpcodeCatalog.jsx';
import '../components/sourceWorkspace.css';
import SilverTerminal from '../components/SilverTerminal';
import SilverReference from '../components/SilverReference';
import { compiledReceiverBound } from '../lib/receiverBinding';
import { saveBuildCompile } from '../lib/studioEntries.js';
import { saveSourceDraft,sourceLanguages } from '../lib/sourceProject.js';
import DaaCalculator from '../components/DaaCalculator';
import PendingPaymentNotice from '../components/PendingPaymentNotice';
import './buildDesk.css';
import { useWallet } from '../components/WalletContext';
import {
  setResolution,
  declaredResolution,
  declaredKeys,
  declaredThreshold,
  hasCovenantBlock,
} from '../lib/silverSource';
import { BUILD_FUNCTIONS, BUILD_GROUPS, applyBuildFunction, resolveBuildValues } from '../lib/buildFunctions';
import { applyResolution } from '../lib/resolutionRule.js';
import ResultSettings from '../components/ResultSettings.jsx';

const RULE_TABS = Object.freeze([...BUILD_GROUPS, { id: 'all', label: 'Every opcode' }]);
import { compilingOpcodeButtons } from '../lib/buildOpcodeButtons';
import PALETTE_OPCODES from '../lib/buildPaletteOpcodes.json';
import { SILVERC_REFUSED } from '../lib/silvercPolicy';
import { ZK_COMMENT_REFUSAL, sourceHasProofCheck, sourceWithoutProofCheck } from '../lib/zkProofGate';
import { readSandboxDraft, writeSandboxDraft } from '../lib/editorDraft';
import ArgentPanel from '../components/ArgentPanel.jsx';
import './studioCraft.css';
import './buildTerminal.css';
import BuildLockPanel from '../components/BuildLockPanel.jsx';
import BuildCompileReview from '../components/BuildCompileReview.jsx';
import BuildReviewPanel from '../components/BuildReviewPanel.jsx';
const Inspector=lazy(()=>Promise.all([import('./LogicInspector.jsx'),import('./logicStudio.css')]).then(([module])=>({default:module.CompiledInspector})));
const SourceWorkspace = lazy(() => import('../components/SourceWorkspace.jsx'));
import BuildCustomFund from '../components/BuildCustomFund.jsx';
import BuildClaim from '../components/BuildClaim.jsx';
import BuildTestBench from '../components/BuildTestBench.jsx';
import CovenantSiteRail from '../components/CovenantSiteRail.jsx';
import { decodeBuildShare } from '../lib/buildStory.js';
import { EXECUTABLE_OPCODES, OPCODE_FAMILIES, opcodeFamily, writeOpcode } from '../lib/opcodeScript.js';
import { opcodeCoverage } from '../lib/opcodeCoverage.js';

// The device records and their lobby load only when that fold opens.

// The Build page (owner directive 2026-08-13): ONE clean SilverScript workspace.
// You write the covenant, Covex compiles it via the real /api/compile pipeline,
// and one add-on section (Add Oracle) rewrites the source in the editor
// the moment they are toggled. No assistant, no templates, no catalog, no
// guided phases, no tour: examples return later, one by one, as reference
// material.
//
// HONESTY (do not soften): the add-on section sets the DECLARED resolution mode
// carried in compiled metadata (backend/src/compiler.rs parses the resolution and
// key directives). The directives do not select a RedeemKind. The exact kind deployed
// on-chain may bind a configured signature, committed outcome hashes, or neither.

// One add-on section: a labelled switch plus an optional key field. The section
// owns no source state; it reports intent upward and renders what the source
// declares, so hand-edits to the directives stay in charge.
function AddOnSection({ title, active, onToggle, keyLabel, keyValue, onKeyChange, keyPlaceholder, disabled = false, children }) {
  const hasKeyField = typeof onKeyChange === 'function' && keyLabel;
  return (
    <section
      className={`rounded-2xl border p-4 sm:p-5 transition-colors ${active ? 'border-[#49eacb]/40 bg-[#49eacb]/[0.05] light:border-emerald-600 light:bg-emerald-50' : 'border-white/15 bg-[#0c0e14] light:border-slate-200 light:bg-white'}`}
    >
      <div className="flex items-center justify-between gap-3 mb-3">
        <h2 className="text-[16px] font-bold tracking-tight text-[#49eacb] light:text-emerald-800">{title}</h2>
        <button
          type="button"
          role="switch"
          aria-checked={active}
          onClick={onToggle}
          disabled={disabled}
          className={`covex-switch${active ? ' is-on' : ''} relative inline-flex h-6 w-11 shrink-0 before:absolute before:-inset-x-0 before:-inset-y-[10px] before:content-[''] items-center rounded-full border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/60 disabled:cursor-not-allowed disabled:opacity-50 light:disabled:opacity-60`}
        >
          <span className="sr-only">{disabled ? `${title} is unavailable for this source` : active ? `Remove ${title}` : `Enable ${title}`}</span>
          <span aria-hidden="true" className={`covex-switch-thumb inline-block h-[18px] w-[18px] rounded-full shadow transform transition-transform ${active ? 'translate-x-[22px]' : 'translate-x-[3px]'}`} />
        </button>
      </div>
      <div className="text-[13px] text-[#f7f8fa] light:text-slate-700 leading-relaxed">{children}</div>
      {active && hasKeyField && (
        <div className="mt-3">
          <label className="block text-[10px] uppercase tracking-wider text-[#f7f8fa] light:text-slate-600 mb-1">{keyLabel}</label>
          <input
            type="text"
            value={keyValue}
            onChange={(e) => onKeyChange(e.target.value)}
            aria-label={keyLabel}
            placeholder={keyPlaceholder}
            spellCheck={false}
            autoComplete="off"
            className="w-full h-9 px-3 rounded-lg border border-white/10 light:border-slate-200 bg-black/30 light:bg-white font-mono text-[12px] text-white light:text-slate-900 placeholder:text-[#f7f8fa]/60 light:placeholder:text-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50"
          />
        </div>
      )}
    </section>
  );
}

function composeAdded(rules, base = '') {
  let source = base;
  // Result settings carry their own state and entries, so they go in after every other rule and
  // the other rules keep adding to their own entries.
  const isResult = (rule) => rule.id === 'oracle' && rule.values?.resolution?.attest === 'value';
  const ordered = [...rules.filter((r) => !isResult(r)), ...rules.filter(isResult)];
  for (const rule of ordered) {
    const fn = BUILD_FUNCTIONS.find((item) => item.id === rule.id);
    if (!fn) continue;
    const check = resolveBuildValues(fn, rule.values);
    if (!check.ok) return { ok: false, error: check.error, source };
    if (isResult(rule)) {
      const r = applyResolution(source, rule.values.resolution);
      if (!r.ok) return { ok: false, error: r.error, source };
      source = r.source;
      continue;
    }
    source = applyBuildFunction(source, rule.id, rule.values);
  }
  return { ok: true, error: '', source };
}

function RuleFields({ chosen, values, error, onValue, onAdd, onRemove }) {
  const fields = chosen.fields || [];
  const columns = fields.length > 1;
  return (
    <div className="mt-3 pt-1">
      <p className="max-w-3xl text-[15px] leading-relaxed text-[#f7f8fa] light:text-slate-800">{chosen.detail}</p>
      {fields.length > 0 ? (
        <div className={`mt-4 grid grid-cols-1 gap-3 ${columns ? 'sm:grid-cols-2' : ''}`}>
          {fields.map((field) => (
            <label key={field.id} className={`block min-w-0 ${field.kind === 'hex32' ? 'sm:col-span-2' : ''} ${!columns && field.kind !== 'hex32' ? 'max-w-[240px]' : ''}`}>
              <span className="mb-1.5 block text-[11px] font-bold uppercase tracking-[0.14em] text-[#49eacb] light:text-emerald-800">{field.label}</span>
              <input
                value={values[field.id] ?? field.default}
                onChange={(e) => onValue(field.id, e.target.value)}
                inputMode={field.kind === 'hex32' ? 'text' : 'decimal'}
                spellCheck={false}
                autoCapitalize="none"
                className="h-12 w-full rounded-xl border border-white/15 bg-black/50 px-3 font-mono text-[14px] text-white outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50 light:border-slate-300 light:bg-white light:text-slate-900"
              />
              {field.help && <span className="mt-1.5 block text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-700">{field.help}</span>}
            </label>
          ))}
        </div>
      ) : chosen.settings ? null : (
        <p className="mt-3 text-[13px] text-[#f7f8fa] light:text-slate-700">Edit this condition directly in the source.</p>
      )}
      {error && (
        <p className="mt-3 text-[13px] leading-relaxed text-amber-200 light:text-amber-800" role="alert">{error}</p>
      )}
      <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        {onRemove ? (
          <button
            type="button"
            onClick={onRemove}
            className="covex-btn-ghost shrink-0 focus-visible:ring-2 focus-visible:ring-kaspa-green/50"
          >
            Remove
          </button>
        ) : (
          <button
            type="button"
            onClick={onAdd}
            className="covex-btn-mint shrink-0 gap-2 focus-visible:ring-2 focus-visible:ring-white/70"
          >
            <Plus size={16} aria-hidden="true" />
            Add to the script
          </button>
        )}
      </div>
    </div>
  );
}

const GROUP_ICONS = { keys: KeyRound, together: Users, tx: Coins, time: Clock, logic: GitBranch, data: Hash, paths: Layers, all: Code2 };

function RulePanel({ needsValues, groupId, onGroup, ruleId, values, error, onChoose, onValue, onAdd, onWire, onScriptOpcode }) {
  const [query, setQuery] = useState('');
  const [byteQuery, setByteQuery] = useState('');
  const search = useRef(null);
  const back = useRef(null);
  const compilingRef = useRef(null);
  const executableRef = useRef(null);
  const showGroups = () => {
    setQuery('');
    onGroup('');
    if (compilingRef.current) compilingRef.current.open = false;
    if (executableRef.current) executableRef.current.open = false;
    search.current?.focus();
  };
  const q = query.trim().toLowerCase();
  useEffect(() => {
    if (q && compilingRef.current) compilingRef.current.open = true;
  }, [q]);
  const listed = BUILD_FUNCTIONS.filter((fn) => fn.id !== 'ticket-draw');
  const opcodeButtons = compilingOpcodeButtons();
  const rules = q
    ? listed.filter((fn) => {
      const opcodes = (PALETTE_OPCODES.rules[fn.id]?.opcodes || []).join(' ');
      return `${fn.label} ${fn.detail} ${opcodes}`.toLowerCase().includes(q);
    })
    : groupId && groupId !== 'all'
      ? listed.filter((fn) => fn.group === groupId)
      : [];
  const counts = new Map(RULE_TABS.map((group) => [
    group.id,
    group.id === 'all' ? listed.length : listed.filter((fn) => fn.group === group.id).length,
  ]));
  const chips = opcodeButtons.filter((button) => {
    const blob = `${button.name} ${button.fn.label} ${button.fn.detail}`.toLowerCase();
    if (q) return blob.includes(q);
    if (!groupId || groupId === 'all') return true;
    return button.fn.group === groupId;
  });
  const chosen = rules.find((fn) => fn.id === ruleId);
  const groupLabelOf = (id) => BUILD_GROUPS.find((group) => group.id === id)?.label || '';
  return (
    <section aria-label="Rule library" className="build-rule-panel scroll-mt-36 flex flex-col gap-4">
      <div className="flex flex-col gap-3">
        <div className="relative">
          <Search size={16} className="pointer-events-none absolute left-4 top-1/2 z-10 -translate-y-1/2 text-[#49eacb]" aria-hidden="true" />
          <label className="block">
            <span className="sr-only">Find a rule</span>
            <input
              ref={search}
              onKeyDown={(event) => { if (event.key === 'Escape') showGroups(); }}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find a rule"
              className="h-11 w-full rounded-xl border border-white/15 bg-black/40 pl-11 pr-20 text-[15px] text-[#f7f8fa] outline-none placeholder:text-[#c5c8ce] focus-visible:ring-2 focus-visible:ring-kaspa-green/50 light:border-slate-300 light:bg-slate-50 light:text-slate-900"
            />
          </label>
          {query ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-1.5 top-1/2 inline-flex h-8 -translate-y-1/2 items-center rounded-xl px-3 text-[12px] font-semibold text-[#f7f8fa] outline-none hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-kaspa-green/50 light:text-slate-800 light:hover:bg-slate-200"
            >
              Clear
            </button>
          ) : null}
        </div>
        {q || groupId ? (
          <button type="button" ref={back} className="rule-back" onClick={showGroups}>
            <ArrowLeft size={16} aria-hidden="true" />
            All groups
            <span>{q ? rules.length + (rules.length === 1 ? ' result' : ' results') : groupId === 'all' ? 'Opcodes' : groupLabelOf(groupId)}</span>
          </button>
        ) : (
          <div className="rule-library" role="group" aria-label="Rule groups">
            {RULE_TABS.map((group) => {
              const Icon = GROUP_ICONS[group.id] || Code2;
              const count = group.id === 'all' ? EXECUTABLE_OPCODES.length : counts.get(group.id);
              return (
                <button type="button" key={group.id} data-rule-group={group.id}
                  onClick={() => {
                    onGroup(group.id);
                    if (compilingRef.current) compilingRef.current.open = group.id === 'all';
                    requestAnimationFrame(() => back.current?.focus({ preventScroll: true }));
                  }}>
                  <Icon size={17} aria-hidden="true" />
                  <span>{group.label}</span>
                  <span className="rule-count">{count}</span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              );
            })}
          </div>
        )}
      </div>
      {chosen && needsValues && chosen.fields?.length ? (
        <div className="rule-required">
          <strong>{chosen.label}</strong>
          <RuleFields chosen={chosen} values={values} error={error} onValue={onValue} onAdd={onAdd} />
        </div>
      ) : error ? <p role="alert" className="rule-warning">{error}</p> : null}
      {rules.length > 0 ? (
        <div className="build-rule-board">
          {rules.map((fn) => {
            const on = fn.id === ruleId;
            const groupLabel = groupLabelOf(fn.group);
            return (
              <button
                key={fn.id}
                type="button"
                data-build-rule={fn.id}
                aria-pressed={on}
                onClick={() => {
                  onChoose(fn);
                  onWire?.(fn);
                }}
                className={`build-rule-card flex min-h-12 flex-col justify-center text-left outline-none focus-visible:ring-2 focus-visible:ring-white/70 max-lg:scroll-mb-36 ${on ? 'build-rule-on' : ''}`}
              >
                {q ? <span className="mb-0.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-[#49eacb]">{groupLabel}</span> : null}
                <span className="block min-w-0 text-[15px] font-bold leading-5 text-[#49eacb] light:text-emerald-800">{fn.label}</span>
                <span className="mt-1 text-[13px] leading-5 text-[#f7f8fa] light:text-slate-700">{fn.detail}</span>
              </button>
            );
          })}
        </div>
      ) : q ? (
        <p className="rounded-2xl border border-white/10 px-4 py-6 text-center text-[14px] leading-6 text-[#f7f8fa] light:border-slate-200 light:text-slate-800">No rule matches that.</p>
      ) : null}
      <details className="build-opcode-panel" hidden={!q && !groupId} ref={compilingRef} aria-label="Opcodes these rules compile">
        <summary className="build-fold-summary">
          <span className="min-w-0">
            <span className="build-fold-title" data-opcode-count={opcodeButtons.length}>
              {chips.length === opcodeButtons.length
                ? `${opcodeButtons.length} compiling opcodes`
                : `${chips.length} of ${opcodeButtons.length} compiling opcodes`}
            </span>
            <span className="build-fold-note">Each button writes a rule this compiler emits.</span>
          </span>
          <ChevronDown size={16} className="build-fold-chevron" aria-hidden="true" />
        </summary>
        <div className="build-fold-body">
          <p className="text-[13px] leading-5 text-[#c8c8cc] light:text-slate-700">
            Kaspa names 256 opcodes. These compiling opcodes are the compiler set, not that list.
          </p>
          <div className="build-opcode-board">
            {chips.map((button) => {
              const on = button.fn.id === ruleId;
              return (
                <button
                  key={button.name}
                  type="button"
                  data-opcode={button.name}
                  data-rule={button.fn.id}
                  data-insertable="true"
                  aria-pressed={on}
                  aria-label={`${button.name}, ${button.fn.label}`}
                  onClick={() => {
                    setQuery('');
                    onGroup(button.fn.group);
                    onChoose(button.fn);
                    onWire?.(button.fn);
                  }}
                  className={`covex-btn-chip font-mono text-[12px] whitespace-nowrap focus-visible:ring-2 focus-visible:ring-white/70 ${on ? 'is-on' : ''}`}
                >
                  {button.name}
                </button>
              );
            })}
          </div>
          {q && rules.length > 0 ? (
            <p className="mt-3 text-[13px] leading-5 text-[#c8c8cc] light:text-slate-700">{rules.length === 1 ? '1 rule' : `${rules.length} rules`}</p>
          ) : null}
        </div>
      </details>
      <div hidden={!q && !groupId}><ExecutableOpcodeList query={byteQuery} onQuery={setByteQuery} onPick={onScriptOpcode} panelRef={executableRef} /></div>
      <details className="group rounded-2xl border border-white/15 bg-transparent light:border-slate-200">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 text-[14px] font-bold text-white outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50 light:text-slate-900 sm:px-5 [&::-webkit-details-marker]:hidden">
          Compiler support and limits
          <ChevronDown size={16} className="shrink-0 text-[#49eacb] transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>
        <div className="space-y-3 px-4 pb-4 sm:px-5 sm:pb-5">
          <p className="text-[13px] leading-6 text-[#f7f8fa] light:text-slate-800">
            {listed.length} rules compile through silverc on Covex. Kaspa executes concatenation, multiply, and divide. Multiply and divide are rules on this page. {SILVERC_REFUSED.map((item) => item.sentence).join(' ')}
          </p>
          <p className="text-[13px] leading-6 text-[#f7f8fa] light:text-slate-800">
            A script on this page can name a small fixed set of keys. It cannot issue a token. Pay one named key and two-key escrow are locks on Fund. A pay list and a refreshing lock stay closed until those locks are prepared.
          </p>
        </div>
      </details>
    </section>
  );
}

function ExecutableOpcodeList({ query, onQuery, onPick, panelRef }) {
  const coverage = opcodeCoverage();
  const surface = new Map(coverage.rows.map((row) => [row.name, row.surface]));
  const [laneFilter, setLaneFilter] = useState('all');
  const q = query.trim().toLowerCase();
  const rows = EXECUTABLE_OPCODES.filter((row) => {
    if (laneFilter !== 'all' && surface.get(row.name) !== laneFilter) return false;
    if (!q) return true;
    return row.name.toLowerCase().includes(q) || row.hex.includes(q);
  });
  return (
    <details className="build-opcode-panel" ref={panelRef} aria-label="Executable opcodes" data-script-opcode-count={EXECUTABLE_OPCODES.length} data-silver-opcode-count={coverage.silver} data-script-only-count={coverage.script}>
      <summary className="build-fold-summary">
        <span className="min-w-0">
          <span className="build-fold-title">{EXECUTABLE_OPCODES.length} opcode encodings</span>
          <span className="build-fold-note">Five instructions always fail when reached.</span>
        </span>
        <ChevronDown size={16} className="build-fold-chevron" aria-hidden="true" />
      </summary>
      <div className="build-fold-body">
        <p className="text-[13px] leading-5 text-[#c8c8cc] light:text-slate-700">
          {coverage.silver} of these compile as SilverScript rules. The other {coverage.script} are opcode names you can type; Kaspa runs those bytes. Each button writes the opcode and shows its bytes. Disabled, reserved and illegal bytes are not offered.
        </p>
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Opcode surface">
          {[
            ['all', 'All 210'],
            ['silver', `${coverage.silver} SilverScript`],
            ['script', `${coverage.script} opcode names`],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              data-opcode-surface={id}
              aria-pressed={laneFilter === id}
              onClick={() => setLaneFilter(id)}
              className={`covex-btn-chip min-h-11 px-3 text-[13px] ${laneFilter === id ? 'is-on' : ''}`}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="mt-3 block">
          <span className="sr-only">Find an executable opcode</span>
          <input
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder="Find an opcode"
            className="h-11 w-full rounded-xl border border-white/15 bg-black/40 px-3 text-[15px] text-[#f7f8fa] outline-none placeholder:text-[#c5c8ce] focus-visible:ring-2 focus-visible:ring-kaspa-green/50 light:border-slate-300 light:bg-slate-50 light:text-slate-900"
          />
        </label>
        {OPCODE_FAMILIES.map((family) => {
          const members = rows.filter((row) => opcodeFamily(row.byte) === family);
          if (!members.length) return null;
          return (
            <details
              key={q ? `${family}:open` : family}
              className="build-opcode-family"
              data-opcode-family={family}
              {...(q ? { open: true } : {})}
            >
              <summary className="build-fold-summary">
                <span className="text-[12px] font-bold uppercase tracking-[0.14em] text-[#49eacb] light:text-emerald-800">
                  {family} <span className="font-mono font-normal normal-case tracking-normal text-[#c8c8cc] light:text-slate-600">{members.length}</span>
                </span>
                <ChevronDown size={14} className="build-fold-chevron" aria-hidden="true" />
              </summary>
              <div className="build-opcode-board">
                {members.map((row) => (
                  <button
                    key={row.hex}
                    type="button"
                    data-script-opcode={row.name}
                    title={`${row.name} ${row.hex}`}
                    onClick={() => onPick?.(row)}
                    className="covex-btn-chip font-mono text-[12px] whitespace-nowrap focus-visible:ring-2 focus-visible:ring-white/70"
                  >
                    {row.name}
                  </button>
                ))}
              </div>
            </details>
          );
        })}
        {q && rows.length === 0 ? (
          <p className="mt-3 text-[13px] leading-5 text-[#f7f8fa] light:text-slate-700">No opcode matches that.</p>
        ) : null}
      </div>
    </details>
  );
}

const workspaceViews = {
  script: ['Code', Code2], output: ['Output', Terminal], logic: ['Logic', GitBranch],
  test: ['Simulate', Activity], fund: ['Review & Fund', Wallet],
};

// Measure the space outside the source viewport. The terms strip, touch keys,
// search and inline diagnostics have different heights in each language.
function useEditorViewport(work, editing, wide, language) {
  useLayoutEffect(() => {
    if (!editing || !work.current) return;
    const container = work.current;
    const desk = container.closest('#build-desk');
    const stage = desk.parentElement;
    const terminal = container.querySelector('.bd-terminal');
    const viewport = window.visualViewport;
    let pending;
    const measure = () => {
      const field = [...terminal.querySelectorAll('.silver-scroll, .argent-scroll')].find(el => el.offsetHeight);
      if (!field) return;
      const available = Math.min(wide ? window.innerHeight : (stage.clientHeight || window.innerHeight), (viewport?.height || window.innerHeight) - (wide ? 0 : stage.getBoundingClientRect().top));
      const footer = desk.querySelector('.bd-tools > summary');
      const fixed = footer.getBoundingClientRect().bottom - desk.getBoundingClientRect().top - container.offsetHeight;
      // Results and constructor forms scroll below the source. Their content
      // must never resize the editor when a compile response arrives.
      const keys = terminal.querySelector('.desk-edit-keys')?.offsetHeight || 0;
      const overhead = Math.ceil(field.getBoundingClientRect().top - terminal.getBoundingClientRect().top) + keys + 1;
      const height = Math.max(136, Math.floor(available - fixed - overhead - 8));
      desk.style.setProperty('--bd-height', height + 'px');
      desk.style.setProperty('--bd-reference-height', (height + overhead) + 'px');
    };
    const schedule = () => { cancelAnimationFrame(pending); pending = requestAnimationFrame(measure); };
    const observer = new ResizeObserver(schedule);
    for (const el of [stage, desk, terminal]) observer.observe(el);
    viewport?.addEventListener('resize', schedule);
    measure();
    return () => {
      observer.disconnect();
      viewport?.removeEventListener('resize', schedule);
      cancelAnimationFrame(pending);
    };
  }, [work, editing, wide, language]);
}

function CursorPosition({work}) {
  const position = useRef(null);
  useLayoutEffect(() => {
    const target = work.current;
    if (!target) return;
    function update({detail,target:source}) {
      if (!source.offsetHeight) return;
      position.current.textContent = `Ln ${detail.line}, Col ${detail.column}`;
    }
    for (const source of target.querySelectorAll('.terminal-source[data-line]')) {
      update({detail:source.dataset,target:source});
    }
    target.addEventListener('covex:cursor', update);
    return () => target.removeEventListener('covex:cursor', update);
  }, [work]);
  return <span ref={position} className="bd-position">Ln 1, Col 1</span>;
}

export default function Sandbox({sourceProject=null}) {
  const navigationRef=useRef(null);
  const [pages]=useState(()=>sourceProject?.pages || {});
  const [states]=useState(()=>sourceProject?.states || {});
  const [witness,setWitness]=useState(()=>sourceProject?.witness || []);
  const [sourceName, setSourceName]=useState(()=>sourceProject?.name || 'Untitled source');
  const [saveError, setSaveError]=useState('');
  // THIS IS WHERE A PAYING CUSTOMER LANDS. Pricing.jsx ends a successful tier
  // payment with navigate('/premium'), and /premium is a redirect to
  // /sandbox?paid=1, so the pending-payment banner has to be mounted HERE or the
  // payer is shown a plain Build page with no acknowledgement that anything was
  // paid. It used to be mounted only inside the creator-only Terminal tab of a
  // covenant detail page, which no post-payment redirect goes anywhere near.
  const { address, appNetwork, networkMismatch } = useWallet();
  const location = useLocation();
  const claimFirst = location.hash === '#claim' || new URLSearchParams(location.search).has('claim');
  const [buildStage, setBuildStage] = useState('script');
  const [selection,mark] = useState(null);
  const [message,tell] = useState('');
  const [reference,showReference] = useState(true);
  const [wide,full] = useState(false);
  const previousView=useRef(null);
  useLayoutEffect(()=>{
    if (!wide) return;
    document.documentElement.classList.add('covex-source-focus');
    return ()=>document.documentElement.classList.remove('covex-source-focus');
  },[wide]);
  const changeFocus=()=>{
    if(!wide) {
      const stage=document.querySelector('.ide-picker-stage');
      const field=Array.from(work.current?.querySelectorAll('textarea:not([disabled])') || []).find(el=>el.offsetHeight);
      previousView.current={top:stage?.scrollTop,field,x:field?.scrollLeft,y:field?.scrollTop};
    }
    full(!wide);
  };
  useLayoutEffect(()=>{
    if(wide || !previousView.current)return;
    const last=previousView.current;
    previousView.current=null;
    const stage=document.querySelector('.ide-picker-stage');
    if(stage)stage.scrollTop=last.top;
    if(last.field?.isConnected && last.field.offsetHeight){
      last.field.focus({preventScroll:true});
      last.field.scrollLeft=last.x;
      last.field.scrollTop=last.y;
    }
  },[wide]);
  const [width,resize] = useState(340);
  const drawer = useRef(null);
  const work = useRef(null);
  const tools = useRef(null);
  const opcodes = useRef(null);
  const [small,narrow] = useState(()=>typeof window!=='undefined' && window.matchMedia?.('(max-width: 899px)').matches);
  useEffect(()=>{
    const media=window.matchMedia('(max-width: 899px)');
    const update=()=>{ narrow(media.matches); if(!media.matches) drawer.current?.close(); };
    update();
    media.addEventListener('change',update);
    const escape=e=>{
      if(e.key==='Escape' && !e.defaultPrevented && !drawer.current?.open && !document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]')) {
        if(tools.current?.open && tools.current.contains(e.target)){ tools.current.open=false; tools.current.querySelector('summary')?.focus(); }
        else full(false);
      }
    };
    document.addEventListener('keydown',escape);
    return ()=>{media.removeEventListener('change',update);document.removeEventListener('keydown',escape);};
  },[]);
  const legacyRule=new URLSearchParams(location.search).get('rule');
  const [ruleGroup, setRuleGroup] = useState(() => {
    const id = new URLSearchParams(location.search).get('rule') || '';
    const fn = BUILD_FUNCTIONS.find((item) => item.id === id && item.id !== 'ticket-draw');
    return fn?.group || '';
  });
  const [baseSource, setBaseSource] = useState('');
  const [addedRules, setAddedRules] = useState([]);
  const [constructId, setConstructId] = useState(() => {
    const id = new URLSearchParams(location.search).get('rule') || '';
    const fn = BUILD_FUNCTIONS.find((item) => item.id === id && item.id !== 'ticket-draw');
    return fn ? fn.id : '';
  });
  const openBuildStage = (stage) => {
    tell('');
    mark(stage==='logic' && lane==='script' ? navigationRef.current?.selected() : null);
    setBuildStage(stage);
    requestAnimationFrame(()=>{
      if(stage==='test'){
        const panel=document.querySelector('[data-testid="test-bench-fold"]');
        if(panel)panel.open=true;
      }
      if(stage==='script')work.current?.querySelector('textarea')?.focus({preventScroll:true});
      work.current?.scrollIntoView({block:'nearest'});
    });
  };
  const libraryRef=useRef(null);
  const [lane, setLane] = useState(sourceProject?.active==='script'?'script':'silver');
  const [example, setExample] = useState(null);
  const [exampleKey, setExampleKey] = useState(0);
  // Argent is a test compiler. Its panel turns Argent source into SilverScript for the editor below.
  const [compilerMode, setCompilerMode] = useState(() => sourceProject ? (sourceProject.active==='argent'?'argent':'silverscript') : (new URLSearchParams(location.search).get('compiler') === 'argent' ? 'argent' : 'silverscript'));
  const [agSource, setAgSource] = useState(sourceProject?.buffers.argent||'');
  const [autoCompileKey, setAutoCompileKey] = useState(0);
  const [argentLowered, setArgentLowered] = useState(false);
  const [scriptAssembleKey, setScriptAssembleKey] = useState(0);
  const insertScriptOpcode = (row) => {
    setRawCode((current) => writeOpcode(current, row, 'script'));
    resetOutput();
    setLane('script');
    setBuildStage('script');
    setScriptAssembleKey((n) => n + 1);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    requestAnimationFrame(() => {
      document.getElementById('build-editor')?.scrollIntoView({
        behavior: reduce ? 'auto' : 'smooth',
        block: 'start',
      });
    });
  };
  // THE source of truth is the editor buffer. The toggles below derive their
  // on/off state from what the source actually declares, so a hand-edited
  // directive and a toggled one can never disagree.
  const [silverCode, setSilverCode] = useState(() => {
    if(sourceProject) return sourceProject.buffers.silverscript;
    const shared = decodeBuildShare(new URLSearchParams(location.search).get('s'));
    if (shared) return shared;
    return readSandboxDraft()?.source || '';
  });
  // A raw instruction or compiler result must never replace a hand-written program.
  const [rawCode, setRawCode] = useState(sourceProject?.buffers.script||'');
  const [loweredCode, setLoweredCode] = useState('');
  const [code, setCode] = compilerMode === 'argent' ? [loweredCode, setLoweredCode]
    : lane === 'script' ? [rawCode, setRawCode] : [silverCode, setSilverCode];
  const activeFile=compilerMode==='argent'?'argent':lane==='script'?'script':'silverscript';
  const [storageFull, setStorageFull] = useState(false);
  useEffect(() => {
    if(!sourceProject) return;
    let error='';
    try {
      saveSourceDraft(appNetwork,sourceProject.id,{
        name:sourceName,active:activeFile,pages,states,witness,
        buffers:{silverscript:silverCode,argent:agSource,script:rawCode},
      });
    } catch (reason) { error=reason.message; }
    refreshAssociated(address,appNetwork,sourceProject.id);
    let current=true;
    queueMicrotask(()=>{if(current)setSaveError(error);});
    return ()=>{current=false;};
  },[address,activeFile,agSource,appNetwork,pages,rawCode,silverCode,sourceName,sourceProject,states,witness]);
  useEffect(() => {
    if(sourceProject) return;
    let failed = false;
    try {
      writeSandboxDraft({ source: silverCode });
      failed = Boolean(silverCode) && readSandboxDraft()?.source !== silverCode;
    } catch { failed = true; }
    let current = true;
    queueMicrotask(() => { if (current) setStorageFull(failed); });
    return () => { current = false; };
  }, [silverCode,sourceProject]);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('kind') || params.get('phase') !== 'logic') return undefined;
    setBuildStage('script');
    return undefined;
  }, [location.search]);
  useEffect(() => {
    if(sourceProject)return;
    const id = new URLSearchParams(location.search).get('rule');
    const fn = BUILD_FUNCTIONS.find((item) => item.id === id && item.id !== 'ticket-draw');
    if (!fn) return undefined;
    setConstructId(fn.id);
    setRuleGroup(fn.group);
    if (silverCode.trim() || compilerMode !== 'silverscript') return undefined;
    const next = {};
    for (const field of fn.fields || []) next[field.id] = field.default ?? '';
    const check = resolveBuildValues(fn, next);
    if (!check.ok) return undefined;
    setBaseSource('');
    setSilverCode(applyBuildFunction('', fn.id, next));
    setAddedRules([{ uid: `seed-${fn.id}`, id: fn.id, values: next }]);
    setBuildStage('script');
    return undefined;
    // Open-on-Build deep links write one compiling contract into an empty editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.search]);
  const [ruleValues, setRuleValues] = useState({});
  const [ruleError, setRuleError] = useState('');
  const [invalidEdit, setInvalidEdit] = useState('');
  const [needsValues, setNeedsValues] = useState(false);
  const [lastCompile, setCompiled] = useState({ result: null, compiledFor: null, stale: false });
  const showingArgent = compilerMode === 'argent';
  const compiled = (invalidEdit && !showingArgent && lane === 'silver') || (showingArgent && !argentLowered) || (lastCompile.compiledFor != null && lastCompile.compiledFor !== code)
    ? { result: null, compiledFor: null, stale: Boolean(invalidEdit && !showingArgent || lastCompile.compiledFor != null || lastCompile.stale) }
    : lastCompile;
  const showResult = compiled.result?.success && !compiled.stale;
  const inlineTest=Boolean(buildStage==='test' && lane==='script' && !showingArgent);
  const resetOutput = () => {
    setCompiled({ result: null, compiledFor: null, stale: false });
    setBuildStage('script');
    setExample(null);
    setAutoCompileKey(0);
    setScriptAssembleKey(0);
    setRuleError('');
    setNeedsValues(false);
  };
  const switchCompiler = (next) => {
    if (next === compilerMode) return;
    resetOutput();
    setArgentLowered(false);
    setLoweredCode('');
    setCompilerMode(next);
    setLane('silver');
  };
  const switchLane = (next) => {
    if (lane === next) return;
    resetOutput();
    setLane(next);
  };
  const editSource = (next) => {
    if (!showingArgent && lane === 'silver') {
      // Manual edits become the new baseline. A future field change must
      // never rebuild a stale list of rules over the author's changes.
      setAddedRules([]);
      setInvalidEdit('');
      setRuleError('');
      setNeedsValues(false);
    }
    setCode(next);
  };
  // Studio opens for a covenant compiled here this session. Keep the source and the
  // redeem in session storage, never a key.
  const codeRef = useRef(code);
  useLayoutEffect(() => { codeRef.current = code; }, [code]);
  const onCompiled = useCallback((next) => {
    if (next.compiledFor != null && next.compiledFor !== codeRef.current) {
      setCompiled({ result: null, compiledFor: null, stale: true });
      return;
    }
    setCompiled(next);
    if (next?.result?.success && !next.stale && next.compiledFor === codeRef.current) {
      setBuildStage((stage) => (stage === 'rules' ? 'script' : stage));
      saveBuildCompile({ result: next.result, source: codeRef.current });
    }
  }, []);
  // A claimed covenant (BuildClaim) arrives the way a compiled one does: its source and constructor
  // values go into the editor and it compiles; Continue to deploy then carries its coin to Deploy.
  const loadClaimed = useCallback(({ source, values }) => {
    resetOutput();
    setCompilerMode('silverscript');
    setLane('silver');
    setAddedRules([]);
    setInvalidEdit('');
    setSilverCode(source);
    setExample({ source, values: values || {} });
    setExampleKey((n) => n + 1);
    setAutoCompileKey((n) => n + 1);
    setBuildStage('script');
    requestAnimationFrame(() => document.getElementById('build-editor')?.scrollIntoView({ block: 'start' }));
  }, []);
  // The DAA calculator and the language reference are both closed to start: the
  // page a visitor lands on is one editor, exactly as the directive requires.
  const [showDaa, setShowDaa] = useState(false);
  // The Deploy panel's DAA field is in the OTHER column and this tool starts collapsed, so a
  // sentence pointing at it was simply false. A ref is what lets that field put the tool on
  // screen instead of claiming a position this panel does not hold.
  const daaRef = useRef(null);
  const openDaa = () => {
    setShowDaa(true);
    requestAnimationFrame(() => {
      daaRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  };
  // Add Oracle writes Covex DSL comment directives, which only have somewhere to go
  // inside a `Covenant <Name> {` block. setResolution REFUSES to write into anything
  // else, so the switch must say so rather than look live and do nothing. This is the
  // SAME predicate that function branches on, imported rather than retyped, so the
  // control and the writer cannot drift apart.
  const noCovenantBlock = code.trim().length > 0 && !hasCovenantBlock(code);
  const mode = declaredResolution(code); // 'oracle' | 'custom' | null
  const oracleOn = mode === 'oracle' || mode === 'custom';

  // Key fields keep their text while toggled off, so switching a section off
  // and on again does not lose a pasted key. The source only carries a key
  // line while its section is on.
  // MANY PROVIDERS. The source metadata can carry a provider list and threshold.
  // Whether a deployed script binds any key, hash, or threshold is decided later by
  // its selected RedeemKind, so this panel describes the values as metadata only.
  const [resolvers, setResolvers] = useState(() => {
    const found = declaredKeys(code);
    return found.length ? found : [''];
  });
  const [threshold, setThreshold] = useState(() => declaredThreshold(code) || 1);

  // The quorum can never exceed the number of resolvers actually named.
  const namedResolvers = resolvers.map((r) => r.trim()).filter(Boolean);
  const effectiveThreshold = Math.min(Math.max(1, threshold), Math.max(1, namedResolvers.length));

  const writeOracle = (list, q) => setResolution(code, 'oracle', {
    keys: list.map((r) => r.trim()).filter(Boolean),
    threshold: q,
  });

  const toggleOracle = () => {
    if (oracleOn) { editSource(setResolution(code, null)); return; }
    // Re-seed from the CURRENT source at the moment the panel turns on. The state
    // lists were seeded once, from the initial (empty) buffer, so a hand-written
    // ';; Key:' / ';; Threshold:' directive was never picked up and the first
    // toggle (or the first "Add another resolver") clobbered it. The source stays
    // the source of truth; the kept-in-state values are only the fallback when
    // the source declares nothing.
    const foundKeys = declaredKeys(code);
    const nextResolvers = foundKeys.length ? foundKeys : resolvers;
    const named = nextResolvers.map((r) => r.trim()).filter(Boolean);
    const nextThreshold = Math.min(
      Math.max(1, declaredThreshold(code) || threshold),
      Math.max(1, named.length),
    );
    setResolvers(nextResolvers);
    setThreshold(nextThreshold);
    editSource(writeOracle(nextResolvers, nextThreshold));
  };
  const changeResolver = (i, v) => {
    const next = resolvers.map((r, idx) => (idx === i ? v : r));
    setResolvers(next);
    if (oracleOn) editSource(writeOracle(next, effectiveThreshold));
  };
  const addResolver = () => {
    const next = [...resolvers, ''];
    setResolvers(next);
    if (oracleOn) editSource(writeOracle(next, effectiveThreshold));
  };
  const removeResolver = (i) => {
    const next = resolvers.filter((_, idx) => idx !== i);
    const list = next.length ? next : [''];
    setResolvers(list);
    const q = Math.min(threshold, Math.max(1, list.map((r) => r.trim()).filter(Boolean).length));
    setThreshold(q);
    if (oracleOn) editSource(writeOracle(list, q));
  };
  const zkComment = sourceHasProofCheck(code);
  const clearZkComment = () => {
    if (!zkComment) return;
    editSource(sourceWithoutProofCheck(code));
  };
  const replaceRules = (next) => {
    const built = composeAdded(next, baseSource);
    setAddedRules(next);
    setInvalidEdit(built.ok ? '' : built.error);
    setRuleError(built.ok ? '' : built.error);
    if (built.ok) setSilverCode(built.source);
  };
  const updateAdded = (uid, field, value) => {
    replaceRules(addedRules.map((rule) => rule.uid === uid
      ? { ...rule, values: { ...rule.values, [field]: value } } : rule));
  };
  const removeAdded = (uid) => replaceRules(addedRules.filter((rule) => rule.uid !== uid));
  const addRule = (fn, values) => {
    if (!fn) return;
    if (fn.id === 'bool-path' && /tx\.outputs\.length\s*==\s*1/.test(silverCode)) {
      setRuleError('This rule needs multiple outputs. Remove the single-output condition first.');
      return;
    }
    const check = resolveBuildValues(fn, values);
    if (!check.ok) {
      setNeedsValues(true);
      setRuleError(check.error);
      requestAnimationFrame(() => libraryRef.current?.querySelector('.rule-required input')?.focus());
      return;
    }
    const base = addedRules.length ? baseSource : silverCode;
    const next = [...addedRules, { uid: fn.id + '-' + Date.now(), id: fn.id, values }];
    const built = composeAdded(next, base);
    if (!built.ok) { setRuleError(built.error); return; }
    setBaseSource(base);
    setNeedsValues(false);
    setInvalidEdit('');
    setRuleError('');
    setAddedRules(next);
    setSilverCode(built.source);
    setBuildStage('script');
    requestAnimationFrame(() => {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      document.getElementById('build-editor')?.scrollIntoView({
        behavior: reduce ? 'auto' : 'smooth',
        block: 'nearest',
      });
    });
  };
  const changeThreshold = (v) => {
    const q = Math.min(Math.max(1, Number(v) || 1), Math.max(1, namedResolvers.length));
    setThreshold(q);
    if (oracleOn) editSource(writeOracle(resolvers, q));
  };
  const ready = Boolean(showResult && compiled.compiledFor===code && compiled.result.script_hex);
  useEffect(()=>{
    const initiated=compiled.initiatedBy;
    if (ready && !networkMismatch && initiated?.address===address && initiated?.appNetwork===appNetwork)
      rememberCompile(address,appNetwork,sourceProject?.id,compiled.result,activeFile,activeFile==='argent'?agSource:code);
  },[ready,compiled.result,compiled.initiatedBy,address,appNetwork,networkMismatch,sourceProject,activeFile,agSource,code]);
  const activeStage = ready ? buildStage : 'script';
  const editing = activeStage==='script';
  useEditorViewport(work, editing, wide, activeFile);
  const project={id:sourceProject?.id,name:sourceName,active:activeFile,pages,states,witness,
    buffers:{silverscript:silverCode,argent:agSource,script:rawCode}};
  const catalog = <OpcodeCatalog onPick={activeFile==='script' ? row=>{
    // A modal makes the editor inert. Restore focus before inserting so
    // the browser records the instruction in the editor's undo stack.
    drawer.current?.close();
    const added=opcodes.current?.(row);
    return added;
  } : undefined}/>;
  function reveal(text,range) {
    const field=navigationRef.current;
    openBuildStage('script');
    requestAnimationFrame(()=>{
      if(!field || navigationRef.current!==field || !field.reveal(text,range))
        tell('The source has changed. Compile again to map instructions.');
    });
  }
  return (
    <div id="build-desk" data-inline-test={inlineTest} data-work-view={activeStage} data-expanded={wide}
      className="build-page max-w-[1440px] source-ide relative">
      <PendingPaymentNotice connectedAddress={address} />
      <header className="bd-bar">
        <div role="group" aria-label="Source languages">
          {Object.entries(sourceLanguages).map(([id,title])=>
            <button type="button" key={id} aria-pressed={activeFile===id}
              onClick={()=>{
                if(id==='argent')switchCompiler('argent');
                else {
                  switchCompiler('silverscript');
                  switchLane(id==='script'?'script':'silver');
                }
                setBuildStage('script');
              }}>{title}</button>)}
        </div>
        <div className="cxb-actions">
          <Link className="build-spend-link" to="/build?mode=spend">Spend</Link>
          <SourceFiles key={address} owner={address} network={appNetwork} language={activeFile} name={sourceName} rename={setSourceName}
            source={showingArgent?agSource:code} page={pages[activeFile]} states={states[activeFile]}
            witness={activeFile==='script'?witness:undefined} blocked={Boolean(saveError||storageFull)} report={tell}/>
          {editing&&<button type="button" className="bd-op-toggle" aria-expanded={small?undefined:reference}
            onClick={()=>{if(small)drawer.current?.showModal();else showReference(!reference);}}><PanelRight size={16} aria-hidden="true"/>Opcodes</button>}
          <button type="button" title={wide?'Exit focus mode (Escape)':'Expand workspace'} aria-label={wide?'Exit full screen':'Full screen'} aria-pressed={wide}
            onClick={changeFocus} className="bd-expand">
            <svg width="17" height="17" stroke="currentColor" fill="none" strokeWidth="1.7" viewBox="0 0 20 20" aria-hidden="true">
              <path d={wide?'M2 7h5V2m6 0v5h5m0 6h-5v5M7 18v-5H2':'M2 7V2h5m6 0h5v5m0 6v5h-5m-6 0H2v-5'}/>
            </svg>
          </button>
        </div>
      </header>
      {saveError&&<p role="alert" className="cv-project-problem">{saveError}</p>}
      {message&&<p role="status" className="cv-project-problem">{message}</p>}
      {claimFirst && <div data-claim-first="1"><BuildClaim compiled={compiled} source={code} onLoad={loadClaimed} first /></div>}
      <div ref={work} className="bd-work" data-reference={editing&&reference&&!small} style={{'--bd-width':width+'px'}}>
        <div className="bd-terminal" hidden={!editing}>
          <SourceTitle.Provider value={sourceName}>
          <ArgentPanel
            active={compilerMode === 'argent'}
            source={agSource}
            onSource={setAgSource}
            onReset={() => {
              setArgentLowered(false);
              setLoweredCode('');
              if (showingArgent) resetOutput();
            }}
            onLoaded={(ex, actor, opts) => {
              setLane('silver');
              setLoweredCode(ex.source);
              setExample(ex);
              setExampleKey((n) => n + 1);
              setBuildStage('script');
              setArgentLowered(true);
              setAutoCompileKey(opts?.autoCompile ? 1 : 0);
            }}
          />
          <div className="build-silver-slot" hidden={compilerMode === 'argent' && !argentLowered}>
            <SilverTerminal
              isolated
              opcodeRef={opcodes}
              navigationRef={navigationRef}
              code={code}
              key={compilerMode + lane + (showingArgent ? ':' + exampleKey + ':' + argentLowered : '')}
              draftIssue={!showingArgent && lane === 'silver' ? invalidEdit : ''}
              onCodeChange={editSource}
              onCompiled={onCompiled}
              lane={lane}
              onLaneChange={switchLane}
              scriptAssembleKey={scriptAssembleKey}
              example={example}
              exampleKey={exampleKey}
              autoCompileKey={autoCompileKey}
              loweredMode={compilerMode === 'argent'}
              barLead={null}
            />
          </div>
          </SourceTitle.Provider>
          {storageFull && !showingArgent && lane === 'silver' && (
            <p role="alert" className="rule-warning">This draft could not be saved in full. Copy the source before leaving.</p>
          )}
        </div>
        {editing&&!small&&reference&&<>
          <div className="bd-grip" role="separator" aria-orientation="vertical" aria-label="Resize opcode reference"
            tabIndex={0} aria-valuenow={width} aria-valuemin={288} aria-valuemax={492}
            onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
            onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))resize(Math.max(288,Math.min(492,Math.round(work.current.getBoundingClientRect().right-e.clientX))));}}
            onKeyDown={e=>{
              if(e.key==='ArrowRight'||e.key==='ArrowLeft'){
                e.preventDefault();
                resize(n=>Math.max(288,Math.min(492,n+(e.key==='ArrowRight'?-16:16))));
              }
            }}/>
          <div className="bd-reference">{catalog}</div>
        </>}
        <dialog ref={drawer} aria-label="Kaspa opcodes" className="bd-drawer">
          <div><strong>Kaspa opcodes</strong><button type="button" onClick={()=>drawer.current.close()}>Close</button></div>
          {small&&catalog}
        </dialog>
        {activeStage==='logic' && <div className="logic-studio">
          <Suspense fallback={<p role="status">Reading instructions…</p>}>
            <Inspector key={compiled.result.script_hex} hex={compiled.result.script_hex} network={appNetwork} selection={selection}
              source={activeFile==='script'?code:''} reveal={reveal}
              onCode={()=>openBuildStage('script')} onTest={()=>openBuildStage('test')}/>
          </Suspense>
        </div>}
        {ready && activeFile==='script' && <div hidden={!inlineTest} id="source-test">
          <Suspense fallback={<p role="status">Opening simulation…</p>}>
            <SourceWorkspace test={inlineTest} network={appNetwork} compiled={compiled} witness={witness}
              setWitness={setWitness} onCode={()=>openBuildStage('script')}/>
          </Suspense>
        </div>}
        {ready && activeFile!=='script' && <div className="build-bench-slot" data-slot="cs30-bench" hidden={activeStage!=='test'}>
          <BuildTestBench key={compiled.result.script_hex} source={code} compiled={compiled.result} />
        </div>}
        {ready && activeStage==='fund' && <section id="build-fund" aria-label="Funding review">
          <BuildCustomFund compiled={compiled} source={code} sourceProject={project}/>
          <BuildReviewPanel compiled={compiled.result.language==='silverscript'?compiled:null} source={code} />
        </section>}
        {activeStage==='output' && <div id="build-lock-result" className="bd-output" data-testid="build-pane">
          <BuildCompileReview compiled={compiled} source={code} />
          <CovenantSiteRail source={code} artifact={compiled.result} deploy={compiled.deploy || null} />
          {compiledReceiverBound(code) && <p role="note">This script commits to its successor. Check the exact destination script before signing.</p>}
          <BuildLockPanel source={code} compiled={compiled} />
        </div>}
      </div>
      <nav className="bd-footer" aria-label="Build workspace">
        {Object.entries(workspaceViews).map(([id,[text,Icon]])=>
          <button type="button" key={id} disabled={id!=='script'&&!ready} aria-pressed={id===activeStage}
            title={id!=='script'&&!ready?'Compile the current source first':undefined}
            onClick={()=>openBuildStage(id)}><Icon size={16} aria-hidden="true"/>{text}</button>)}
      </nav>
      <details className="bd-tools" ref={tools}>
        <summary><Wrench size={14} aria-hidden="true"/>Developer tools<ChevronDown size={14} aria-hidden="true"/>
          {editing&&<CursorPosition key={activeFile} work={work}/>}
        </summary>
        <div className="bd-extra">
          <Link to="/design">Script projects</Link>
          <Link to="/developers" data-testid="studio-for-agents" aria-label="Developers: the public API"><BookOpen size={16} aria-hidden="true" />API</Link>
          <button type="button" onClick={openDaa}>DAA calculator</button>
          <button type="button" onClick={async()=>{
            try {
              await navigator.clipboard.writeText('Create public UTF-8 SilverScript (.sil), Argent (.arg) or raw Kaspa script (.asm or .hex), at most 100 KB. For a portable project use covex.source.v1 and preserve its network and exact source. Compute the integrity digest using the published encoder. Include no keys, private witnesses or credentials. Provide positive and rejecting simulations. https://github.com/CovexStudio/Covex/blob/main/docs/source-projects.md');
              tell('Developer instructions copied.');
            } catch {tell('Allow clipboard access to copy developer instructions.');}
          }}>Copy developer instructions</button>
        </div>
        {!claimFirst && <div className="build-claim-slot" data-slot="cc-claim">
          <BuildClaim compiled={compiled} source={code} onLoad={loadClaimed} />
        </div>}
        <SilverReference />
        {legacyRule && <>
        {addedRules.length > 0 && !showingArgent && lane === 'silver' && buildStage !== 'fund' ? (
          <div className="build-rule-board">
            {addedRules.map((rule) => {
              const fn = BUILD_FUNCTIONS.find((item) => item.id === rule.id);
              if (!fn) return null;
              return (
                <div key={rule.uid} className="build-added-rule" data-added-rule={rule.id}>
                  <h3 className="text-[16px] font-semibold text-[#49eacb] light:text-emerald-800">{fn.label}</h3>
                  <RuleFields
                    chosen={fn}
                    values={rule.values}
                    error={invalidEdit}
                    onValue={(field, value) => updateAdded(rule.uid, field, value)}
                    onRemove={() => removeAdded(rule.uid)}
                  />
                  {fn.settings === 'resolution' ? (
                    <ResultSettings
                      value={rule.values?.resolution}
                      scriptBytes={compiled?.result?.success && !compiled?.stale && compiled.result.script_hex ? compiled.result.script_hex.length / 2 : 0}
                      onChange={(next) => updateAdded(rule.uid, 'resolution', next)}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}

        <details id="add-a-rule" ref={libraryRef} hidden={compilerMode === 'argent' || lane === 'script'} className={`build-fold min-w-0 scroll-mt-36 ${buildStage === 'rules' ? 'lg:order-2' : ''}`}>
          <summary className="build-fold-summary">
            <span className="min-w-0">
              <span className="build-fold-title">Add a rule</span>
              <span className="build-fold-note">Choose a condition for your script.</span>
            </span>
            <ChevronDown size={16} className="build-fold-chevron" aria-hidden="true" />
          </summary>
          <div className="build-fold-body">
          <RulePanel
            needsValues={needsValues}
            groupId={ruleGroup}
            onGroup={setRuleGroup}
            ruleId={constructId}
            values={ruleValues}
            error={ruleError}
            onChoose={(fn) => {
              setConstructId(fn.id);
              setNeedsValues(false);
              setRuleError('');
              const next = {};
              for (const field of fn.fields || []) next[field.id] = field.default ?? '';
              setRuleValues(next);
            }}
            onValue={(id, value) => {
              setRuleError('');
              setRuleValues((current) => ({ ...current, [id]: value }));
            }}
            onAdd={() => addRule(BUILD_FUNCTIONS.find((item) => item.id === constructId), ruleValues)}
            onScriptOpcode={insertScriptOpcode}
            onWire={(fn) => {
              const next = {};
              for (const field of fn.fields || []) next[field.id] = field.default ?? '';
              addRule(fn, next);
            }}
          />
          </div>
        </details>

        </>}
          {noCovenantBlock || showingArgent || lane==='script' ? null : (
          <AddOnSection
            title="Add Oracle"
            active={oracleOn}
            onToggle={toggleOracle}
            disabled={noCovenantBlock}
          >
            {/* NOTHING HERE IS HIDDEN OR SOFTENED. This used to be one eight-line
                paragraph in which the operative warning was the fourth sentence, so
                the sentence that matters most was the one least likely to be read.
                Same words, same order, typeset so the caveat is the thing you cannot
                miss: what the switch does, then what it does NOT do, in its own
                bordered note. A disclosure was considered and rejected, because a
                caveat behind a click is a caveat some readers never see. */}
            Records outcome provider keys and a threshold as directives in the source on
            the left. They travel in compiled metadata, but they do not choose or alter the
            RedeemKind deployed on-chain.
            {/* A greyed switch with no reason is a dead end. Say which language the
                buffer is in and what to do about it. */}
            {noCovenantBlock && (
              <div className="mt-2.5 rounded-xl border border-white/10 light:border-slate-300 bg-black/20 light:bg-slate-50 p-3 text-[14px] leading-6 text-[#f7f8fa] light:text-slate-700">
                Not available for SilverScript. These directives belong inside a{' '}
                <span className="font-mono">Covenant</span> block. A SilverScript covenant states
                its conditions in its entry bodies.
              </div>
            )}
            {/* NOT AN ALERT. A full amber fill reads as something going wrong, and this is
                a standing fact about what the switch does, so it was shouting at a reader who
                had not done anything. Same words, every one of them, on a calm surface with a
                brand rule down the side, split at its own sentence boundaries so each claim is
                a thing you can finish reading. */}
            <div className="mt-3 flex gap-3 rounded-2xl border border-white/10 bg-black/25 p-3.5 light:border-slate-200 light:bg-slate-50">
              <div className="min-w-0 space-y-2">
              <p className="text-[13px] font-bold text-white light:text-slate-900">
                A directive is a declaration.
              </p>
              <p className="text-[14px] leading-6 text-[#f7f8fa] light:text-slate-700">
                On-chain enforcement comes only from the exact RedeemKind and redeem script
                you deploy, never from this switch.
              </p>
              <p className="text-[14px] leading-6 text-[#f7f8fa] light:text-slate-700">
                Depending on that kind, the script may bind a configured provider signature,
                committed outcome hashes, or neither. Inspect the emitted script before funding.
                This threshold remains an off-chain metadata declaration unless the script binds it.
              </p>
              </div>
            </div>
            {oracleOn && (
              <div className="mt-3 space-y-2">
                <label className="block text-[10px] uppercase tracking-wider text-[#f7f8fa] light:text-slate-600">
                  Outcome provider public keys
                </label>
                {resolvers.map((r, i) => (
                  <div key={i} className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={r}
                      onChange={(e) => changeResolver(i, e.target.value)}
                      placeholder={`provider ${i + 1} public key`}
                      spellCheck={false}
                      autoComplete="off"
                      aria-label={`Outcome provider ${i + 1} public key`}
                      className="flex-1 min-w-0 h-10 px-3 rounded-lg border border-white/10 light:border-slate-300 bg-black/30 light:bg-white font-mono text-[12px] text-white light:text-slate-900 placeholder:text-[#f7f8fa]/60 light:placeholder:text-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50"
                    />
                    {resolvers.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeResolver(i)}
                        aria-label={`Remove outcome provider ${i + 1}`}
                        className="shrink-0 h-10 w-10 inline-flex items-center justify-center rounded-lg border border-white/10 light:border-slate-300 text-[#f7f8fa] light:text-slate-600 hover:text-red-300 hover:border-red-400/40 transition-colors"
                      >
                        <X size={14} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                ))}
                <button
                  type="button"
                  onClick={addResolver}
                  className="inline-flex items-center gap-1.5 min-h-[36px] px-2.5 py-1 rounded-lg border border-white/10 light:border-slate-300 text-[12px] font-medium text-[#f7f8fa] light:text-slate-700 hover:border-kaspa-green/40 hover:text-kaspa-green light:hover:text-emerald-700 transition-colors"
                >
                  <Plus size={13} aria-hidden="true" /> Add another provider
                </button>

                {namedResolvers.length > 1 && (
                  <div className="pt-1">
                    <label htmlFor="oracle-quorum" className="block text-[10px] uppercase tracking-wider text-[#f7f8fa] light:text-slate-600 mb-1">
                      How many must agree
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="oracle-quorum"
                        type="number"
                        min="1"
                        max={namedResolvers.length}
                        value={effectiveThreshold}
                        onChange={(e) => changeThreshold(e.target.value)}
                        className="w-20 h-10 px-3 rounded-lg border border-white/10 light:border-slate-300 bg-black/30 light:bg-white font-mono text-[12px] text-white light:text-slate-900 outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50"
                      />
                      <span className="text-[12px] text-[#f7f8fa] light:text-slate-700">
                        of {namedResolvers.length} providers declared in metadata
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )}
          </AddOnSection>
          )}

          {zkComment ? (
            <section className="rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4 sm:p-5 light:border-slate-200 light:bg-white">
              <h2 className="text-lg font-black tracking-tight text-[#49eacb] light:text-emerald-800">Proof check</h2>
              <p className="mt-2 text-[14px] leading-6 text-[#f7f8fa] light:text-slate-800" role="alert">
                {ZK_COMMENT_REFUSAL}
              </p>
              <button
                type="button"
                onClick={clearZkComment}
                className="covex-btn-ghost mt-3 min-h-11 px-4 text-[13px] focus-visible:ring-2 focus-visible:ring-kaspa-green/50"
              >
                Remove the verifying-key comment
              </button>
            </section>
          ) : null}

        {showDaa ? (
        <section ref={daaRef} className="overflow-hidden rounded-2xl border border-white/15 bg-[#0c0e14] light:border-slate-200 light:bg-white lg:col-start-2 lg:row-start-2">
          <div className="flex min-h-11 items-center justify-between gap-3 px-4 py-2.5 sm:px-5">
            <p className="text-[14px] font-bold text-white light:text-slate-900">Convert a moment to a DAA score</p>
            <button
              type="button"
              onClick={() => setShowDaa(false)}
              className="inline-flex h-8 items-center rounded-xl px-3 text-[12px] font-semibold text-[#c8c8cc] outline-none hover:text-[#f7f8fa] focus-visible:ring-2 focus-visible:ring-kaspa-green/50"
            >
              Close
            </button>
          </div>
          <div className="px-4 pb-4 sm:px-5 sm:pb-5">
            <DaaCalculator />
          </div>
        </section>
        ) : null}
      </details>
    </div>
  );
}
