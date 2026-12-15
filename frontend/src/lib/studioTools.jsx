/* eslint-disable react-refresh/only-export-components -- tool constants and their block renderers ship together, same as puckConfig */
// The Studio tool set. A page gets content only from these tools, placed one
// at a time on an empty canvas. There is no recipe, no look preset, and no
// starter page in this module.
//
// Every tool reads the root tokens (color, type scale, space, radius, max
// width) through CSS custom properties that the root sets. Changing a token
// changes every block that reads it.
//
// Rails: nothing here signs, fetches, or sends KAS. A value shows only what the
// node already returned for this coin; an empty read stays empty. The entry
// form lists the source's own entry names and starts with empty arguments. The
// wallet request calls the existing handNextOutput and shows what it returns.
import { useState } from 'react';
import { imageField, colorField } from './puckFieldFactories.jsx';
import { isUploadedImg } from './uploadedImage.js';
import { SAFE_COLOR } from './safeColor';
import { handNextOutput } from './handNextOutput.js';
import { validateButtonLabel } from './studioLabels.js';
import { lockEntryModel, prepareWalletRequest, validateWalletRequest } from './studioEntries.js';
import { checkArgValue, defaultEntryButtonText, humanEntryLabel, parseArgType, typeLabel } from './entryArgs.js';
import { CoinRuleBody } from './studioCoinRule.jsx';
import { CoinCoverBody, COVER_ARTS, COVER_LAYOUTS } from './studioCover.jsx';
import { MatchList } from './matchList.jsx';
import { STUDIO_FACES, studioFaceStyle } from './studioFaces.js';

export { STUDIO_FACES, studioFaceStyle };

// {{token}} in a Heading or Text shows the value the node already returned for
// this page. A token with no value shows nothing: an empty read stays empty.
export function liveText(text, live) {
  const str = String(text ?? '');
  if (!str.includes('{{')) return str;
  return str.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (m, key) => {
    const v = key.split('.').reduce((o, k) => (o == null || typeof o !== 'object' ? undefined : o[k]), live || {});
    return v === undefined || v === null || typeof v === 'object' ? '' : String(v);
  });
}

// There is no cap on locks. A page lists every lock the developer adds.
let lockNames = [];

/** Studio tells the tools which locks the page has, so the Lock field lists every one. */
export function setStudioLockNames(names) {
  lockNames = Array.isArray(names) ? names.map((name) => String(name || '')) : [];
}

/** Options for the Lock field: one per lock on the page, and at least the first. */
export function studioLockOptions() {
  const count = Math.max(1, lockNames.length);
  return Array.from({ length: count }, (_, i) => option(
    `${i === 0 ? 'This lock' : `Saved lock ${i + 1}`}${lockNames[i] ? `: ${lockNames[i]}` : ''}`,
    i,
  ));
}

/** The tools a creator places. Order is the order of the tool list. */
export const STUDIO_TOOL_IDS = Object.freeze([
  'Stack',
  'Row',
  'Grid',
  'Spacer',
  'Heading',
  'Text',
  'Divider',
  'Image',
  'CoinCover',
  'MatchList',
  'CoinValue',
  'CoinRule',
  'EntryForm',
  'WalletRequest',
  'EntryButton',
  'CombinedRequest',
]);

export const STUDIO_TOOL_ROWS = Object.freeze([
  { id: 'Stack', name: 'Stack', oneLiner: 'Blocks one under the other.', category: 'Layout' },
  { id: 'Row', name: 'Row', oneLiner: 'Blocks side by side. Wraps on a phone.', category: 'Layout' },
  { id: 'Grid', name: 'Grid', oneLiner: 'Two to four columns. One column on a phone.', category: 'Layout' },
  { id: 'Spacer', name: 'Spacer', oneLiner: 'Empty space, measured in the space token.', category: 'Layout' },
  { id: 'Heading', name: 'Heading', oneLiner: 'A title you type. Size comes from the type scale.', category: 'Text' },
  { id: 'Text', name: 'Text', oneLiner: 'A paragraph you type.', category: 'Text' },
  { id: 'Divider', name: 'Divider', oneLiner: 'A one-pixel rule.', category: 'Layout' },
  { id: 'Image', name: 'Image', oneLiner: 'An image you upload. No outside links.', category: 'Media' },
  { id: 'CoinCover', name: 'Coin cover', oneLiner: 'An opening section whose art is drawn from this coin: a seal, a block score ledger, growth rings, a cipher grid, a price needle, cent digits, a chess board, a tic tac toe grid, or two matching coins.', category: 'Media' },
  { id: 'MatchList', name: 'Match list', oneLiner: 'Waiting and live coins of one script, plus the fee and the rules written on this page. Each coin is one match.', category: 'Lock' },
  { id: 'CoinValue', name: 'Coin value', oneLiner: 'Amount, address, covenant id, or script hash, as the node returned it.', category: 'Lock' },
  { id: 'CoinRule', name: 'Coin rule', oneLiner: 'The rule of a plain coin in words, its live state, and Move to my wallet. Only the named key may add.', category: 'Lock' },
  { id: 'EntryForm', name: 'Entry form', oneLiner: 'The entry names from this lock\u2019s source. Arguments start empty.', category: 'Lock' },
  { id: 'WalletRequest', name: 'Wallet request', oneLiner: 'Shows the request handNextOutput builds. It does not sign or send.', category: 'Lock' },
  { id: 'EntryButton', name: 'Entry button', oneLiner: 'One entry as a button with its argument fields. It prepares a wallet request.', category: 'Lock' },
  { id: 'CombinedRequest', name: 'Combined request', oneLiner: 'Entries from one or more locks in one wallet request, with a mass estimate.', category: 'Lock' },
].map((row) => Object.freeze({ ...row, insertHint: 'Drag it onto the canvas, or press Add.' })));

