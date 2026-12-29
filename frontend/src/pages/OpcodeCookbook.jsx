import { opcodeReadiness } from '../lib/opcodePolicy.js';
import ResearchOpcode from '../components/ResearchOpcode.jsx';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { BUILD_FUNCTIONS, applyBuildFunction } from '../lib/buildFunctions.js';
import { compilingOpcodeButtons } from '../lib/buildOpcodeButtons.js';
import PALETTE_OPCODES from '../lib/buildPaletteOpcodes.json';
import ATLAS from '../generated/covenant-atlas.json';
import { displayedOpcodeName } from '../lib/studioOpcodeKit.js';
import { FAILS_WHEN_RUN, OPCODE_CATEGORIES, opcodeCategory, opcodeReference } from '../lib/opcodeReference.js';
import { STACK_NOTE, sameLogicFor } from '../lib/opcodeSameLogic.js';
import SilverCode from '../components/learn/SilverCode.jsx';
import { copyToClipboard } from '../lib/copy.js';
import { ArrowRight, Check, ChevronDown, Link2, Search, X } from '../lib/icons.js';
import probes from '../lib/opcodeProbeIndex.js';
import { opcodeCapabilities } from '../lib/opcodeCapabilities.js';
import '../styles/learn.css';
import './opcodeEvidence.css';

// The Opcodes reference. Every row comes from the pinned covenant atlas (one row per
// byte, 256 in all). A name with a Build rule opens that rule; its example is the exact
// contract Build writes for that rule, so the example is source the pinned silverc
// compiles. Opcodes without a Build rule get no example: nothing here is invented.

function chip(id) {
  return BUILD_FUNCTIONS.find((fn) => fn.id === id) || null;
}

const MACHINE_OPS = new Set([
  'OpCheckSig',
  'OpCheckMultiSig',
  'OpBlake2b',
  'OpCheckLockTimeVerify',
  'OpCheckSequenceVerify',
]);

function opcodesFor(id) {
  return (PALETTE_OPCODES.rules[id]?.opcodes || []).filter((name) => MACHINE_OPS.has(name));
}

const MACHINES = [
  {
    title: 'Single-key',
    hint: 'OpCheckSig',
    rule: 'signature',
    then: [],
    source: 'require(checkSig(s, owner));',
    detail:
      'One Schnorr key opens the coin. The signature and the key arrive with the spend. This is the smallest compiling lock.',
  },
  {
    title: 'Absolute DAA lock',
    hint: 'tx.daa',
    rule: 'deadline',
    then: [],
    source: 'require(tx.daa >= score);',
    detail:
      'The spend waits until the BlockDAG DAA score is at or above the number you type. silverc emits OpCheckLockTimeVerify. 864000 DAA is about one day at 10 blocks per second.',
  },
  {
    title: 'Relative lock',
    hint: 'this.ageDaa / CSV family',
    rule: 'age',
    then: [],
    source: 'require(this.ageDaa >= age);',
    detail:
      'The spend waits until this output has aged by the DAA distance you type, counted from the block that funded it. silverc emits OpCheckSequenceVerify.',
  },
  {
    title: 'Hashlock',
    hint: 'OpBlake2b and a signature',
    rule: 'blake2b',
    then: [{ id: 'signature', label: 'Then add One signature' }],
    source: 'require(blake2b(pre) == byte[32](0x...));\nrequire(checkSig(s, owner));',
    detail:
      'The spend reveals bytes whose BLAKE2b image is the 32 bytes you commit, then signs. A leaked secret alone moves nothing.',
  },
  {
    title: 'HTLC / sealed payment',
    hint: 'preimage or refund after delay',
    rule: 'blake2b',
    then: [{ id: 'aged-path', label: 'Then add After it ages' }],
    source: 'require(blake2b(pre) == byte[32](0x...));\nrequire(checkSig(s, recv));\nentry aged { require(this.ageDaa >= age); }',
    detail:
      'The receiver claims with the preimage and their key. The sender refunds after a relative delay, or after an absolute DAA score if you add Another way out instead.',
  },
  {
    title: '2-of-2 channel',
    hint: 'cooperative close, timeout refund',
    rule: 'both',
    then: [{ id: 'second-path', label: 'Then add Another way out' }],
    source: 'require(checkSig(a, ka));\nrequire(checkSig(b, kb));\nentry later { require(tx.daa >= score); }',
    detail:
      'Both keys close cooperatively. The funder reclaims after a DAA score if the other party vanishes. No outside resolver.',
  },
  {
    title: 'Multisig threshold',
    hint: 'any two of three',
    rule: 'two-of-3',
    then: [],
    source: 'if (which == 1) { require(checkSig(s1, a)); require(checkSig(s2, b)); }',
    detail:
      'Three keys are fixed at compile. Any two signatures open it. Fill the three keys under the editor. One spend still happens at a time.',
  },
  {
    title: 'Dead-man switch',
    hint: 'owner now, heir after DAA',
    rule: 'owner',
    then: [{ id: 'second-path', label: 'Then add Another way out' }],
    source: 'require(checkSig(s, owner));\nentry later { require(tx.daa >= score); }',
    detail:
      'The owner spends at any time. An heir spends only after the DAA bound, if the owner stays silent. Add After it ages instead for a relative clock.',
  },
  {
    title: 'Time decay',
    hint: 'full set now, fewer signatures after DAA',
    rule: 'both',
    then: [{ id: 'second-path', label: 'Then add Another way out' }],
    source: 'require(checkSig(a, ka));\nrequire(checkSig(b, kb));\nentry later { require(tx.daa >= score); }',
    detail:
      'The full set signs now. After the DAA bound a smaller quorum can spend. Open Both signatures, then add the later path and a one-of-two check on that entry.',
  },
  {
    title: 'Conditional outcome',
    hint: 'YES, NO, refund after delay',
    rule: 'blake2b',
    then: [{ id: 'aged-path', label: 'Then add After it ages' }],
    source: 'require(blake2b(pre) == byte[32](0x...));\nentry aged { require(this.ageDaa >= age); }',
    detail:
      'The redeem commits a YES hash, a NO hash, and a delayed refund. Kaspa checks the revealed preimage and that side\'s key. It does not check the outside event. A silent resolver refunds after the delay.',
  },
];

