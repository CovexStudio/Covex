import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import './buildPolish.css';
import { Link, useLocation } from 'react-router-dom';
import { ArrowLeft, KeyRound, Users, Coins, Clock, GitBranch, Hash, Layers, Code2, BookOpen, ChevronRight, ChevronDown, Plus, Search, X } from '../lib/routeIcons.js';
import SilverTerminal from '../components/SilverTerminal';
import SilverReference from '../components/SilverReference';
import { saveBuildCompile } from '../lib/studioEntries.js';
import BuildStudioSync from '../components/BuildStudioSync.jsx';
import BuildViews from '../components/BuildViews.jsx';
import BuildProgress from '../components/BuildProgress.jsx';
import { stepFromSearch, searchWithStep } from '../lib/buildSteps.js';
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
import { compiledReceiverBound } from '../lib/receiverBinding';
import ArgentPanel, { CompilerToggle } from '../components/ArgentPanel.jsx';
import './studioCraft.css';
import './buildTerminal.css';
import BuildLockPanel from '../components/BuildLockPanel.jsx';
import BuildCompileReview from '../components/BuildCompileReview.jsx';
import BuildReviewPanel from '../components/BuildReviewPanel.jsx';
import UiStudio from '../components/UiStudio.jsx';
import BuildCustomFund from '../components/BuildCustomFund.jsx';
import BuildContinue, { saveForDeploy } from '../components/BuildContinue.jsx';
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

const BUILD_STAGES = [
  {
    id: 'script',
    label: 'Script',
    controls: 'build-editor',
    title: 'Script',
    sub: 'Compile the script',
    detail: 'Write the covenant, then compile.',
  },
  {
    id: 'rules',
    label: 'Add a rule',
    controls: 'add-a-rule',
    title: 'Add a rule',
    detail: 'Pick a rule and add it to the script.',
    boundDetail: 'Rules cover who signs, how much moves, when a path opens and which bytes must be shown.',
  },
  {
    id: 'fund',
    label: 'Fund',
    controls: 'build-fund',
    title: 'Fund',
    sub: 'Deploy on Kaspa',
    detail: 'Pick the lock, set the amount and sign in your wallet.',
    closedDetail: 'This compiled script cannot be funded here.',
  },
];

// The page opens on the editor. A kind query is an Atlas deploy link and opens
// Fund with that lock selected. phase=logic is the same editor. /advanced lands there.
function stageFromSearch(search) {
  const params = new URLSearchParams(search || '');
  if (params.get('kind')) return 'fund';
  return 'script';
}