// ── Root tokens ──────────────────────────────────────────────────────────────
// Fixed maps, so a saved layout can never inject CSS. Dark only: a background
// or surface that is too light falls back to the dark default.
export const TYPE_SCALE = Object.freeze({ small: 15, medium: 16, large: 18 });
export const SPACE_SCALE = Object.freeze({ tight: 8, comfortable: 16, roomy: 28 });
export const RADIUS_SCALE = Object.freeze({ none: 0, small: 6, medium: 12, large: 20 });
export const MAX_WIDTH_SCALE = Object.freeze({ narrow: 640, reading: 960, standard: 1120, wide: 1280, full: 0 });

export const STUDIO_TOKEN_DEFAULTS = Object.freeze({
  colorBackground: '#05050A',
  colorSurface: '#0D1117',
  colorText: '#F3F5F8',
  colorMuted: '#9AA4B2',
  colorAccent: '#49EACB',
  typeScale: 'medium',
  space: 'comfortable',
  radius: 'medium',
  maxWidth: 'standard',
});

const option = (label, value) => ({ label, value });

export const STUDIO_TOKEN_FIELDS = Object.freeze({
  colorBackground: colorField('Color: background (dark)'),
  colorSurface: colorField('Color: surface (dark)'),
  colorText: colorField('Color: text'),
  colorMuted: colorField('Color: quiet text'),
  colorAccent: colorField('Color: accent'),
  typeScale: { type: 'select', label: 'Type scale', options: [option('Small, 15px base', 'small'), option('Medium, 16px base', 'medium'), option('Large, 18px base', 'large')] },
  space: { type: 'select', label: 'Space', options: [option('Tight, 8px', 'tight'), option('Comfortable, 16px', 'comfortable'), option('Roomy, 28px', 'roomy')] },
  radius: { type: 'select', label: 'Radius', options: [option('None', 'none'), option('Small, 6px', 'small'), option('Medium, 12px', 'medium'), option('Large, 20px', 'large')] },
  maxWidth: { type: 'select', label: 'Max width', options: [option('Narrow, 640px', 'narrow'), option('Reading, 960px', 'reading'), option('Standard, 1120px', 'standard'), option('Wide, 1280px', 'wide'), option('Full width', 'full')] },
  headingFace: { type: 'select', label: 'Heading face', options: [option('Page default', ''), option('Grotesk', 'grotesk'), option('Serif', 'serif'), option('Mono', 'mono'), option('Technical', 'technical')] },
  bodyFace: { type: 'select', label: 'Body face', options: [option('Page default', ''), option('Grotesk', 'grotesk'), option('Serif', 'serif'), option('Mono', 'mono'), option('Technical', 'technical')] },
});

function hexLuminance(color) {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(color || '').trim());
  if (!m) return null;
  const hex = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function darkColor(value, fallback) {
  const safe = SAFE_COLOR(value, fallback);
  const lum = hexLuminance(safe);
  if (lum === null) return fallback;
  return lum <= 0.2 ? safe : fallback;
}

/** CSS custom properties for a root props object. Pure, so tests can call it. */
// A page saved before the tokens carried contentWidth, pageGutter, and blockRhythm. Those map
// onto the max width token and a zero gutter, so a full-bleed page stays full-bleed.
const LEGACY_WIDTH = { full: 'full', wide: 'wide', standard: 'standard', focused: 'reading' };
const LEGACY_GUTTER = { native: '0px', compact: '16px', comfortable: '24px', generous: '40px' };
const LEGACY_RHYTHM = { native: '0px', compact: '8px', comfortable: '16px', generous: '28px' };
const LEGACY_RADIUS = { precise: 6, refined: 16, soft: 24 };

export function studioTokenStyle(props = {}) {
  const raw = props || {};
  const p = { ...STUDIO_TOKEN_DEFAULTS, ...raw };
  if (!raw.maxWidth && LEGACY_WIDTH[raw.contentWidth]) p.maxWidth = LEGACY_WIDTH[raw.contentWidth];
  const accentRaw = p.colorAccent || p.accentColor;
  const base = TYPE_SCALE[p.typeScale] || TYPE_SCALE.medium;
  const space = SPACE_SCALE[p.space] ?? SPACE_SCALE.comfortable;
  const radius = !raw.radius && LEGACY_RADIUS[raw.cornerRadius] !== undefined ? LEGACY_RADIUS[raw.cornerRadius] : (RADIUS_SCALE[p.radius] ?? RADIUS_SCALE.medium);
  const width = MAX_WIDTH_SCALE[p.maxWidth] ?? MAX_WIDTH_SCALE.standard;
  return {
    '--tok-bg': darkColor(p.colorBackground, STUDIO_TOKEN_DEFAULTS.colorBackground),
    '--tok-surface': darkColor(p.colorSurface, STUDIO_TOKEN_DEFAULTS.colorSurface),
    '--tok-text': SAFE_COLOR(p.colorText, STUDIO_TOKEN_DEFAULTS.colorText),
    '--tok-muted': SAFE_COLOR(p.colorMuted, STUDIO_TOKEN_DEFAULTS.colorMuted),
    '--tok-accent': SAFE_COLOR(accentRaw, STUDIO_TOKEN_DEFAULTS.colorAccent),
    '--tok-type': `${base}px`,
    '--tok-space': `${space}px`,
    '--tok-radius': `${radius}px`,
    '--tok-max': width ? `${width}px` : '100%',
    '--tok-gutter': !raw.space && LEGACY_GUTTER[raw.pageGutter] ? LEGACY_GUTTER[raw.pageGutter] : `${space}px`,
    '--tok-rhythm': !raw.space && LEGACY_RHYTHM[raw.blockRhythm] ? LEGACY_RHYTHM[raw.blockRhythm] : `${space}px`,
    ...studioFaceStyle(raw),
  };
}