function OpenBuild({ id, children, tone = 'solid' }) {
  const fn = chip(id);
  if (!fn) return null;
  return (
    <Link to={`/sandbox?rule=${fn.id}`} className={tone === 'solid' ? 'lx-btn lx-btn-solid' : 'lx-btn lx-btn-ghost'}>
      {children}
      {tone === 'solid' ? <ArrowRight size={15} aria-hidden="true" /> : null}
    </Link>
  );
}

const COMPACT = new Set(['constants', 'pushes', 'rejected']);
const GROUP_LIMIT = Object.freeze({ pushes: 18, rejected: 18 });

function statusOf(row) {
  if (row.author.status === 'historical') return { id: 'off', label: 'Historical inspection only' };
  if (FAILS_WHEN_RUN.has(row.name)) return { id: 'warn', label: 'Fails if run' };
  if (row.button) return { id: 'build', label: 'Build rule' };
  if (row.executes && row.same?.kind === 'emits') return { id: 'studio', label: 'Compiles in Studio' };
  if (row.executes && row.same?.kind === 'same-logic') return { id: 'same', label: 'Same logic compiles' };
  if (!row.executes) {
    if (row.klass === 'disabled') return { id: 'off', label: 'Disabled' };
    if (row.klass === 'always-illegal') return { id: 'off', label: 'Always illegal' };
    return { id: 'off', label: 'Does not run' };
  }
  return { id: 'runs', label: 'Runs on Kaspa' };
}

function cookbookOpcodeRows() {
  const compiling = new Map(compilingOpcodeButtons().map((button) => [button.name, button]));
  const rows = [];
  for (const row of ATLAS.opcodes?.table || []) {
    const name = displayedOpcodeName(row) || row.name;
    if (!name) continue;
    const klass = row.class || 'named';
    const ref = opcodeReference(name, row.byte, klass);
    const author = opcodeReadiness(row.byte,'author');
    const next = {
      author,
      name,
      byte: row.byte,
      hex: `0x${String(row.hex || row.byte.toString(16)).padStart(2, '0')}`,
      klass,
      category: opcodeCategory(row.byte, klass),
      button: author.allowed ? compiling.get(name) || null : null,
      executes: row.engine_executable === true,
      aliases: [...(row.also_known_as || []), ...(row.covenant_era_overlay?.name && row.name !== name ? [row.name] : [])],
      kip: row.covenant_era_overlay?.kip || null,
      stack: ref.stack,
      text: ref.text,
    };
    next.support = opcodeCapabilities(next);
    next.same = !author.allowed || next.button || !next.executes ? null : sameLogicFor(name);
    next.status = statusOf(next);
    rows.push(next);
  }
  rows.sort((a, b) => a.byte - b.byte);
  return rows;
}

