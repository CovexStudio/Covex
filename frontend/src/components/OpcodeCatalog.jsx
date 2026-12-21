import { cloneElement, lazy, Suspense, useId, useLayoutEffect, useRef, useState } from 'react';
import { matchOpcode, opcodeChoices, opcodeLibrary } from '../lib/opcodeChoices.js';
import { EXECUTABLE_OPCODES } from '../lib/opcodeScript.js';
import {
  Ban, ChevronRight, Fingerprint, GitBranch, Hash, Info, KeyRound, Layers,
  Link2, Plus, Rows3, Scissors, Search, Star, ToggleLeft,
} from '../lib/routeIcons.js';
import { choicesFor } from '../lib/opcodeAuthoring.js';
import RawInstruction from './RawInstruction.jsx';
import OpcodeAuthor from './OpcodeAuthor.jsx';
import './opcodeExamples.css';
import './opcodeCatalog.css';

const families = {
  Constants: ['Constants & data', Hash],
  Control: ['Control flow', GitBranch],
  Stack: ['Stack', Layers],
  Splice: ['Byte strings', Scissors],
  Logic: ['Logic', ToggleLeft],
  Numbers: ['Arithmetic', Plus],
  Crypto: ['Hashes & proofs', Fingerprint],
  Signatures: ['Signatures', KeyRound],
  Transaction: ['Transaction', Rows3],
  Covenants: ['Covenants', Link2],
  'Inspection only': ['Inspection only', Ban],
};

// Group the mixed byte ranges by purpose without changing the engine table
// or which complete fragments the editor can accept.
function category({ byte, family, mode }) {
  if (family === 'Inspection only') return family;
  if (mode === 'covenant context') return 'Covenants';
  if (mode === 'signed digest') return 'Signatures';
  if (byte === 0xcd || byte === 0xce) return 'Numbers';
  if ([0xa6, 0xa7, 0xa8, 0xaa, 0xd9, 0xda].includes(byte)) return 'Crypto';
  return family;
}
const topics = {
  OpCheckLockTimeVerify:'lock time timelock date deadline duration daa score timestamp utc',
  OpCheckSequenceVerify:'relative timelock duration age from funding daa',
  OpCheckSigFromStack:'signed oracle outcome provider message threshold add oracle observation',
  OpCheckSig:'spend authorization owner signer public key signature',
  OpTxOutputAmount:'payout minimum amount exact kas recipient change',
  OpTxInputAmount:'payment balance input amount deduction fee',
  OpTxOutputSpk:'recipient address destination output script',
  OpSHA256:'hashlock hash comparison preimage commitment',
  OpCheckMultiSig:'joint co-sign multiple keys threshold multisignature escrow',
};
const library = opcodeLibrary.map(row => ({ ...row, family: category(row) }));
const appendable = library.filter(row => row.fragment && row.byte !== 0xa6).length;
const known = new Map(library.map(op => [op.hex, op]));
const OpcodeExamples = lazy(() => import('./OpcodeExamples.jsx').catch(() => ({
  default: () => <p role="alert">Examples could not load. Check your connection and reload the page.</p>,
})));

function OpcodeNotes({ row, id, children }) {
  const [expanded, setExpanded] = useState(false);
  const { build, studio, argent } = row.fixtures;
  const compilers = [build.length && 'SilverScript', studio.length && 'Studio', argent.length && 'Argent'].filter(Boolean);
  return (
    <div className="desk-opcode-notes" id={id}>
      <strong>Byte {row.byte}, {row.gate}, {row.mode}</strong>
      <code>{row.stack}</code>
      {row.byte === 0xa6
        ? <p>Historical proof verifier. Kaspa discourages this instruction for security reasons. Do not use it to secure new funds. SilverScript 1.0.3 removed proof authoring.</p>
        : children || <p>{row.text}</p>}
      {row.constraints && <p>{row.constraints}</p>}
      {(!row.fragment || row.gate === 'Trap') && <p>{row.raw}</p>}
      {row.aliases.length > 0 && <p>Aliases {row.aliases.join(', ')}</p>}
      {compilers.length > 0 && <p>{row.byte === 0xa6 ? 'Historical example only' : 'Seen in examples'}, {compilers.join(', ')}</p>}
      <details className="op-lesson" onToggle={event => {
        setExpanded(event.currentTarget.open);
        if (event.currentTarget.open) reveal(event.currentTarget);
      }}>
        <summary><ChevronRight size={14} aria-hidden="true" />Examples and limits</summary>
        {expanded && <Suspense fallback={<p role="status">Loading examples</p>}>
          <OpcodeExamples row={row} />
        </Suspense>}
      </details>
    </div>
  );
}