// ── Lock reads ───────────────────────────────────────────────────────────────
/** The locks this page knows, lock 0 first. Every one, with no cap. */
export function pageLocks(live) {
  return Array.isArray(live?.page_locks) ? live.page_locks : [];
}

// A field object whose options follow the locks on the page.
function lockField() {
  return { type: 'select', label: 'Lock', get options() { return studioLockOptions(); } };
}

export const COIN_VALUE_FIELDS = Object.freeze({
  amount: 'Amount',
  address: 'Address',
  covenant_id: 'Covenant id',
  script_hash: 'Script hash',
});

/** The value the node returned for this coin, or '' when the read was empty. */
export function coinValue(live, lockIndex, field) {
  const lock = pageLocks(live)[Number(lockIndex) || 0];
  if (!lock) return '';
  if (field === 'amount') {
    const n = lock.amount_kas;
    return typeof n === 'number' && Number.isFinite(n) ? `${n.toLocaleString('en-US', { maximumFractionDigits: 8 })} KAS` : '';
  }
  if (field === 'address') return String(lock.address || '');
  if (field === 'covenant_id') return String(lock.covenant_id || '');
  if (field === 'script_hash') return String(lock.script_hash || '');
  return '';
}

// ── Shared styles ────────────────────────────────────────────────────────────
const textStyle = (scale = 1) => ({
  color: 'var(--tok-text, #F3F5F8)',
  fontSize: `calc(var(--tok-type, 16px) * ${scale})`,
  lineHeight: scale > 1.4 ? 1.15 : 1.6,
  margin: 0,
  overflowWrap: 'anywhere',
});
const gapFor = (gap) => (gap === 'none' ? '0px' : gap === 'double' ? 'calc(var(--tok-space, 16px) * 2)' : gap === 'half' ? 'calc(var(--tok-space, 16px) / 2)' : 'var(--tok-space, 16px)');
const GAP_FIELD = { type: 'select', label: 'Gap', options: [option('None', 'none'), option('Half space', 'half'), option('Space', 'space'), option('Double space', 'double')] };
const ALIGN_FIELD = { type: 'radio', label: 'Align', options: [option('Left', 'left'), option('Center', 'center'), option('Right', 'right')] };
const control = {
  minHeight: 44,
  minWidth: 44,
  borderRadius: 'var(--tok-radius, 12px)',
  border: '1px solid color-mix(in srgb, var(--tok-text, #F3F5F8) 22%, transparent)',
  background: 'var(--tok-bg, #05050A)',
  color: 'var(--tok-text, #F3F5F8)',
  padding: '0 12px',
  fontSize: 'var(--tok-type, 16px)',
  width: '100%',
  boxSizing: 'border-box',
};
const quiet = { color: 'var(--tok-muted, #9AA4B2)', fontSize: 'calc(var(--tok-type, 16px) * 0.875)', margin: 0, overflowWrap: 'anywhere' };

function EmptyRead({ children }) {
  return <p data-tool-empty style={quiet}>{children}</p>;
}

// One typed field per argument (R1-G7). A sig is the wallet's; a list gets rows;
// the covenant State gets one row per state field.
const smallBtn = { minHeight: 44, minWidth: 44, borderRadius: 'var(--tok-radius, 12px)', border: '1px solid color-mix(in srgb, var(--tok-text, #F3F5F8) 22%, transparent)', background: 'transparent', color: 'var(--tok-text, #F3F5F8)', padding: '0 12px', fontSize: 'calc(var(--tok-type, 16px) * 0.875)', justifySelf: 'start' };