function markedName(name, query) {
  const needle = query.trim().replace(/^0x/i, '');
  if (!needle) return name;
  const at = name.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return name;
  return (
    <>
      {name.slice(0, at)}
      <mark className="lx-mark">{name.slice(at, at + needle.length)}</mark>
      {name.slice(at + needle.length)}
    </>
  );
}

function rowMatches(row, needle) {
  if (!needle) return true;
  if (/^0x[0-9a-f]{2}$/.test(needle)) return row.hex === needle;
  const n = needle.replace(/^0x/, '');
  if (row.hex.slice(2) === n || row.hex === needle) return true;
  const hay = `${row.name} ${row.aliases.join(' ')} ${row.text} ${row.kip || ''}`.toLowerCase();
  return hay.includes(needle) || row.support.mode.includes(needle) || row.support.gate.toLowerCase().includes(needle);
}

const exampleCache = new Map();
function exampleFor(row) {
  if (!row.button) return '';
  const id = row.button.fn.id;
  if (!exampleCache.has(id)) exampleCache.set(id, applyBuildFunction('', id).trim());
  return exampleCache.get(id);
}

function OpcodeEvidence({ row }) {
  const support = row.support;
  const { build, studio, argent, visual } = support.fixtures;
  const available = [...build, ...studio];
  const example = available[0];
  const silver = example ? [build.length ? 'Build' : 'Studio', example, available.length>1 ? 'and '+(available.length-1)+' more' : ''].join(' ') :
    argent.length ? 'Emitted in a lowered Argent example' : 'No direct example in the checked sources';
  const lines = [
    ['Engine',support.gate+', '+support.mode],
    ['Stack',support.mainItems===null ? 'No successful execution' :
      'Minimum '+support.mainItems+' main, '+support.altItems+' alternate'],
    ['Conditions',support.constraints],
    ['SilverScript',silver],
    ['Argent',argent.length?argent.join(', ')+', pre-lowered source':'No example in the three checked lowerings'],
    ['Visual logic',visual.length?visual.join(', '):'No example in the seven checked projects'],
    ['Raw script',support.raw],['Simulation',support.simulation],['Wallet',support.wallet],
    ['Relay',support.relay],['Recovery',support.recovery],
  ];
  return <dl className="lx-evidence" aria-label={'Capabilities of '+row.name}>
    {lines.filter(([,description])=>description).map(([label,description])=>
      <div key={label}><dt>{label}</dt><dd>{description}</dd></div>)}
  </dl>;
}

function OpcodeProbes({ row }) {
  const [mode,accept,reject]=probes[row.byte];
  const note=mode==='skip'?'The passing branch skips this instruction. It cannot demonstrate successful execution.':
    mode==='data'?'The passing script pushes this byte as data. The failing script places it in an untaken branch.':
    mode==='covenant'?'The v1 fixture has one bound input and one authorized successor with the same covenant ID.':
    row.support.mode==='input signature'?'This shape uses empty signatures or zero keys. Signed fixtures run separately.':
    mode==='push'?'The passing script checks the payload size. The failing script truncates the payload.':
    'The v0 fixture spends one 1 KAS input into the same P2SH lock with 0.9 KAS. Sequence and lock time are zero.';
  return <details className="lx-probes">
    <summary>Native test scripts</summary>
    <p>{note} Isolated tests only. Never fund these scripts.</p>
    <div>Accepted<code>{accept}</code></div>
    <div>Rejected<code>{reject}</code></div>
  </details>;
}

