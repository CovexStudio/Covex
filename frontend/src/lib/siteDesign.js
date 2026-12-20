// siteDesign.js ( UI Studio). The site spec a covenant's public page is drawn
// from: content, style, per action copy and modular sections. Pure and strict: every value is
// picked from a fixed list, capped, or dropped, so a pasted spec can never carry HTML, script or
// raw CSS. The same normalize runs in Build (UI Studio) and on /studio/s/<id>.

import { bytesToHex } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';

export const SPEC_VERSION = 1;
export const styleRanges = Object.freeze({ titleSize:[22,96], phoneSize:[20,56], gap:[8,64], corners:[0,32], inset:[8,48], measure:[480,1440], bodySize:[14,21], phoneInset:[8,28] });

// Token packs for stored specs and older published pages. The authoring UI does not
// offer these as named looks. A new page starts on the first pack's tokens, which the
// creator then changes one field at a time.
export const PRESETS = [
  { id: 'obsidian', label: '', accent: '#49EACB', theme: 'obsidian', bg: '#07090d', text: '#e8edf2', muted: '#9aa6b2', light: false },
  { id: 'mint', label: '', accent: '#5EE0B0', theme: 'mint', bg: '#06110e', text: '#e6f5ef', muted: '#93b3a7', light: false },
  { id: 'paper', label: '', accent: '#B4532A', theme: 'amber', bg: '#f4efe6', text: '#1d1a16', muted: '#5f574c', light: true },
  { id: 'gold', label: '', accent: '#F2B84B', theme: 'midnight', bg: '#0a0f1f', text: '#eef1f8', muted: '#a3abc2', light: false },
  { id: 'slate', label: '', accent: '#C8D3E0', theme: 'obsidian', bg: '#0e1116', text: '#e5e9ef', muted: '#97a1ae', light: false },
  { id: 'emerald', label: '', accent: '#5EE07A', theme: 'emerald', bg: '#061009', text: '#e7f4ea', muted: '#98b29e', light: false },
];
export const CLAIM_THEMES = [
  { id: '', label: 'Default', accent: '#49EACB' },
  { id: 'obsidian', label: '#49EACB', accent: '#49EACB' },
  { id: 'mint', label: '#5EE0B0', accent: '#5EE0B0' },
  { id: 'midnight', label: '#7AA2FF', accent: '#7AA2FF' },
  { id: 'amber', label: '#F2B84B', accent: '#F2B84B' },
  { id: 'emerald', label: '#5EE07A', accent: '#5EE07A' },
];
export const SURFACES = [['glass', 'Glass'], ['solid', 'Solid'], ['bordered', 'Bordered']];
export const LAYOUTS = [['centered', 'Centered'], ['split', 'Split'], ['showcase', 'Wide']];
export const FONTS = [['sans', 'Sans'], ['mono', 'Mono'], ['serif', 'Serif']];
export const BACKDROPS = [['subtle', 'Subtle'], ['standard', 'Standard'], ['deep', 'Deep veil']];
export const BUTTONS = [['rounded', 'Rounded'], ['pill', 'Pill'], ['square', 'Square']];
export const SECTION_TYPES = [
  ['notice', 'Notice'],
  ['stats', 'Balance'],
  ['actions', 'Actions'],
  ['steps', 'Steps'],
  ['faq', 'Questions'],
  ['info', 'Info'],
  ['source', 'Source'],
  ['columns', 'Columns'],
  ['tabs', 'Tabs'],
  ['schedule', 'Countdown'],
  ['outputs', 'Unspent outputs'],
  ['script', 'Script identity'],
  ['record', 'Claim record'],
];
const SECTION_IDS = SECTION_TYPES.map(([id]) => id);
const pick = (v, list, d) => (list.some(([id]) => id === v) ? v : d);
const HEX = /^#[0-9a-fA-F]{6}$/;

/** Plain text only: no dashes the site copy rule forbids, no control characters, capped. */
export function cleanText(v, max = 200) {
  return String(v ?? '')
    .replace(/[\u2013\u2014]/g, ',')
    .replace(/[\p{Cc}]/gu, c => c === '\t' || c === '\n' || c === '\r' ? c : '')
    .slice(0, max);
}
const tidy = (v, max) => cleanText(v, max).trim();
const key = (k) => String(k || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 64);

/** Only https links (or a plain kaspa explorer path) survive. */
export function cleanUrl(v) {
  const s = String(v || '').trim().slice(0, 300);
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && !u.username && !u.password && !/[<>"'\s]/.test(s) ? u.toString() : '';
  } catch { return ''; }
}