const key = 'covex.build.opcodes.v1';
function readChoices() {
  try { return opcodeChoices(JSON.parse(window.localStorage.getItem(key))); }
  catch { return opcodeChoices(); }
}

// Keep the editor and surrounding page still while inspecting a long entry.
function reveal(element) {
  requestAnimationFrame(() => {
    const list = element.closest('.opcode-results');
    if (!list) return;
    const r = element.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    if (r.top < box.top || r.bottom > box.bottom) list.scrollTop += r.top - box.top;
  });
}

function navigate(event) {
  const { key, target } = event;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
  if (target.closest('.oa-raw')) return;
  const search = target.matches('input[type=search]');
  const current = target.closest('.oa-direct, .opcode-family > summary, .desk-opcode');
  if (!search && !current) return;
  const panel = event.currentTarget;
  const inspect = current?.querySelector('button[aria-expanded]');
  if (!search && !current?.matches('.oa-direct') && (key === 'ArrowRight' || key === 'ArrowLeft')) {
    event.preventDefault();
    const open = key === 'ArrowRight';
    if (!inspect) current.parentElement.open = open;
    else if (open !== (inspect.getAttribute('aria-expanded') === 'true')) {
      inspect.focus();
      inspect.click();
    } else if (!open) current.closest('.opcode-family')?.querySelector('summary').focus();
    return;
  }
  if (!(search ? ['ArrowDown','ArrowUp'] : ['ArrowDown','ArrowUp','Home','End']).includes(key)) return;
  const controls = panel.querySelectorAll('.oa-direct, .opcode-family > summary, .opcode-family[open] .desk-opcode, .opcode-results > .opcode-board .desk-opcode');
  if (!controls.length) return;
  event.preventDefault();
  const i = Array.prototype.indexOf.call(controls, current);
  let next = controls[key === 'Home' ? 0 : key === 'End' ? controls.length - 1 : i + (key === 'ArrowDown' ? 1 : -1)];
  if (search) {
    const first = panel.querySelector('.opcode-family[open] .desk-opcode');
    next = key === 'ArrowDown' ? first || controls[0] : controls[controls.length - 1];
  }
  const to = next?.querySelector('button') || next;
  if (to) to.focus();
  else if (key === 'ArrowUp') panel.querySelector('input').focus();
}

/** Only catalog byte IDs are saved. A favorite never inserts an instruction. */
function MetadataEditor({editor,onApplied}) {
  return cloneElement(editor,{onApplied});
}