function OpcodeCard({ row, query, open, onToggle }) {
  const compact = COMPACT.has(row.category);
  const [linked, setLinked] = useState(false);
  const example = open ? exampleFor(row) : '';
  async function copyLink(event) {
    event.stopPropagation();
    const url = `${window.location.origin}/opcodes#op-${row.name}`;
    if (await copyToClipboard(url)) {
      setLinked(true);
      setTimeout(() => setLinked(false), 1500);
    }
  }
  return (
    <article
      id={`op-${row.name}`}
      data-opcode={row.name}
      data-compiles={row.button ? 'yes' : 'no'}
      data-executes={row.executes ? 'yes' : 'no'}
      data-status={row.status.id}
      className={`lx-op${compact ? ' lx-op-compact' : ''}${open ? ' lx-op-open' : ''}`}
    >
      <button type="button" className="lx-op-hit" aria-expanded={open} onClick={onToggle}>
        <span className="lx-op-top">
          <span className="lx-op-name">{markedName(row.name, query)}</span>
          <span className="lx-op-hex">{row.hex}</span>
        </span>
        {row.aliases.length ? (
          <span className="lx-op-alias">also {row.aliases.map((alias, i) => <span key={alias}>{i ? ', ' : ''}{markedName(alias, query)}</span>)}</span>
        ) : null}
        {compact ? null : (
          <>
            <span className="lx-op-tags">
              <code className="lx-op-stack">{row.stack}</code>
              <span className={`lx-pill lx-pill-${row.status.id}`}>{row.status.label}</span>
              {row.kip ? <span className="lx-pill lx-pill-kip">{row.kip}</span> : null}
              <ChevronDown size={15} className="lx-op-chev" aria-hidden="true" />
            </span>
            <span className="lx-op-text">{row.text}</span>
          </>
        )}
      </button>
      {open ? (
        <div className="lx-op-more">
          <ResearchOpcode byte={row.hex} />
          {compact ? (
            <>
              <code className="lx-op-stack">{row.stack}</code>
              <p className="lx-op-text">{row.text}</p>
              <p className="lx-op-tags"><span className={`lx-pill lx-pill-${row.status.id}`}>{row.status.label}</span></p>
            </>
          ) : null}
          {row.author.status === 'historical' ? <p>{row.author.reason}</p> : (
            <><OpcodeEvidence row={row} /><OpcodeProbes row={row} /></>
          )}
          {example ? (
            <>
              <p className="lx-op-note">
                Build rule <strong>{row.button.fn.label}</strong> writes this opcode. This is the contract it writes, as the pinned silverc compiles it.
              </p>
              <SilverCode source={example} label={`${row.button.fn.label}, SilverScript`} />
            </>
          ) : row.same?.source ? (
            <>
              <p className="lx-op-note">
                {row.same.kind === 'emits'
                  ? `silverc emits this byte. ${row.same.note} ${row.same.offBuild ? 'Build has no rule for it, because a coin Build locks carries no covenant id. Write it in Studio.' : 'Build rules keep no state, so write it in Studio.'}`
                  : `This example uses other instructions. ${row.same.note}`}
              </p>
              <SilverCode source={row.same.source} label={`${row.name}, SilverScript that compiles`} />
            </>
          ) : row.same?.kind === 'stack' && !compact ? (
            <p className="lx-op-note">{row.same.note ? `${row.same.note} ${STACK_NOTE}` : STACK_NOTE}</p>
          ) : null}
          <div className="lx-op-actions">
            {row.button ? (
              <Link to={`/sandbox?rule=${row.button.fn.id}`} className="lx-btn lx-btn-solid">
                Open on Build <ArrowRight size={15} aria-hidden="true" />
              </Link>
            ) : null}
            <button type="button" className="lx-btn lx-btn-ghost" onClick={copyLink}>
              {linked ? <Check size={15} aria-hidden="true" /> : <Link2 size={15} aria-hidden="true" />}
              {linked ? 'Link copied' : 'Copy link'}
            </button>
          </div>
        </div>
      ) : null}
    </article>
  );
}

function Stat({ value, label, tone = '' }) {
  return (
    <div className={`lx-stat ${tone}`}>
      <p className="lx-stat-value">{value}</p>
      <p className="lx-stat-label">{label}</p>
    </div>
  );
}

const PAGE_LINKS = [
  ['#coin-bytes', 'What the coin stores'],
  ['#opcodes', 'Opcode index'],
  ['#compiling-locks', 'Ten compiling locks'],
  ['#closed-compiler', 'Closed on this compiler'],
];