export const presetOf = (id) => PRESETS.find((p) => p.id === id) || PRESETS[0];

export function defaultSections() {
  return [
    { type: 'notice', on: false, title: '', body: '' },
    { type: 'stats', on: false, title: '' },
    { type: 'actions', on: true, title: '' },
    { type: 'steps', on: false, title: '', items: [] },
    { type: 'faq', on: false, title: '', items: [] },
    { type: 'info', on: false, title: '', body: '' },
    { type: 'source', on: false, title: '' },
  ];
}

export function defaultDesign() {
  return {
    eyebrow: '',
    footer: '',
    links: [],
    style: { preset: 'obsidian', accent: '', surface: 'glass', layout: 'centered', font: 'sans', backdrop: 'standard', buttons: 'rounded' },
    actions: {},
    sections: defaultSections(),
  };
}

function cleanItems(arr) {
  return (Array.isArray(arr) ? arr : []).slice(0, 10).map((it) => ({ title: tidy(it?.title, 120), body: tidy(it?.body, 600) })).filter((it) => it.title || it.body);
}

// Calendar times here are creator-supplied UTC display data. They never
// select a spending path, satisfy a timelock or attest an event outcome.
export function calendarMinute(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}Z$/.test(value)) return '';
  const t = Date.parse(value);
  return Number.isFinite(t) && new Date(t).toISOString() === value.slice(0, -1) + ':00.000Z' ? value : '';
}

export function remainingTime(deadline, now) {
  if (!calendarMinute(deadline) || !Number.isFinite(now)) return '';
  const ms = Date.parse(deadline) - now;
  if (ms <= 0) return 'Scheduled time reached';
  if (ms < 60000) return 'Under a minute';
  const minutes = Math.floor(ms / 60000);
  const parts = [[Math.floor(minutes / 1440), 'day'], [Math.floor(minutes / 60) % 24, 'hour'], [minutes % 60, 'minute']];
  return parts.filter(([n]) => n).map(([n, word]) => n + ' ' + word + (n === 1 ? '' : 's')).join(' ');
}

/** The strict design object. Anything unknown is dropped. */
export function normalizeDesign(raw) {
  const d = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const s = d.style && typeof d.style === 'object' ? d.style : {};
  const style = {
    preset: PRESETS.some((p) => p.id === s.preset) ? s.preset : 'obsidian',
    accent: HEX.test(String(s.accent || '')) ? String(s.accent).toUpperCase() : '',
    surface: pick(s.surface, SURFACES, 'glass'),
    layout: pick(s.layout, LAYOUTS, 'centered'),
    font: pick(s.font, FONTS, 'sans'),
    backdrop: pick(s.backdrop, BACKDROPS, 'standard'),
    buttons: pick(s.buttons, BUTTONS, 'rounded'),
  };
  // Optional overrides keep older bundles byte-stable. Only typed values
  // cross the preview / public renderer boundary.
  const ranges = styleRanges;
  for (const [k,[min,max]] of Object.entries(ranges)) {
    if (Number.isInteger(s[k]) && s[k]>=min && s[k]<=max) style[k]=s[k];
  }
  if ([400,500,600,700,800].includes(s.weight)) style.weight=s.weight;
  if (['start','center','end'].includes(s.textAlign)) style.textAlign=s.textAlign;
  if (typeof s.background==='string' && HEX.test(s.background)) style.background=s.background.toUpperCase();
  if (['start','center','end'].includes(s.align)) style.align=s.align;
  if (['fade','rise'].includes(s.motion)) style.motion=s.motion;
  const actions = {};
  const rawActs = d.actions && typeof d.actions === 'object' ? d.actions : {};
  for (const [k0, a] of Object.entries(rawActs).slice(0, 48)) {
    const k = key(k0);
    if (!k || !a || typeof a !== 'object') continue;
    const fields = {};
    for (const [f0, f] of Object.entries(a.fields && typeof a.fields === 'object' ? a.fields : {}).slice(0, 24)) {
      const fk = key(f0);
      if (!fk || !f || typeof f !== 'object') continue;
      const row = { label: tidy(f.label, 60), placeholder: tidy(f.placeholder, 120), help: tidy(f.help, 200) };
      if (row.label || row.placeholder || row.help) fields[fk] = row;
    }
    const out = { label: tidy(a.label, 80), description: tidy(a.description, 400), button: tidy(a.button, 40), primary: a.primary === true, hidden: a.hidden === true, order: Number.isFinite(Number(a.order)) ? Math.max(0, Math.min(99, Math.round(Number(a.order)))) : 0, fields };
    actions[k] = out;
  }
  const srcSections = Array.isArray(d.sections) && d.sections.length ? d.sections : defaultSections();
  let sections = srcSections.slice(0, 12).map((x) => {
    if (!x || !SECTION_IDS.includes(x.type)) return null;
    const out = { type: x.type, on: x.on !== false, title: tidy(x.title, 80) };
    if (x.type === 'schedule') out.deadline = calendarMinute(x.deadline);
    if (x.type === 'columns' || x.type === 'tabs') {
      out.items = cleanItems(x.items).slice(0,6);
      if (x.type === 'columns') {
        out.count = [2,3,4].includes(x.count) ? x.count : 2;
        if ([1,2].includes(x.compact)) out.compact=x.compact;
        if (['start','center','end'].includes(x.align)) out.align=x.align;
      }
    }
    if (x.type === 'steps' || x.type === 'faq') out.items = cleanItems(x.items);
    if (x.type === 'info' || x.type === 'notice') out.body = tidy(x.body, 600);
    if (x.type === 'notice') out.tone = ['info', 'warn'].includes(x.tone) ? x.tone : 'info';
    return out;
  }).filter(Boolean);
  if (!sections.length) sections = normalizeDesign({ sections: defaultSections() }).sections;
  // Actions always have a place on the page, even if a pasted spec forgot them.
  if (!sections.some((x) => x.type === 'actions')) sections.splice(Math.min(2, sections.length), 0, { type: 'actions', on: true, title: '' });
  const links = (Array.isArray(d.links) ? d.links : []).slice(0, 6).map((l) => ({ label: tidy(l?.label, 40), url: cleanUrl(l?.url) })).filter((l) => l.label && l.url);
  return { eyebrow: tidy(d.eyebrow, 60), footer: tidy(d.footer, 240), links, style, actions, sections };
}