export function ArgInput({ type, value, onChange, stateFields = [], label }) {
  const t = typeof type === 'string' ? parseArgType(type) : type;
  if (t.kind === 'sig') return <p data-arg-kind="sig" style={quiet}>Your wallet fills this signature when the visitor approves.</p>;
  if (t.kind === 'bool') {
    return (
      <select data-arg-kind="bool" aria-label={label} value={value === 'true' || value === 'false' ? value : ''} onChange={(e) => onChange(e.target.value)} style={control}>
        <option value="">Pick one</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
      </select>
    );
  }
  if (t.kind === 'array') {
    const rows = Array.isArray(value) ? value : [];
    const fixed = t.len || 0;
    const shown = fixed ? Array.from({ length: fixed }, (_, i) => rows[i]) : rows;
    return (
      <div data-arg-kind="array" style={{ display: 'grid', gap: 8 }}>
        {shown.map((row, i) => (
          <div key={i} style={{ display: 'grid', gap: 6, gridTemplateColumns: fixed ? '1fr' : '1fr auto', alignItems: 'start' }}>
            <ArgInput type={t.item} value={row} stateFields={stateFields} label={`${label} item ${i + 1}`} onChange={(v) => { const next = shown.slice(); next[i] = v; onChange(next); }} />
            {fixed ? null : <button type="button" style={smallBtn} onClick={() => onChange(rows.filter((_, k) => k !== i))} aria-label={`Remove item ${i + 1}`}>Remove</button>}
          </div>
        ))}
        {fixed ? null : <button type="button" style={smallBtn} data-arg-add onClick={() => onChange([...rows, t.item?.kind === 'array' ? [] : t.item?.kind === 'state' ? {} : ''])}>Add item</button>}
      </div>
    );
  }
  if (t.kind === 'state' && stateFields.length) {
    const cur = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    return (
      <div data-arg-kind="state" style={{ display: 'grid', gap: 8, paddingLeft: 10, borderLeft: '2px solid color-mix(in srgb, var(--tok-accent, #49EACB) 40%, transparent)' }}>
        {stateFields.map((field) => (
          <label key={field.name} style={{ display: 'grid', gap: 4 }}>
            <span style={quiet}>{field.name} ({typeLabel(field.type)})</span>
            <ArgInput type={field.type} value={cur[field.name]} label={field.name} onChange={(v) => onChange({ ...cur, [field.name]: v })} />
          </label>
        ))}
      </div>
    );
  }
  const hex = ['pubkey', 'datasig', 'fixed_bytes', 'bytes', 'state'].includes(t.kind);
  const len = t.kind === 'pubkey' ? 32 : t.kind === 'datasig' ? 64 : t.kind === 'fixed_bytes' ? t.len : 0;
  return (
    <input
      type="text"
      data-arg-kind={t.kind}
      aria-label={label}
      inputMode={t.kind === 'int' ? 'numeric' : undefined}
      placeholder={t.kind === 'int' ? 'Whole number' : hex ? (len ? `${len} bytes as hex` : 'Hex bytes') : ''}
      maxLength={len ? len * 2 + 2 : undefined}
      value={typeof value === 'string' ? value : ''}
      onChange={(e) => onChange(e.target.value)}
      autoComplete="off"
      spellCheck={false}
      style={hex ? { ...control, fontFamily: 'ui-monospace, monospace' } : control}
    />
  );
}

/** Checked values for every argument, or the first reason one is refused. */
export function checkEntryArgs(params, values, stateFields = []) {
  const out = {};
  for (const param of params) {
    const one = checkArgValue(param.type, values[param.name], stateFields);
    if (!one.ok) return { ok: false, reason: `${param.name}: ${one.reason}` };
    if (one.wallet) continue;
    out[param.name] = typeof one.value === 'string' ? one.value : JSON.stringify(one.value);
  }
  return { ok: true, args: out };
}

function EntryFormBody({ lockIndex, live }) {
  const lock = pageLocks(live)[Number(lockIndex) || 0];
  const entries = Array.isArray(lock?.entries) ? lock.entries : [];
  const [picked, setPicked] = useState(0);
  const [args, setArgs] = useState({});
  if (!lock) return <EmptyRead>No lock is on this page yet.</EmptyRead>;
  if (!entries.length) return <EmptyRead>This lock has no source on this device, so there are no entry names to list.</EmptyRead>;
  const entry = entries[Math.min(picked, entries.length - 1)];
  const params = Array.isArray(entry?.args) ? entry.args : [];
  return (
    <form data-tool="entry-form" onSubmit={(e) => e.preventDefault()} style={{ display: 'grid', gap: 'var(--tok-space, 16px)' }}>
      <label style={{ display: 'grid', gap: 6 }}>
        <span style={quiet}>Entry</span>
        <select
          value={picked}
          onChange={(e) => { setPicked(Number(e.target.value) || 0); setArgs({}); }}
          style={control}
        >
          {entries.map((row, i) => <option key={row.name} value={i}>{humanEntryLabel(row.name).label}</option>)}
        </select>
      </label>
      {params.map((param) => (
        <div key={param.name} style={{ display: 'grid', gap: 6 }}>
          <span style={quiet}>{param.name}{param.type ? ` (${typeLabel(param.type)})` : ''}</span>
          <ArgInput
            type={param.type}
            label={param.name}
            stateFields={Array.isArray(lock.state_fields) ? lock.state_fields : []}
            value={args[`${entry.name}.${param.name}`]}
            onChange={(v) => setArgs((cur) => ({ ...cur, [`${entry.name}.${param.name}`]: v }))}
          />
        </div>
      ))}
      {!params.length && <p style={quiet}>This entry takes no arguments.</p>}
      <p style={quiet}>The script checks these arguments when the coin is spent. This page does not fill them in.</p>
    </form>
  );
}

function WalletRequestBody({ lockIndex, label, live }) {
  const lock = pageLocks(live)[Number(lockIndex) || 0];
  const [shown, setShown] = useState(null);
  return (
    <div data-tool="wallet-request" style={{ display: 'grid', gap: 'var(--tok-space, 16px)' }}>
      <button
        type="button"
        onClick={() => setShown(handNextOutput(lock?.next_output_plan || null))}
        style={{ ...control, width: 'auto', justifySelf: 'start', background: 'var(--tok-accent, #49EACB)', color: '#05050A', fontWeight: 700, border: 0, padding: '0 18px' }}
      >
        {String(label || '').trim() || 'Show wallet request'}
      </button>
      {shown && (shown.handed ? (
        <pre style={{ ...quiet, whiteSpace: 'pre-wrap', fontFamily: 'ui-monospace, monospace', background: 'var(--tok-surface, #0D1117)', borderRadius: 'var(--tok-radius, 12px)', padding: 12 }}>
          {JSON.stringify(shown.request, null, 2)}
        </pre>
      ) : (
        <p role="status" style={quiet}>{shown.reason}</p>
      ))}
      <p style={quiet}>The visitor&apos;s wallet signs. This page does not sign, does not fetch, and does not send KAS.</p>
    </div>
  );
}