export default function OpcodeCatalog({ onPick, oracle, author, raw }) {
  const [session,configure]=useState(null);
  const [previous,remember]=useState(null);
  const list = useRef(null);
  const back=useRef(null);
  const finish=applied=>{
    if (back.current) back.current.applied=applied;
    configure(null);
  };
  // Restore focus with this state transition. A delayed animation-frame
  // callback can steal the next keystroke from the editor or search field.
  useLayoutEffect(()=>{
    if (session) {
      back.current={trigger:session.trigger,scroll:session.scroll};
      return;
    }
    const target=back.current;
    if (!target) return;
    back.current=null;
    if (list.current) list.current.scrollTop=target.scroll;
    if (!target.applied && target.trigger.getClientRects().length) target.trigger.focus({preventScroll:true});
  },[session]);
  const [query, setQuery] = useState('');
  const [view, setView] = useState('All');
  const [detail, setDetail] = useState('');
  const [info, setInfo] = useState(false);
  const [choices, setChoices] = useState(readChoices);
  const prefix = useId();
  const q = query.trim().toLowerCase();
  const candidates = view === 'All' ? library
    : (view === 'Favorites' ? choices.favorites : choices.recent).map(hex => known.get(hex));
  const rows = candidates.filter(row => String(row.byte) === q || matchOpcode(row, q)
    || topics[row.name]?.includes(q) || families[row.family][0].toLowerCase().includes(q));
  const reset = () => {
    list.current.scrollTop = 0;
    setDetail('');
    setInfo(false);
  };
  const save = changes => {
    const next = opcodeChoices({ ...choices, ...changes });
    setChoices(next);
    try { window.localStorage.setItem(key, JSON.stringify(next)); } catch { /* Tab-only in private mode. */ }
  };
  const begin=(row,trigger)=>{
    configure({row,trigger,raw:!!author.raw,argent:!!author.argent,scroll:trigger.closest(".opcode-results")?.scrollTop ?? 0,source:author.source,cursor:author.cursor(),network:author.network,project:author.project});
  };
  const board = members => (
    <div className="opcode-board">
      {members.map(row => {
        const historical = row.byte === 0xa6;
        const configurable=!historical && author && (row.name==='OpCheckSigFromStack'||!author.raw&&choicesFor(row.name).length>0);
        const favorite = choices.favorites.includes(row.hex);
        const open = detail === row.hex;
        const id = prefix + row.hex;
        return (
          <div key={row.hex} data-opcode-entry={row.hex}>
            <div className="desk-opcode">
              <button type="button" aria-expanded={open} title={configurable?'Configure '+row.name:undefined} aria-description={configurable?(author.raw?'Configure a signed outcome':author.argent?'Configure an Argent condition':'Configure a SilverScript condition'):undefined} aria-controls={open ? id : undefined}
                aria-label={`Inspect ${row.name} (0x${row.hex})`}
                onClick={event => {
                  if (configurable) {
                    begin(row,event.currentTarget);
                    return;
                  }
                  setDetail(open ? '' : row.hex);
                  if (!open) reveal(event.currentTarget.closest('[data-opcode-entry]'));
                }}>
                <span>{row.name}</span><span className="desk-byte">{configurable && <ChevronRight className="oa-arrow" size={14} aria-hidden="true"/>}0x{row.hex}</span>
              </button>
              {row.fragment && <>
                {onPick && historical && (
                  <button type="button" className="desk-append" data-script-opcode={row.name}
                    aria-label="Proof opcode safety notice" title="Historical inspection only" aria-expanded={open}
                    onClick={event => {
                      setDetail(open ? '' : row.hex);
                      if (!open) reveal(event.currentTarget.closest('[data-opcode-entry]'));
                    }}>
                    <Info size={16} aria-hidden="true" />
                  </button>
                )}
                {onPick && !historical && (
                  <button type="button" className="desk-append" data-script-opcode={row.name}
                    aria-label={`Append ${row.name}`} title={`Append ${row.name} to the raw script`}
                    onClick={() => {
                      if (onPick(row.fragment) === false) return;
                      save({ recent: [row.hex, ...choices.recent] });
                    }}>
                    <Plus size={16} aria-hidden="true" />
                  </button>
                )}
                <button type="button" aria-label={`Favorite ${row.name}`} aria-pressed={favorite}
                  title={favorite ? 'Remove from favorites' : 'Add to favorites'}
                  onClick={() => save({ favorites: favorite ? choices.favorites.filter(hex => hex !== row.hex)
                    : [row.hex, ...choices.favorites] })}>
                  <Star size={15} aria-hidden="true" fill={favorite ? 'currentColor' : 'none'} />
                </button>
              </>}
            </div>
            {open && <OpcodeNotes row={row} id={id}>
              {raw && onPick && !historical && row.fragment && row.gate!=='Trap' && <RawInstruction row={row} raw={raw}
                cancel={()=>{
                  document.getElementById(id)?.parentElement.querySelector('.desk-opcode button')?.focus();
                  setDetail('');
                }}
                apply={instruction=>{
                  if (onPick(instruction)===false) return;
                  save({recent:[row.hex,...choices.recent]});
                  setDetail('');
                }}/>}
            </OpcodeNotes>}
          </div>
        );
      })}
    </div>
  );

  return (
    <aside className="opcode-catalog" aria-label="Opcode library" onKeyDown={session && author ? undefined : navigate}
      data-opcode-catalog="1" data-opcode-count={EXECUTABLE_OPCODES.length} data-reference-count={library.length}>
      {session && author && <OpcodeAuthor session={session} author={author}
        metadata={!session.raw && !session.argent && session.row.name==='OpCheckSigFromStack' && oracle ? <MetadataEditor editor={oracle} onApplied={()=>finish(true)}/> : null}
        previous={previous?.project===author.project?previous:null}
        cancel={()=>finish(false)} complete={record=>{
          if (!author.apply(record.after,session.source)) return;
          save({recent:[session.row.hex,...choices.recent]});
          remember({...record,project:author.project});
          finish(true);
        }}>
        <OpcodeNotes row={session.row} id={prefix+'details'}/>
      </OpcodeAuthor>}
      <div className="opcode-catalog-head">
        <h2 className="opcode-catalog-title">Opcodes</h2>
        <button type="button" className="opcode-info" title="About opcodes"
          aria-label="About opcodes" aria-expanded={info} aria-controls={prefix + 'info'}
          onClick={() => { list.current.scrollTop = 0; setInfo(!info); }}>
          <Info size={16} aria-hidden="true" />
        </button>
        <label className="opcode-search">
          <Search size={16} aria-hidden="true" />
          <span className="sr-only">Search opcodes by name, family or byte</span>
          <input type="search" value={query} placeholder="Search opcodes"
            onFocus={event => {
              if (event.relatedTarget?.closest?.('.op-lesson')) list.current.scrollTop = 0;
            }}
            onChange={event => { setQuery(event.target.value); reset(); }}
            spellCheck={false} autoCapitalize="none" autoCorrect="off" />
        </label>
        <div className="desk-opcode-views" role="group" aria-label="Filter opcodes">
          {['All', 'Favorites', 'Recent'].map(name => (
            <button key={name} type="button" aria-pressed={view === name}
              onClick={() => { setView(name); reset(); }}>{name}</button>
          ))}
        </div>
      </div>
      <p className="sr-only" role="status">{rows.length} {rows.length === 1 ? 'instruction' : 'instructions'}</p>
      <div className="opcode-results" ref={list}>
        <div hidden={!info} id={prefix + 'info'} className="opcode-guide">
          <p>Of {library.length} bytes, {appendable} can be appended in Raw script. Five always fail when reached. The other {library.length - appendable} are for inspection only.</p>
          <p>Use ↑ and ↓ to browse, → to expand and ← to collapse. Select a name to inspect the instruction or configure a supported condition.</p>
        </div>
        {view === 'All' && (!q || 'add oracle'.includes(q) || q==='signed outcome') && oracle && (author ?
          <button type="button" className="oa-direct" onClick={event=>begin(known.get('d7'),event.currentTarget)}>
            <KeyRound size={16} aria-hidden="true"/>Add Oracle<ChevronRight size={14} aria-hidden="true"/>
          </button> : oracle)}
        {view === 'All' ? Object.entries(families).map(([family, [title, Icon]]) => {
          const members = rows.filter(row => row.family === family);
          if (!members.length) return null;
          return (
            <details key={q ? `${family}:open` : family} className="opcode-family"
              data-opcode-family={family} {...(q ? { open: true } : {})}>
              <summary>
                <Icon size={16} aria-hidden="true" />
                <span>{title}</span>
                <span className="opcode-family-count">{members.length}</span>
                <ChevronRight className="opcode-arrow" size={14} aria-hidden="true" />
              </summary>
              {board(members)}
            </details>
          );
        }) : board(rows)}
        {!rows.length && (
          <p className="opcode-catalog-empty">
            {q ? 'No matching opcode in this list.' : view === 'Favorites'
              ? 'Use the star beside an opcode to save it here.' : 'Inserted instructions appear here.'}
          </p>
        )}
      </div>
    </aside>
  );
}