/** True when a stored site carries a design from UI Studio. Old sites never do. */
export const hasDesign = (site) => !!(site && site.design && typeof site.design === 'object' && Object.keys(site.design).length);

function luminance(hex) {
  const [r,g,b] = hex.slice(1).match(/../g).map(value=>{
    const v=parseInt(value,16)/255;
    return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4;
  });
  return 0.2126*r+0.7152*g+0.0722*b;
}

// Keep unmodified designs byte-compatible. A custom surface can make a
// previously legible accent disappear, so resolve its ink before rendering.
export function pagePalette(st) {
  const base=presetOf(st.preset);
  if (!st.background || !HEX.test(st.background)) return base;
  const bg=luminance(st.background);
  const light=bg>0.179;
  const text=light?'#000000':'#ffffff';
  const requested=HEX.test(st.accent)?st.accent:base.accent;
  const target=luminance(requested);
  const ratio=(Math.max(target,bg)+0.05)/(Math.min(target,bg)+0.05);
  return {...base,bg:st.background,light,text,muted:text,accent:ratio>=4.5?requested:text};
}

/** CSS custom properties for a design. Every value is from a fixed list or a checked hex colour. */
export function designVars(design) {
  const st = (design || defaultDesign()).style;
  const p = pagePalette(st);
  const accent = st.background ? p.accent : st.accent || p.accent;
  const veil = { subtle: 0.38, standard: 0.58, deep: 0.8 }[st.backdrop] ?? 0.58;
  const radius = { rounded: '14px', pill: '999px', square: '6px' }[st.buttons] || '14px';
  const font = {
    sans: 'Inter, ui-sans-serif, system-ui, sans-serif',
    mono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
    serif: '"Iowan Old Style", "Palatino Linotype", Georgia, serif',
  }[st.font];
  return {
    '--ds-accent': accent,
    '--cs-accent': accent,
    '--ds-bg': p.bg,
    '--ds-text': p.text,
    '--ds-muted': p.muted,
    '--cs-text': p.text,
    '--cs-muted': p.muted,
    '--cx-ink': p.text,
    '--ds-veil': String(veil),
    '--ds-btn-radius': radius,
    '--ds-font': font,
  };
}