export default function Sandbox() {
  // THIS IS WHERE A PAYING CUSTOMER LANDS. Pricing.jsx ends a successful tier
  // payment with navigate('/premium'), and /premium is a redirect to
  // /sandbox?paid=1, so the pending-payment banner has to be mounted HERE or the
  // payer is shown a plain Build page with no acknowledgement that anything was
  // paid. It used to be mounted only inside the creator-only Terminal tab of a
  // covenant detail page, which no post-payment redirect goes anywhere near.
  const { address, appNetwork } = useWallet();
  const location = useLocation();
  const claimFirst = location.hash === '#claim' || new URLSearchParams(location.search).has('claim');
  const [buildStage, setBuildStage] = useState(() => (stageFromSearch(location.search) === 'fund' ? 'fund' : stepFromSearch(location.search)));
  // The step lives in the address (?step=rules, ?step=fund), so a link, a reload or an
  // agent lands on the same step. replaceState keeps the router and history untouched.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const next = searchWithStep(window.location.search, buildStage);
    if (next !== window.location.search) {
      try { window.history.replaceState(window.history.state, '', `${window.location.pathname}${next}${window.location.hash}`); } catch { /* sandboxed frame */ }
    }
  }, [buildStage]);
  useEffect(() => {
    if (new URLSearchParams(location.search).get('step')) setBuildStage(stepFromSearch(location.search));
  }, [location.search]);
  // On Fund the two columns start at the same height: the deploy panel's top edge
  // lines up with the editor shell, not with the lane switch above it.
  const workspaceRef = useRef(null);
  const [fundTop, setFundTop] = useState(0);
  useLayoutEffect(() => {
    if (buildStage !== 'fund') { setFundTop(0); return undefined; }
    const ws = workspaceRef.current;
    if (!ws) return undefined;
    const measure = () => {
      const shell = ws.querySelector('#build-editor .silver-shell');
      const col = shell ? shell.closest('.build-workspace > div') : null;
      const wide = typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 1024px)').matches;
      if (!shell || !col || !wide) { setFundTop(0); return; }
      const next = Math.max(0, shell.getBoundingClientRect().top - col.getBoundingClientRect().top);
      setFundTop((current) => (Math.abs(current - next) < 0.5 ? current : next));
    };
    measure();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    ro?.observe(ws);
    window.addEventListener('resize', measure);
    return () => { ro?.disconnect(); window.removeEventListener('resize', measure); };
  }, [buildStage]);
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
    setBuildStage(stage === 'rules' ? 'script' : stage);
    if (stage === 'rules') setRuleGroup('');
    requestAnimationFrame(() => {
      const node = stage === 'rules'
        ? document.getElementById('add-a-rule')
        : document.getElementById(stage === 'fund' ? 'build-fund' : stage === 'design' ? 'ui-studio' : 'build-editor');
      if (!node) return;
      if (stage === 'rules' && node.tagName === 'DETAILS') {
        node.open = true;
        node.querySelector('input')?.focus({ preventScroll: true });
      }
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      node.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    });
  };
  const libraryRef = useRef(null);
  useLayoutEffect(() => {
    if ((window.matchMedia('(min-width: 1024px)').matches || stepFromSearch(window.location.search) === 'rules') && libraryRef.current) libraryRef.current.open = true;
  }, []);
  const [lane, setLane] = useState('silver');
  const [example, setExample] = useState(null);
  const [exampleKey, setExampleKey] = useState(0);
  // Argent is a test compiler. Its panel turns Argent source into SilverScript for the editor below.
  const [compilerMode, setCompilerMode] = useState(() => (new URLSearchParams(location.search).get('compiler') === 'argent' ? 'argent' : 'silverscript'));
  const [agSource, setAgSource] = useState('');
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
    const shared = decodeBuildShare(new URLSearchParams(location.search).get('s'));
    if (shared) return shared;
    return readSandboxDraft()?.source || '';
  });
  // A raw instruction or compiler result must never replace a hand-written program.
  const [rawCode, setRawCode] = useState('');
  const [loweredCode, setLoweredCode] = useState('');
  const [code, setCode] = compilerMode === 'argent' ? [loweredCode, setLoweredCode]
    : lane === 'script' ? [rawCode, setRawCode] : [silverCode, setSilverCode];
  const [storageFull, setStorageFull] = useState(false);
  useEffect(() => {
    let failed = false;
    try {
      writeSandboxDraft({ source: silverCode });
      failed = Boolean(silverCode) && readSandboxDraft()?.source !== silverCode;
    } catch { failed = true; }
    let current = true;
    queueMicrotask(() => { if (current) setStorageFull(failed); });
    return () => { current = false; };
  }, [silverCode]);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get('kind') || params.get('phase') !== 'logic') return undefined;
    setBuildStage('script');
    return undefined;
  }, [location.search]);
  useEffect(() => {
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
    ? { result: null, compiledFor: null, stale: true }
    : lastCompile;
  const showResult = compiled.result?.success && !compiled.stale;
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
  const [compiledFundClosed, setCompiledFundClosed] = useState(false);
  const [compiledSelected, setCompiledSelected] = useState(false);
  const [fundTick, setFundTick] = useState(0);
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
  const reviewNodes = (
    <>
      <BuildReviewPanel compiled={compiled?.result?.language === 'silverscript' ? compiled : null} source={code} onFund={() => { if (compiled.result) saveForDeploy(compiled.result, code); openBuildStage('fund'); }} onDesign={() => openBuildStage('design')} />
      <BuildCompileReview compiled={compiled} source={code} />
    </>
  );
  return (
    <div id="build-desk" data-work-view={buildStage} className={`build-page max-w-[1440px] ${buildStage === 'design' ? 'build-page-wide' : ''} mx-auto px-4 sm:px-6 pt-16 pb-28 sm:pb-40 relative`}>
      {/* A broadcast tier payment is acknowledged at the top of the page the payer
          was sent to, before anything else competes for their attention. */}
      <div className="relative z-10">
        <PendingPaymentNotice connectedAddress={address} />
      </div>

      <div className="build-page-head build-head relative z-10 mb-0">
        <h1 className="desk-heading">Build a <span className="text-kaspa-green light:text-teal-700">covenant</span></h1>
        <div className="build-head-tools relative z-10">
          <CompilerToggle value={compilerMode} onChange={switchCompiler} />
          <Link to="/developers" className="desk-link" data-testid="studio-for-agents" aria-label="Developers: the public API"><BookOpen size={16} aria-hidden="true" />API</Link>
        </div>
      </div>

      <BuildViews network={appNetwork} stage={buildStage} hasSource={Boolean((showingArgent ? agSource : code).trim())}
        compiled={showResult && compiled.compiledFor === code ? compiled.result : null}
        change={next => {
          setBuildStage(next);
          if (next === 'test') requestAnimationFrame(() => {
            const panel = document.querySelector('[data-testid="test-bench-fold"]');
            if (panel) panel.open = true;
          });
        }} />

      {/* A link to /claim, /sandbox#claim or /sandbox?claim= puts the claim section first, right under
          the page title, so the page still opens at the top (every page change opens at the top). */}
      {claimFirst ? (
        <div className="build-claim-slot build-claim-first relative z-10 mt-4" data-slot="cc-claim" data-claim-first="1" hidden={buildStage === 'design'}>
          <BuildClaim compiled={compiled} source={code} onLoad={loadClaimed} first />
        </div>
      ) : null}

      {(() => {
        const current = BUILD_STAGES.find((stage) => stage.id === buildStage) || BUILD_STAGES[0];
        const currentIndex = BUILD_STAGES.findIndex((stage) => stage.id === current.id);
        return (
          <>
      <BuildProgress argent={compilerMode === 'argent'} draftIssue={!showingArgent && lane === 'silver' ? invalidEdit : ''} source={showingArgent && !argentLowered ? agSource : code} opcode={lane === 'script' && !showingArgent} compiled={compiled} stage={buildStage} fundClosed={compiledFundClosed} fundTick={fundTick} receiverBound={compiledReceiverBound(code)} onStage={(stage, id) => { if (stage === 'studio') return; openBuildStage(stage); if (id === 'review') setTimeout(() => document.getElementById('build-review')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80); }} />
      {buildStage === 'fund' ? null : <BuildContinue compiled={compiled} source={code} onDeploy={() => openBuildStage('fund')} />}
      <h2 className="sr-only">{current.title}{currentIndex < 0 ? '' : ''}</h2>
          </>
        );
      })()}

      {buildStage === 'design' ? (
        <div id="ui-studio" className="scroll-mt-28">
          <UiStudio key={compiled?.result?.script_hex || "empty"} compiled={compiled?.result?.language === 'silverscript' ? compiled : null} source={code} onBack={() => openBuildStage('script')} onNext={() => openBuildStage('fund')} />
        </div>
      ) : null}

      <div ref={workspaceRef} data-library={compilerMode === 'silverscript' && lane === 'silver' && buildStage !== 'fund' && !showResult ? 'on' : 'off'} style={buildStage === 'design' ? { display: 'none' } : undefined} data-build-stage={buildStage} data-compiled={compiled?.result?.success && !compiled?.stale ? '1' : '0'} className={`build-workspace relative z-10 mt-5 grid grid-cols-1 items-start gap-5 sm:mt-6 lg:gap-6 ${buildStage === 'fund' ? 'lg:grid-cols-[minmax(0,1fr)_minmax(320px,420px)] lg:rounded-3xl lg:p-6' : buildStage === 'rules' ? 'lg:grid-cols-[minmax(0,1fr)_minmax(320px,440px)]' : ''}`}>
        <div className={`min-w-0 lg:block ${buildStage === 'fund' ? 'lg:sticky lg:top-24 lg:col-start-1 lg:row-start-1' : ''} ${buildStage === 'rules' ? 'lg:order-1' : ''}`}>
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
              code={code}
              key={compilerMode + lane + (showingArgent ? ':' + exampleKey + ':' + argentLowered : '')}
              draftIssue={!showingArgent && lane === 'silver' ? invalidEdit : ''}
              blankTools={!code && !showingArgent && lane === 'silver' ? (
                <div className="desk-shortcuts" role="group" aria-label="Insert a first rule">
                  <span>Start with a rule</span>
                  <div>
                    {['owner', 'either-fixed', 'all-of-3'].map((id) => {
                      const fn = BUILD_FUNCTIONS.find((item) => item.id === id);
                      return <button key={id} type="button" onClick={() => addRule(fn, {})} title={fn.detail} data-first-rule={id}>
                        <Plus size={15} aria-hidden="true" />{fn.label}
                      </button>;
                    })}
                  </div>
                </div>
              ) : null}
              onCodeChange={editSource}
              onCompiled={onCompiled}
              compiledFundClosed={compiledFundClosed}
              compiledSelected={compiledSelected}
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
          {storageFull && !showingArgent && lane === 'silver' && (
            <p role="alert" className="rule-warning">This draft could not be saved in full. Copy the source before leaving.</p>
          )}
          {buildStage === 'fund' ? reviewNodes : null}
        </div>

        {buildStage === 'fund' ? null : (
          <div className={`build-pane min-w-0 ${buildStage === 'rules' ? 'lg:order-3' : ''}`} data-testid="build-pane" hidden={compilerMode === 'argent' && !argentLowered}>
            {compiled?.result?.success && !compiled?.stale ? reviewNodes : null}
          </div>
        )}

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

        <div className={`min-w-0 ${buildStage === 'fund' ? 'lg:col-start-1 lg:row-start-2' : ''} ${buildStage === 'script' || buildStage === 'rules' ? '' : 'max-lg:block'}`}>
          <div id="build-lock-result" className="scroll-mt-36">
            <details className="build-fold mt-5" data-testid="compile-detail-fold">
              <summary className="build-fold-summary">
                <span className="min-w-0">
                  <span className="build-fold-title">Compile detail</span>
                  <span className="build-fold-note">Mass, witness plan and a share link.</span>
                </span>
                <ChevronDown size={16} className="build-fold-chevron" aria-hidden="true" />
              </summary>
              <div className="build-fold-body">
            {!(compiled.result?.success && !compiled.stale) && !code.trim() ? (
              <p className="text-[14px] leading-6 text-[#f7f8fa] light:text-slate-700" data-testid="compile-detail-empty">
                Compile first. You can then review mass, funding support and required witnesses before sharing your script.
              </p>
            ) : null}
            <CovenantSiteRail source={code} artifact={compiled.result?.success && !compiled.stale ? compiled.result : null} deploy={compiled.result?.success && !compiled.stale ? (compiled.deploy || null) : null} />
            {code.trim() ? (
              <div className="mt-4">
                <BuildStudioSync compiled={compiled} source={code} />
              </div>
            ) : null}
          <BuildLockPanel source={code} compiled={compiled} />
              </div>
            </details>
          </div>
        </div>

        <aside
          style={fundTop ? { marginTop: `${fundTop}px` } : undefined}
          data-fund-top={fundTop ? String(fundTop) : undefined}
          id="build-fund"
          className={`build-fund-column relative z-10 flex min-w-0 scroll-mt-36 flex-col gap-4 self-start rounded-3xl lg:col-start-2 lg:row-start-1 ${buildStage === 'fund' ? '' : 'hidden'}`}
        >
          {/* One ordered panel: the lock, its mass, the amount, the wallet, then Deploy.
              The rails sentence below sits inside "How this deploy signs", under Deploy. */}
          {compiled?.result?.success && !compiled?.stale && compiled.result.script_hex ? (
            <BuildCustomFund compiled={compiled} source={code} onFunded={() => setFundTick((n) => n + 1)} />
          ) : null}
          {/* no built-in locks in Build. Creators fund their own code. */}
          <div className="lg:hidden">
            <BuildStudioSync compiled={compiled} source={code} />
          </div>

          {noCovenantBlock ? null : (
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

          {/* Footer: the language reference, quiet, after every action above. Claiming a covenant
              made elsewhere is its own small section near the top of Build . */}
          <footer className="space-y-2 border-t border-white/10 px-2 pt-4 light:border-slate-200" data-build-fund-footer="1">
            {/* Closed by default. Copy only, never writes to the editor. */}
            <SilverReference />
          </footer>
        </aside>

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
      </div>

      {/* run any entry of this covenant on the engine before deploying.
          Full width under the workspace so the forms have room. */}
      <div className="build-bench-slot" data-slot="cs30-bench" hidden={buildStage === 'design'}>
        <BuildTestBench key={compiled.result?.script_hex || "no-script"} source={code} compiled={compiled.result?.success && !compiled.stale ? compiled.result : null} />
      </div>

      {/* a covenant made elsewhere joins Build here, one quiet line under the
          workspace so the page still opens on the title, the steps and the editor. */}
      {claimFirst ? null : (
      <div className="build-claim-slot" data-slot="cc-claim" hidden={buildStage === 'design'}>
        <BuildClaim compiled={compiled} source={code} onLoad={loadClaimed} />
      </div>
      )}

      {/* the review card under the editor holds the one Deploy on Kaspa button on every width. */}
    </div>
  );
}