function CompilingOpcodeDirectory({ rows, anchorRequest }) {
  const [query, setQuery] = useState('');
  const [activeClass, setActiveClass] = useState('all');
  const [fixture, setFixture] = useState('');
  const [buildsOnly, setBuildsOnly] = useState(false);
  const [openName, setOpenName] = useState(null);
  const [expanded, setExpanded] = useState(() => new Set());
  const [focusRequest, setFocusRequest] = useState(null);
  const searchRef = useRef(null);
  const compilingCount = rows.filter((row) => row.button).length;
  const buildCount = rows.filter((row) => row.status.id === 'build').length;
  const runsCount = rows.filter((row) => row.status.id === 'runs').length;
  const studioCount = rows.filter((row) => row.status.id === 'studio').length;
  const sameCount = rows.filter((row) => row.status.id === 'same').length;
  const failsCount = rows.filter((row) => row.status.id === 'warn').length;
  const historicalCount = rows.filter((row) => row.author.status === 'historical').length;
  const offCount = rows.filter((row) => row.status.id === 'off' && row.author.status !== 'historical').length;

  const classCount = useMemo(() => {
    const counts = new Map();
    for (const row of rows) counts.set(row.category, (counts.get(row.category) || 0) + 1);
    return counts;
  }, [rows]);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (fixture && !row.support.fixtures[fixture]?.length) return false;
      if (buildsOnly && !row.button) return false;
      if (activeClass !== 'all' && row.category !== activeClass) return false;
      return rowMatches(row, needle);
    });
  }, [rows, query, activeClass, buildsOnly, fixture]);
  const groups = OPCODE_CATEGORIES.map((cat) => ({
    ...cat,
    rows: filtered.filter((row) => row.category === cat.id),
  })).filter((group) => group.rows.length);
  const filters = [{ id: 'all', label: 'All opcodes', count: rows.length }, ...OPCODE_CATEGORIES.map((cat) => ({ ...cat, count: classCount.get(cat.id) || 0 }))];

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

  const revealRow = useCallback((row) => {
    // A deep link or a search can reveal a row past the compact group limit.
    // Keep that row available when its details close or the filter clears.
    const limit = GROUP_LIMIT[row.category];
    if (limit && rows.filter((entry) => entry.category === row.category).indexOf(row) >= limit) {
      setExpanded((prev) => prev.has(row.category) ? prev : new Set(prev).add(row.category));
    }
    setOpenName(row.name);
  }, [rows]);

  useEffect(() => {
    function fromHash() {
      let hash;
      try { hash = decodeURIComponent(window.location.hash || ''); } catch { return; }
      if (!hash.startsWith('#op-')) return;
      const name = hash.slice(4);
      const row = rows.find((entry) => entry.name === name);
      if (!row) return;
      setQuery('');
      setActiveClass('all');
      setBuildsOnly(false); setFixture('');
      revealRow(row);
      setFocusRequest({ hash });
    }
    fromHash();
    window.addEventListener('hashchange', fromHash);
    return () => window.removeEventListener('hashchange', fromHash);
  }, [rows, anchorRequest, revealRow]);

  useLayoutEffect(() => {
    if (!focusRequest) return;
    const target = document.getElementById(focusRequest.hash.slice(1));
    target?.querySelector('.lx-op-hit')?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'start' });
  }, [focusRequest]);

  const narrowed = Boolean(query.trim()) || activeClass !== 'all' || buildsOnly || fixture;
  function visibleRows(group) {
    const limit = GROUP_LIMIT[group.id];
    if (!limit || narrowed || expanded.has(group.id)) return group.rows;
    return group.rows.slice(0, limit);
  }

  const shown = groups.reduce((sum, group) => sum + visibleRows(group).length, 0);
  const list = groups.length === 0 ? (
    <div className="lx-empty">
      <p>No opcode matches that.</p>
      <button type="button" className="lx-btn lx-btn-ghost" onClick={() => { setQuery(''); setActiveClass('all'); setBuildsOnly(false); setFixture(''); }}>
        Clear the search
      </button>
    </div>
  ) : (
    <div className="lx-groups">
      {groups.map((group) => (
        <section key={group.id} className="lx-group" aria-labelledby={`grp-${group.id}`} data-group={group.id}>
          <header className="lx-group-head">
            <h3 id={`grp-${group.id}`} className="lx-group-title">
              {group.label}
              <span className="lx-group-count">{group.rows.length}</span>
            </h3>
            <p className="lx-group-note">{group.note}</p>
          </header>
          <div className={COMPACT.has(group.id) ? 'lx-grid lx-grid-compact' : 'lx-grid'}>
            {visibleRows(group).map((row) => (
              <OpcodeCard
                key={row.name}
                row={row}
                query={query}
                open={openName === row.name}
                onToggle={() => openName === row.name ? setOpenName(null) : revealRow(row)}
              />
            ))}
          </div>
          {visibleRows(group).length < group.rows.length ? (
            <div className="lx-group-more">
              <button type="button" className="lx-btn lx-btn-ghost" onClick={() => setExpanded((prev) => new Set(prev).add(group.id))}>
                Show all {group.rows.length} <ChevronDown size={15} aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </section>
      ))}
    </div>
  );

  return (
    <section id="opcodes" className="lx-directory" data-testid="cookbook-opcodes" data-opcode-count={rows.length}>
      <aside className="lx-rail" aria-label="Find an opcode">
        <div className="lx-rail-inner">
          <label className="lx-search">
            <span className="sr-only">Find an opcode</span>
            <Search size={16} className="lx-search-icon" aria-hidden="true" />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Escape') setQuery(''); }}
              placeholder="Name, hex or word"
              autoComplete="off"
              spellCheck={false}
              type="search"
            />
            {query ? (
              <button type="button" className="lx-search-clear" aria-label="Clear the search" onClick={() => { setQuery(''); searchRef.current?.focus(); }}>
                <X size={14} aria-hidden="true" />
              </button>
            ) : (
              <kbd className="lx-kbd">/</kbd>
            )}
          </label>
          <label className="lx-evidence-filter">
            Emitted in
            <select value={fixture} onChange={event=>setFixture(event.target.value)}>
              <option value="">All bytes</option>
              <option value="build">Build examples</option>
              <option value="studio">Studio examples</option>
              <option value="argent">Argent lowerings</option>
              <option value="visual">Visual projects</option>
            </select>
          </label>
          <p className="lx-rail-count" aria-live="polite">{shown} of {rows.length} shown</p>
          <div className="lx-filters" role="group" aria-label="Opcode groups">
            {filters.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-pressed={activeClass === f.id}
                onClick={() => setActiveClass(f.id)}
                className="lx-filter"
              >
                <span className="lx-filter-label">{f.label}</span>
                <span className="lx-filter-count">{f.count}</span>
              </button>
            ))}
          </div>
          <button type="button" aria-pressed={buildsOnly} onClick={() => setBuildsOnly((value) => !value)} className="lx-toggle">
            <span className="lx-switch" aria-hidden="true"><span /></span>
            Build rules only
            <span className="lx-filter-count">{compilingCount}</span>
          </button>
        </div>
      </aside>
      <div className="lx-directory-main">
        <div className="lx-section-head">
          <h2 className="lx-h2">The opcode index</h2>
          <p className="lx-section-lede">
            Open any byte to check its stack, execution context and limits. Filter by examples that contain the instruction.
            Pushed data does not count. Compiler output alone cannot establish that a path runs or that a wallet can spend it.
            Build emits OpReturn, counted here under “Fails if run”.
          </p>
          <div className="lx-legend">
            <span className="lx-pill lx-pill-build">Build rule {buildCount}</span>
            <span className="lx-pill lx-pill-studio">Compiles in Studio {studioCount}</span>
            <span className="lx-pill lx-pill-same">Same logic compiles {sameCount}</span>
            <span className="lx-pill lx-pill-runs">Runs on Kaspa {runsCount}</span>
            <span className="lx-pill lx-pill-warn">Fails if run {failsCount}</span>
            <span className="lx-pill lx-pill-off">Historical inspection only {historicalCount}</span>
            <span className="lx-pill lx-pill-off">Does not run {offCount}</span>
          </div>
        </div>
        {list}
      </div>
    </section>
  );
}