function EntryButtonBody({ lockIndex, entryName, label, live }) {
  const lock = pageLocks(live)[Number(lockIndex) || 0];
  const [args, setArgs] = useState({});
  const [shown, setShown] = useState(null);
  if (!lock) return <EmptyRead>No lock is on this page yet.</EmptyRead>;
  const entries = Array.isArray(lock.entries) ? lock.entries : [];
  const entry = entries.find((row) => row.name === String(entryName || '').trim());
  if (!entry) return <EmptyRead>{entries.length ? 'Pick an entry this lock declares.' : 'This lock has no source on this device, so there are no entries to list.'}</EmptyRead>;
  const checked = validateButtonLabel(label);
  // R2-G1: an empty or refused label falls back to a checked neutral text, never the raw name.
  const text = checked.ok ? checked.label : defaultEntryButtonText(entry.name);
  const params = Array.isArray(entry.args) ? entry.args : [];
  const stateFields = Array.isArray(lock.state_fields) ? lock.state_fields : [];
  const prepare = () => {
    const typed = checkEntryArgs(params, args, stateFields);
    if (!typed.ok) { setShown({ error: typed.reason }); return; }
    const handed = handNextOutput(lock.next_output_plan || null);
    setShown({
      lock: (Number(lockIndex) || 0) + 1,
      entry: entry.name,
      args: typed.args,
      next_output: handed.handed ? handed.request : null,
      note: handed.handed ? 'Approve this request in your wallet.' : handed.reason,
    });
  };
  return (
    <form data-tool="entry-button" data-entry={entry.name} onSubmit={(e) => { e.preventDefault(); prepare(); }} style={{ display: 'grid', gap: 'var(--tok-space, 16px)' }}>
      {/* A signature is the wallet's to add, so the visitor sees no field for it. */}
      {params.filter((param) => (typeof param.type === 'string' ? parseArgType(param.type) : param.type || {}).kind !== 'sig').map((param) => (
        <div key={param.name} style={{ display: 'grid', gap: 6 }} data-arg={param.name}>
          <span style={quiet}>{param.name}{param.type ? ` (${typeLabel(param.type)})` : ''}</span>
          <ArgInput type={param.type} label={param.name} stateFields={stateFields} value={args[param.name]} onChange={(v) => setArgs((cur) => ({ ...cur, [param.name]: v }))} />
        </div>
      ))}
      <button
        type="submit"
        style={{ ...control, width: 'auto', justifySelf: 'start', background: 'var(--tok-accent, #49EACB)', color: '#05050A', fontWeight: 700, border: 0, padding: '0 18px' }}
      >
        {text}
      </button>
      {!checked.ok && String(label || '').trim() ? <p role="status" style={quiet}>{checked.reason}</p> : null}
      {shown?.error ? <p role="alert" data-arg-error style={quiet}>{shown.error}</p> : null}
      {shown && !shown.error ? (
        <div data-entry-request style={{ display: 'grid', gap: 8 }}>
          <pre style={{ ...quiet, whiteSpace: 'pre-wrap', fontFamily: 'ui-monospace, monospace', background: 'var(--tok-surface, #0D1117)', borderRadius: 'var(--tok-radius, 12px)', padding: 12, margin: 0 }}>
            {JSON.stringify({ lock: shown.lock, entry: shown.entry, args: shown.args, next_output: shown.next_output }, null, 2)}
          </pre>
          <p role="status" style={quiet}>{shown.note}</p>
        </div>
      ) : null}
      <p style={quiet}>The visitor approves in your wallet. This page does not sign and does not send KAS.</p>
    </form>
  );
}

/** "1:release, 2:reclaim" -> [{ lock: 0, entry: 'release' }, ...]. Lock numbers start at 1. */
export function parseCombinedItems(text) {
  return String(text || '')
    .split(/[\n,]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const m = /^(\d+)\s*:\s*([A-Za-z_][A-Za-z0-9_]*)$/.exec(part);
      return m ? { lock: Number(m[1]) - 1, entry: m[2] } : null;
    })
    .filter(Boolean);
}