/** Ordered, visible actions with their design copy merged in. */
export function arrangeActions(actions, design) {
  const ov = design?.actions || {};
  return (actions || [])
    .map((a, i) => ({ a, d: ov[a.name] || null, i }))
    .filter(({ a, d }) => !a.hidden && !(d && d.hidden))
    .sort((x, y) => (Number(!!y.d?.primary) - Number(!!x.d?.primary)) || ((x.d?.order || 0) - (y.d?.order || 0)) || (x.i - y.i));
}

/** The full spec an agent or the JSON tab exchanges. Same keys the claim API stores. */
export function cleanLabels(m) {
  const out = {};
  for (const [k0, v] of Object.entries(m && typeof m === 'object' ? m : {}).slice(0, 64)) {
    const k = key(k0); const t = tidy(v, 120);
    if (k && t) out[k] = t;
  }
  return out;
}

export function siteConfigOf({ name = '', subtitle = '', description = '', listed = false, readout_labels = {}, design }) {
  return { version: SPEC_VERSION, name: tidy(name, 80), subtitle: tidy(subtitle, 180), description: tidy(description, 600), listed: !!listed, readout_labels: cleanLabels(readout_labels), design: normalizeDesign(design) };
}

/** A fresh spec for a compiled covenant: its name and its actions, all shown. */
export function initialConfig(view) {
  return siteConfigOf({ name: view?.name || 'Covenant', subtitle: '', description: '', design: defaultDesign() });
}

/** Read a pasted spec: a siteConfig, or { site: siteConfig }, or a claim. Throws with a plain sentence. */
export function parseSiteConfig(text) {
  let raw;
  try { raw = typeof text === 'string' ? JSON.parse(text) : text; } catch { throw new Error('That is not valid JSON.'); }
  if (raw && raw.site && typeof raw.site === 'object') raw = raw.site;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The spec must be a JSON object.');
  return siteConfigOf({ ...raw, design: raw.design || {} });
}

/**
 * The body POST /api/claim/site-digest and /api/claim/site/<id> take. Action labels and hidden
 * actions are mirrored into entry_labels and hidden_entries, so older readers show them too.
 */
export function claimSitePayload(config, base = {}) {
  const c = siteConfigOf(config);
  const p = presetOf(c.design.style.preset);
  const entry_labels = { ...(base.entry_labels || {}) };
  const hidden = new Set(base.hidden_entries || []);
  for (const [k, a] of Object.entries(c.design.actions)) {
    if (a.label) entry_labels[k] = a.label;
    if (a.hidden) hidden.add(k); else hidden.delete(k);
  }
  return {
    name: c.name,
    subtitle: c.subtitle,
    description: c.description,
    theme: p.theme,
    accent: c.design.style.accent || p.accent,
    listed: !!c.listed,
    entry_labels,
    readout_labels: { ...(base.readout_labels || {}), ...c.readout_labels },
    hidden_entries: [...hidden],
    design: c.design,
  };
}

// The design a person made in Build, kept on this device until the site is claimed and published.
const STORE_KEY = 'covex:studio-site-design';
const ls = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } };

// The design record only needs a lookup key. Never copy raw source, script
// bytes or transaction material into this separate localStorage entry.
const lookup = text => text ? bytesToHex(sha256(new TextEncoder().encode(text))) : '';
export function saveStudioDesign(rec, storage = ls()) {
  if (!storage) return false;
  try {
    storage.setItem(STORE_KEY, JSON.stringify({
      config: siteConfigOf(rec.config || {}),
      scriptId: lookup(String(rec.script_hex || '').toLowerCase()),
      sourceId: lookup(String(rec.source || '').trim()),
      saved_at: Date.now(),
    }));
    return true;
  } catch { return false; }
}

export function readStudioDesign(storage = ls()) {
  try { const r = JSON.parse(storage?.getItem(STORE_KEY) || 'null'); return r && r.config ? { ...r, config: siteConfigOf(r.config) } : null; } catch { return null; }
}

/** The saved Build design, if it was made for this claimed covenant (same script or same source). */
export function studioDesignFor(claim, storage = ls()) {
  const r = readStudioDesign(storage);
  if (!r || !claim) return null;
  const hex = String(claim.redeem_hex || '').toLowerCase();
  if (r.scriptId && hex && r.scriptId === lookup(hex)) return r.config;
  if (r.sourceId && claim.source && r.sourceId === lookup(String(claim.source).trim())) return r.config;
  // Older local entries contain the source or script itself.
  if (r.script_hex && hex && String(r.script_hex).toLowerCase() === hex) return r.config;
  if (r.source && claim.source && String(r.source).trim() === String(claim.source).trim()) return r.config;
  return null;
}