function OpcodeHero({ rows }) {
  const compiling = rows.filter((row) => row.button).length;
  // The node admits five traps that always fail when reached. Covex authoring policy is separate.
  const executes = rows.filter((row) => row.executes && !FAILS_WHEN_RUN.has(row.name)).length;
  const kip = rows.filter((row) => row.kip).length;
  return (
    <header className="lx-hero">
      <p className="lx-kicker">Opcodes</p>
      <h1 className="h-display lx-title">
        Every opcode Kaspa <span className="text-kaspa-green light:text-teal-700">names</span>.
      </h1>
      <p className="lx-lede">
        Look up a byte, inspect its stack effect and see how to write it. Execution depends on the inputs and transaction context.
        The node count includes 0xa6. Covex keeps that byte for historical inspection only.
      </p>
      <div className="lx-stats">
        <Stat value={rows.length} label="byte values" />
        <Stat value={executes} label="can run in Rusty Kaspa v2.1.0" />
        <Stat value={compiling} label="emitted by Build rules" tone="lx-stat-accent" />
        <Stat value={kip} label="covenant era opcodes" />
      </div>
      <nav className="lx-jump" aria-label="Sections">
        {PAGE_LINKS.map(([href, label]) => (
          <a key={href} href={href} className="lx-jump-link">{label}<ArrowRight size={14} aria-hidden="true" /></a>
        ))}
        <Link className="lx-jump-link" to="/roadmap#opcodes">Research proposals<ArrowRight size={14} aria-hidden="true" /></Link>
      </nav>
    </header>
  );
}