function CombinedRequestBody({ items, label, live }) {
  const rows = pageLocks(live);
  const model = lockEntryModel(rows, []);
  const wanted = parseCombinedItems(items);
  const [args, setArgs] = useState({});
  const [shown, setShown] = useState(null);
  if (!rows.length) return <EmptyRead>No lock is on this page yet.</EmptyRead>;
  if (!wanted.length) return <EmptyRead>List the entries to combine, such as 1:entryName, 2:otherEntry.</EmptyRead>;
  const checkedLabel = validateButtonLabel(label);
  const text = checkedLabel.ok ? checkedLabel.label : 'Prepare the request';
  const prepare = () => {
    const request = {
      items: wanted.map((item, i) => ({
        lock: item.lock,
        entry: item.entry,
        args: Object.fromEntries(Object.entries(args).filter(([k]) => k.startsWith(`${i}:`)).map(([k, v]) => [k.slice(String(i).length + 1), v])),
      })),
    };
    const checked = validateWalletRequest(request, model);
    setShown(checked.ok ? prepareWalletRequest(checked.items, model, rows) : { error: checked.reason });
  };
  return (
    <form data-tool="combined-request" onSubmit={(e) => { e.preventDefault(); prepare(); }} style={{ display: 'grid', gap: 'var(--tok-space, 16px)' }}>
      {wanted.map((item, i) => {
        const lock = model[item.lock];
        const entry = lock?.entries.find((row) => row.name === item.entry);
        return (
          <fieldset key={`${i}:${item.lock}:${item.entry}`} style={{ display: 'grid', gap: 8, border: '1px solid rgba(255,255,255,0.12)', borderRadius: 'var(--tok-radius, 12px)', padding: 12, margin: 0, minWidth: 0 }}>
            <legend style={{ ...quiet, padding: '0 4px', overflowWrap: 'anywhere' }}>Script {item.lock + 1}{lock?.name ? `: ${lock.name}` : ''}, {item.entry}</legend>
            {!entry ? <p style={quiet}>This page has no such lock or entry.</p> : null}
            {(entry?.args || []).map((param) => (
              <label key={param.name} style={{ display: 'grid', gap: 6, minWidth: 0 }}>
                <span style={{ ...quiet, overflowWrap: 'anywhere' }}>{param.name}{param.type ? ` (${param.type})` : ''}</span>
                <input
                  type="text"
                  value={args[`${i}:${param.name}`] || ''}
                  onChange={(e) => setArgs((cur) => ({ ...cur, [`${i}:${param.name}`]: e.target.value }))}
                  autoComplete="off"
                  spellCheck={false}
                  style={control}
                />
              </label>
            ))}
          </fieldset>
        );
      })}
      <button type="submit" style={{ ...control, width: 'auto', justifySelf: 'start', background: 'var(--tok-accent, #49EACB)', color: '#05050A', fontWeight: 700, border: 0, padding: '0 18px' }}>{text}</button>
      {!checkedLabel.ok && String(label || '').trim() ? <p role="status" style={quiet}>{checkedLabel.reason}</p> : null}
      {shown?.error ? <p role="status" style={quiet}>{shown.error}</p> : null}
      {shown && !shown.error ? (
        <div data-combined-request style={{ display: 'grid', gap: 8 }}>
          <pre style={{ ...quiet, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'ui-monospace, monospace', background: 'var(--tok-surface, #0D1117)', borderRadius: 'var(--tok-radius, 12px)', padding: 12, margin: 0 }}>
            {JSON.stringify(shown.items, null, 2)}
          </pre>
          <p role="status" style={quiet} data-mass-warning={shown.mass.over ? '1' : '0'}>
            {shown.mass.over
              ? `Estimated mass ${shown.mass.mass} is over the Kaspa standard limit of ${shown.mass.limit}. Split these entries into more than one request.`
              : `Estimated mass ${shown.mass.mass} of ${shown.mass.limit}. Your wallet computes the real mass before approval.`}
          </p>
        </div>
      ) : null}
      <p style={quiet}>One request, approved once in your wallet. Each lock keeps its own coin. This page does not sign and does not send KAS.</p>
    </form>
  );
}

// Stack, Row, and Grid hold other tools in one drop zone named "items". The phone
// editor reads the same zone, so a block placed on a phone lands in the same place.
export const TOOL_ZONE = 'items';

function ToolZone({ puck, className, style, minEmptyHeight }) {
  const Zone = puck?.renderDropZone;
  if (!Zone) return <div className={className} style={style} />;
  return <Zone zone={TOOL_ZONE} className={className} style={style} minEmptyHeight={minEmptyHeight} />;
}