function MachineCard({ machine, index, onOpcode }) {
  const fn = chip(machine.rule);
  const opcodes = opcodesFor(machine.rule);
  return (
    <li data-testid="cookbook-machine" className="lx-card lx-machine">
      <div className="lx-machine-head">
        <span className="lx-machine-num">{String(index + 1).padStart(2, '0')}</span>
        <code className="lx-machine-hint">{machine.hint}</code>
      </div>
      <h3 className="lx-h3">{machine.title}</h3>
      <p className="lx-body">{machine.detail}</p>
      {machine.source ? <SilverCode source={machine.source} label="Core lines" /> : null}
      <div className="lx-machine-foot">
        {opcodes.length > 0 ? (
          <p className="lx-machine-ops">
            {opcodes.map((name) => <a key={name} href={`#op-${name}`} className="lx-op-chip" onClick={onOpcode}>{name}</a>)}
          </p>
        ) : null}
        {fn ? <p className="lx-machine-rule">Build rule: {fn.label}.</p> : null}
        <div className="lx-op-actions">
          <OpenBuild id={machine.rule}>Open on Build</OpenBuild>
          {machine.then.map((step) => (
            <OpenBuild key={step.id} id={step.id} tone="quiet">
              {step.label}
            </OpenBuild>
          ))}
        </div>
      </div>
    </li>
  );
}

const COMPILER_LIMITS = [
  ['Several signatures', 'checkMultiSig is refused. Count checkSig results instead, for example (checkSig(a, k1) ? 1 : 0) + (checkSig(b, k2) ? 1 : 0), and require the count to reach your threshold.'],
  ['Smaller or larger of two', 'min, max and abs are refused. Use a ternary: int m = a < b ? a : b;'],
  ['A list in state', 'An int[] state field is refused. Keep one int field per total, or a 32 byte Merkle root for a list of any size.'],
  ['Which input made an output', 'OpOutputAuthorizingInput is not callable. OpAuthOutputIdx(this.activeInputIndex, n) with OpInputCovenantId and OpCovOutputIdx reaches the same output.'],
  ['Returning new state', 'return({ ... }) does not parse. Write return(State { ... }), or validateOutputState(i, State { ... }) to check the next coin.'],
  ['Bytes to a number', 'The cast int(bytes) is refused. OpBin2Num(byte[](b)) turns bytes into an int.'],
  ['Shifts and array writes', 'Shifts on ints and assigning into an array element are refused. Multiply or divide by a power of two, or build a fresh array.'],
  ['Hashes and signed data', 'blake2b and blake3 are functions. checkMsgSig(sig, hash, key) checks a signed message when sig is a datasig. OpBlake3 and OpCheckSigFromStack are not callable by name.'],
  ['Historical proofs', 'The pinned compiler can emit opcode 0xa6. Kaspa discourages its use for security reasons. SilverScript 1.0.3 removed the proof functions.'],
];