/** Puck components for the tool set. Spread into the catalog after the older blocks. */
export function studioToolComponents() {
  return {
    Stack: {
      label: 'Stack',
      fields: { gap: GAP_FIELD, align: ALIGN_FIELD, surface: { type: 'radio', label: 'Surface', options: [option('None', 'none'), option('Panel', 'panel')] } },
      defaultProps: { gap: 'space', align: 'left', surface: 'none' },
      render: ({ gap, align, surface, puck }) => (
        <ToolZone
          puck={puck}
          className={`cvx-tool cvx-tool-stack${surface === 'panel' ? ' cvx-tool-panel' : ''}`}
          style={{ display: 'flex', flexDirection: 'column', gap: gapFor(gap), alignItems: align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'stretch', minWidth: 0, ...(surface === 'panel' ? { background: 'var(--tok-surface, #0D1117)', border: '1px solid color-mix(in srgb, var(--tok-text, #F3F5F8) 12%, transparent)', borderRadius: 'var(--tok-radius, 12px)', padding: 'calc(var(--tok-space, 16px) * 1.25)' } : {}) }}
          minEmptyHeight={64}
        />
      ),
    },
    Row: {
      label: 'Row',
      fields: { gap: GAP_FIELD, align: { type: 'radio', label: 'Vertical align', options: [option('Top', 'start'), option('Middle', 'center'), option('Bottom', 'end')] } },
      defaultProps: { gap: 'space', align: 'start' },
      render: ({ gap, align, puck }) => (
        <ToolZone
          puck={puck}
          className="cvx-tool cvx-tool-row"
          style={{ display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: gapFor(gap), alignItems: align === 'center' ? 'center' : align === 'end' ? 'flex-end' : 'flex-start', minWidth: 0 }}
          minEmptyHeight={64}
        />
      ),
    },
    Grid: {
      label: 'Grid',
      fields: { columns: { type: 'select', label: 'Columns', options: [option('2', '2'), option('3', '3'), option('4', '4')] }, gap: GAP_FIELD },
      defaultProps: { columns: '2', gap: 'space' },
      render: ({ columns, gap, puck }) => {
        const n = ['2', '3', '4'].includes(String(columns)) ? Number(columns) : 2;
        return (
          <ToolZone
            puck={puck}
            className="cvx-tool cvx-tool-grid"
            style={{ display: 'grid', '--cols': n, gap: gapFor(gap), minWidth: 0 }}
            minEmptyHeight={64}
          />
        );
      },
    },
    Spacer: {
      label: 'Spacer',
      fields: { size: { type: 'select', label: 'Height', options: [option('One space', 'sm'), option('Two spaces', 'md'), option('Four spaces', 'lg')] } },
      defaultProps: { size: 'md' },
      render: ({ size }) => {
        const mult = size === 'lg' ? 4 : size === 'sm' ? 1 : 2;
        return <div aria-hidden="true" className="cvx-tool cvx-tool-spacer" style={{ height: `calc(var(--tok-space, 16px) * ${mult})` }} />;
      },
    },
    Heading: {
      label: 'Heading',
      fields: {
        text: { type: 'text', label: 'Text' },
        size: { type: 'select', label: 'Size', options: [option('Display', 'xl'), option('Large', 'lg'), option('Medium', 'md'), option('Small', 'sm')] },
        align: ALIGN_FIELD,
      },
      defaultProps: { text: 'Heading', size: 'lg', align: 'left' },
      render: ({ text, size, align, puck }) => {
        const scale = size === 'xl' ? 2.75 : size === 'lg' ? 2 : size === 'sm' ? 1.125 : 1.5;
        const Tag = size === 'xl' ? 'h1' : size === 'sm' ? 'h3' : 'h2';
        return (
          <Tag className="cvx-tool cvx-tool-heading" style={{ ...textStyle(scale), fontFamily: 'var(--tok-head-font, inherit)', fontWeight: 'var(--tok-head-weight, 800)', letterSpacing: 'var(--tok-head-track, -0.01em)', textAlign: align === 'center' ? 'center' : align === 'right' ? 'right' : 'left' }}>
            {liveText(text, puck?.metadata?.live)}
          </Tag>
        );
      },
    },
    Text: {
      label: 'Text',
      fields: {
        text: { type: 'textarea', label: 'Text' },
        tone: { type: 'radio', label: 'Tone', options: [option('Body', 'body'), option('Quiet', 'quiet')] },
        align: ALIGN_FIELD,
      },
      defaultProps: { text: 'Text', tone: 'body', align: 'left' },
      render: ({ text, tone, align, puck }) => (
        <p className="cvx-tool cvx-tool-text" style={{ ...(tone === 'quiet' ? quiet : textStyle(1)), whiteSpace: 'pre-wrap', maxWidth: '72ch', textAlign: align === 'center' ? 'center' : align === 'right' ? 'right' : 'left', marginInline: align === 'center' ? 'auto' : align === 'right' ? '0 0 0 auto' : undefined }}>
          {liveText(text, puck?.metadata?.live)}
        </p>
      ),
    },
    Divider: {
      label: 'Divider',
      fields: {},
      defaultProps: {},
      render: () => <hr className="cvx-tool cvx-tool-divider" style={{ border: 0, borderTop: '1px solid color-mix(in srgb, var(--tok-text, #F3F5F8) 16%, transparent)', margin: 0, width: '100%' }} />,
    },
    Image: {
      label: 'Image',
      fields: { src: imageField('Image (upload from this device)'), alt: { type: 'text', label: 'Describe the image' } },
      defaultProps: { src: '', alt: '' },
      render: ({ src, alt }) => {
        if (!isUploadedImg(src)) {
          return (
            <div className="cvx-tool cvx-tool-image-empty" style={{ ...quiet, border: '1px solid color-mix(in srgb, var(--tok-text, #F3F5F8) 22%, transparent)', borderRadius: 'var(--tok-radius, 12px)', padding: 'var(--tok-space, 16px)', textAlign: 'center' }}>
              Upload an image. Outside links are not shown.
            </div>
          );
        }
        return <img className="cvx-tool cvx-tool-image" src={src} alt={String(alt || '')} style={{ display: 'block', width: '100%', height: 'auto', borderRadius: 'var(--tok-radius, 12px)' }} />;
      },
    },
    CoinValue: {
      label: 'Coin value',
      fields: {
        lock: lockField(),
        field: { type: 'select', label: 'Value', options: Object.entries(COIN_VALUE_FIELDS).map(([value, label]) => option(label, value)) },
        label: { type: 'text', label: 'Label' },
      },
      defaultProps: { lock: 0, field: 'amount', label: '' },
      render: ({ lock, field, label, puck }) => {
        const value = coinValue(puck?.metadata?.live, lock, field);
        const name = String(label || '').trim() || COIN_VALUE_FIELDS[field] || 'Value';
        return (
          <div className="cvx-tool cvx-tool-value" data-coin-field={field} style={{ display: 'grid', gap: 4, minWidth: 0 }}>
            <span style={quiet}>{name}</span>
            <span data-coin-value style={{ ...textStyle(field === 'amount' ? 1.5 : 1), fontFamily: field === 'amount' ? 'inherit' : 'ui-monospace, monospace', fontWeight: field === 'amount' ? 800 : 500, color: 'var(--tok-accent, #49EACB)' }}>
              {value}
            </span>
          </div>
        );
      },
    },
    // Coin cover: an opening section whose art is drawn from this coin's own bytes and live
    // read (studioCover.jsx). The creator picks the art, the layout, and the words.
    CoinCover: {
      label: 'Coin cover',
      fields: {
        art: { type: 'select', label: 'Art', options: COVER_ARTS.map((v) => option({ seal: 'Seal, from the named key', ledger: 'Block score ledger', rings: 'Growth rings, from the age', cipher: 'Cipher grid, from the secret hash', needle: 'Price needle, higher and lower', digits: 'Cent digits, nearest cent', board: 'Chess board', marks: 'Tic tac toe grid', pair: 'Two coins, matching amounts' }[v], v)) },
        layout: { type: 'select', label: 'Layout', options: COVER_LAYOUTS.map((v) => option({ split: 'Split, words and art side by side', band: 'Band, art full width under the words', column: 'Column, art first on a wide screen', overlay: 'Overlay, art behind the words' }[v], v)) },
        kicker: { type: 'text', label: 'Small line above the title' },
        title: { type: 'text', label: 'Title' },
        lede: { type: 'textarea', label: 'Opening line' },
      },
      defaultProps: { art: 'seal', layout: 'split', kicker: '', title: '', lede: '' },
      render: ({ art, layout, kicker, title, lede, puck }) => <CoinCoverBody art={art} layout={layout} kicker={liveText(kicker, puck?.metadata?.live)} title={liveText(title, puck?.metadata?.live)} lede={liveText(lede, puck?.metadata?.live)} live={puck?.metadata?.live} />,
    },
    MatchList: {
      label: 'Match list',
      fields: {
        shape: { type: 'select', label: 'Event', options: [option('Higher or lower', 'price_line'), option('Nearest cent', 'price_guess'), option('Chess', 'chess'), option('Tic tac toe', 'tictactoe'), option('Matched game', 'matched')] },
        templateHash: { type: 'text', label: 'Chess table hash. When this is 64 hex and no rows were passed, the page reads that table game index.' },
        feeBps: { type: 'text', label: 'Creator fee, basis points (0 to 5000, 200 is 2%)' },
        keepBps: { type: 'text', label: 'Safety net, basis points kept by the side that is wrong (2500 is 25%)' },
        thresholdE8: { type: 'text', label: 'Price line, USD times 1e8 (3000000 is $0.03)' },
        attestDaa: { type: 'text', label: 'Attestation block score. Guesses stop 864000 blocks earlier.' },
      },
      defaultProps: { shape: 'price_line', feeBps: '200', keepBps: '2500', thresholdE8: '3000000', attestDaa: '', templateHash: '' },
      render: ({ shape, feeBps, keepBps, thresholdE8, attestDaa, templateHash, fee_percent, feePercent, puck }) => (
        <MatchList shape={shape} feeBps={feeBps} fee_percent={fee_percent} feePercent={feePercent} keepBps={keepBps} thresholdE8={thresholdE8} attestDaa={attestDaa} templateHash={templateHash} live={puck?.metadata?.live} />
      ),
    },
    // Coin rule: a plain coin (key, key after a score, key after an age, key plus a secret)
    // read from the bytes the page holds. Move and Add hand an action to the page, which
    // runs its reviewed wallet flow. Add shows only to the key named in the rule (owner t14u).
    CoinRule: {
      label: 'Coin rule',
      fields: {
        moveLabel: { type: 'text', label: 'Move button text' },
        addLabel: { type: 'text', label: 'Add button text (shown only to the named key)' },
        ownerNote: { type: 'textarea', label: 'Note visitors see instead of Add' },
      },
      defaultProps: { moveLabel: 'Move to my wallet', addLabel: 'Add KAS', ownerNote: '' },
      render: ({ moveLabel, addLabel, ownerNote, puck }) => <CoinRuleBody live={puck?.metadata?.live} moveLabel={moveLabel} addLabel={addLabel} ownerNote={ownerNote} />,
    },
    EntryForm: {
      label: 'Entry form',
      fields: { lock: lockField() },
      defaultProps: { lock: 0 },
      render: ({ lock, puck }) => <EntryFormBody lockIndex={lock} live={puck?.metadata?.live} />,
    },
    WalletRequest: {
      label: 'Wallet request',
      fields: { lock: lockField(), label: { type: 'text', label: 'Button text' } },
      defaultProps: { lock: 0, label: 'Show wallet request' },
      render: ({ lock, label, puck }) => <WalletRequestBody lockIndex={lock} label={label} live={puck?.metadata?.live} />,
    },
    EntryButton: {
      label: 'Entry button',
      fields: { lock: lockField(), entry: { type: 'text', label: 'Entry name' }, label: { type: 'text', label: 'Button text' } },
      defaultProps: { lock: 0, entry: '', label: '' },
      render: ({ lock, entry, label, puck }) => <EntryButtonBody lockIndex={lock} entryName={entry} label={label} live={puck?.metadata?.live} />,
    },
    CombinedRequest: {
      label: 'Combined request',
      fields: { items: { type: 'textarea', label: 'Entries, as lock number:entry name' }, label: { type: 'text', label: 'Button text' } },
      defaultProps: { items: '', label: '' },
      render: ({ items, label, puck }) => <CombinedRequestBody items={items} label={label} live={puck?.metadata?.live} />,
    },
  };
}