export default function OpcodeCookbook() {
  const rows = useMemo(() => cookbookOpcodeRows(), []);
  const [anchorRequest, setAnchorRequest] = useState(0);
  function revisitOpcode(event) {
    // Following the current fragment again produces no hashchange.
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey ||
        event.shiftKey || event.altKey || event.currentTarget.hash !== window.location.hash) return;
    event.preventDefault();
    setAnchorRequest((id) => id + 1);
  }
  return (
    <div className="lx-page opx-root relative pb-24">
      <div className="lx-wrap">
        <OpcodeHero rows={rows} />
        <section id="coin-bytes" className="lx-block" aria-labelledby="coin-bytes-title">
          <div className="lx-section-head">
            <p className="lx-kicker">The coin</p>
            <h2 id="coin-bytes-title" className="lx-h2">What the coin stores</h2>
            <p className="lx-section-lede">The output commits to the redeem script. It does not contain the script.</p>
          </div>
          <div className="lx-card">
            <p className="lx-body"><b>Locking script, 35 bytes.</b> aa, then 20, then the 32 byte blake2b of the redeem script, then 87. aa hashes the value on top of the stack. 20 pushes those 32 bytes. 87 checks the two values are equal. Spending reveals the redeem script, and that script has to hash to the commitment already in the output.</p>
            <p className="lx-body"><b>Signature, 66 bytes.</b> 41, the 64 byte Schnorr signature, and 01. 41 pushes the next 65 bytes. Those 65 bytes are the signature followed by 01, which is SIG_HASH_ALL. The sighash covers the locking script, the 35 byte wrapper, not the redeem script. The wallet rebuilds that digest from the transaction. The page does not hand the wallet a digest to sign.</p>
            <p className="lx-body"><b>Lock checks.</b> OpCheckLockTimeVerify (b0) and OpCheckSequenceVerify (b1) pop the value they check. OpDrop after either one drops the signature, and the spend fails. The locks on this page do not put a drop there.</p>
            <p className="lx-body"><b>Size.</b> The consensus element limit since Toccata is 1,000,000. boundedRefund.js and cushionMarket.js still refuse a redeem longer than 520 bytes. That limit is local to those two files.</p>
          </div>
        </section>
        <CompilingOpcodeDirectory rows={rows} anchorRequest={anchorRequest} />

        <section id="compiling-locks" className="lx-block" aria-labelledby="compiling-locks-title">
          <div className="lx-section-head">
            <p className="lx-kicker">Patterns</p>
            <h2 id="compiling-locks-title" className="lx-h2">Ten compiling locks</h2>
            <p className="lx-section-lede">Each one is a covenant that production silverc emits. Open it on Build.</p>
          </div>
          <ol className="lx-machines">
            {MACHINES.map((machine, index) => (
              <MachineCard key={machine.title} machine={machine} index={index} onOpcode={revisitOpcode} />
            ))}
          </ol>
        </section>

        <section id="closed-compiler" className="lx-block" aria-labelledby="closed-compiler-title">
          <div className="lx-card lx-callout">
            <p className="lx-kicker">Limits</p>
            <h2 id="closed-compiler-title" className="lx-h2">Closed on this compiler</h2>
            <p className="lx-body">
              This silverc rejects the tokens <code className="lx-inline">lockingBytecode</code> and{' '}
              <code className="lx-inline">scriptPublicKey</code>. The field scriptPubKey compiles and the output script rule emits OpTxOutputSpk. The input script, the length opcodes, and the slice opcodes are rules. Keep existing proof contracts for inspection only. Do not rely on opcode 0xa6 for new funds.
            </p>
            <p className="lx-body">
              Two things older versions of this page called closed work today in SilverScript. A lock that renews itself is a covenant whose entry
              checks its own next output with <code className="lx-inline">validateOutputState</code>, so the coin continues with new state. A member
              list lives as a 32 byte Merkle root in state or in the constructor, and an entry checks a member&apos;s path against it, so the list can be
              any size. Only the old hand built Pay list and Refreshing lock kinds, which predate SilverScript, stay closed on Recover. What this compiler accepts and refuses is listed under{' '}
              <a href="#compiler-limits" className="text-kaspa-green hover:underline">Compiler limits</a>.
            </p>
          </div>
        </section>
        <section id="compiler-limits" className="lx-block" aria-labelledby="compiler-limits-title" data-testid="cookbook-compiler-limits">
          <div className="lx-section-head">
            <p className="lx-kicker">Language</p>
            <h2 id="compiler-limits-title" className="lx-h2">Compiler limits</h2>
            <p className="lx-section-lede">See which forms the current compiler rejects and how to rewrite them.</p>
          </div>
          <div className="lx-card">
            {COMPILER_LIMITS.map(([title, text]) => (
              <p key={title} className="lx-body"><b>{title}.</b> {text}</p>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
