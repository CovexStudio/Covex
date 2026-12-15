// Build a visitor page from pasted SilverScript, redeem hex, a raffle kit, or HTML.
// Spend buttons only come from opcode-kit tools. The wallet still has to approve.

import { SITE_ORIGIN } from './siteOrigin.js';
import { opcodeKit } from './studioOpcodeKit.js';
import { compileSilverDocument } from './compileClient.js';
import { kitAddress } from './ticket10Plan.js';
import { bytesToHex } from './redeemer/covenantRedeemer.js';

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cleanHex(raw) {
  return String(raw || '').replace(/[^0-9a-fA-F]/g, '').toLowerCase();
}

export function detectSource(raw) {
  const text = String(raw || '').trim();
  if (!text) return { kind: 'empty' };
  if (text.charAt(0) === '{' || text.charAt(0) === '[') {
    try {
      const json = JSON.parse(text);
      if (json && Array.isArray(json.slots) && json.creator && json.commitment) {
        return { kind: 'raffle_kit', json };
      }
    } catch { /* not a kit */ }
  }
  if (/pragma\s+silverscript|^\s*contract\s+\w+/m.test(text)) {
    return { kind: 'silverscript', text };
  }
  const hex = cleanHex(text);
  const compact = text.replace(/\s+/g, '');
  if (hex.length >= 20 && hex.length % 2 === 0 && hex === compact.toLowerCase()) {
    return { kind: 'redeem_hex', hex };
  }
  if (/<[a-z!/]/i.test(text)) return { kind: 'html', text };
  return { kind: 'unknown', text };
}

function goldTheme(profile) {
  return profile?.kind === 'raffle_ten';
}

function pageHtml({ title, summary, release, evidence, tools, profile, extra = {} }) {
  const gold = goldTheme(profile);
  const accent = gold ? '#e8af34' : '#49eacb';
  const ink = gold ? '#1a0c08' : '#04120e';
  const hero = gold ? '/event-photos/raffle-king-stage.jpg' : '';
  const acts = (tools || []).slice(0, 8);
  const buttons = acts.length
    ? acts.map((tool) => {
      const action = escapeHtml(tool.action || tool.id || 'interact');
      const label = escapeHtml(tool.label || action);
      return `<button type="button" onclick="window.parent.postMessage({type:'COVENANT_ACTION',action:'${action}'},'*')">${label}</button>`;
    }).join('\n  ')
    : `<button type="button" onclick="window.parent.postMessage({type:'COVENANT_ACTION',action:'interact'},'*')">Open lock actions</button>`;
  const seats = extra.seats
    ? `<div class="seats">${extra.seats.map((seat, i) => `<div class="seat"><small>Seat ${String(i + 1).padStart(2, '0')}</small><b>${escapeHtml(seat)}</b></div>`).join('')}</div>`
    : '';
  const facts = [
    extra.address && ['Address', extra.address],
    extra.txid && ['Txid', extra.txid],
    profile?.title && ['Kind', profile.title],
    evidence && ['Evidence', evidence],
    extra.scriptBytes && ['Redeem', `${extra.scriptBytes} bytes`],
  ].filter(Boolean);
  const factHtml = facts.map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: dark; --ink:#f7f8fa; --muted:#c8c8cc; --accent:${accent}; --ink-btn:${ink}; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; font-family: Inter, ui-sans-serif, system-ui, sans-serif; background: #07080c; color: var(--ink); }
  .hero { position: relative; min-height: 42vh; display: flex; align-items: flex-end; padding: 48px 24px 36px; }
  .hero img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .veil { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(7,8,12,.25), #07080c); }
  .copy { position: relative; max-width: 720px; }
  .kicker { margin: 0; letter-spacing: .18em; text-transform: uppercase; font-size: 11px; font-weight: 700; color: var(--accent); }
  h1 { font-size: clamp(36px, 7vw, 64px); line-height: .98; letter-spacing: -.04em; margin: 10px 0 14px; }
  .lead { font-size: 18px; line-height: 1.5; color: var(--muted); margin: 0; max-width: 40rem; }
  main { max-width: 860px; margin: 0 auto; padding: 8px 24px 80px; }
  .meters { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin: 22px 0; }
  .meter { border: 1px solid rgba(255,255,255,.1); border-radius: 16px; padding: 14px 16px; background: #0c0e14; }
  .meter p { margin: 0; font-size: 11px; letter-spacing: .14em; text-transform: uppercase; color: var(--muted); }
  .meter b { display: block; margin-top: 6px; font-size: 22px; color: var(--accent); }
  .release { font-size: 16px; line-height: 1.5; margin: 0 0 22px; }
  .acts { display: flex; flex-wrap: wrap; gap: 10px; }
  button { appearance: none; border: 0; background: var(--accent); color: var(--ink-btn); font: inherit; font-weight: 700; font-size: 15px; border-radius: 980px; padding: 12px 18px; min-height: 44px; cursor: pointer; }
  dl { margin: 28px 0 0; display: grid; gap: 12px; }
  dt { font-size: 11px; letter-spacing: .14em; text-transform: uppercase; color: var(--muted); }
  dd { margin: .2rem 0 0; font-family: ui-monospace, monospace; font-size: 12px; word-break: break-all; }
  .seats { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 8px; margin: 18px 0; }
  .seat { border-radius: 12px; padding: 12px; background: linear-gradient(180deg, #f7eed8, #e4cc8f); color: #1a0c08; }
  .seat small { display: block; font-size: 10px; letter-spacing: .14em; text-transform: uppercase; }
  .note { margin-top: 28px; font-size: 13px; line-height: 1.45; color: var(--muted); }
</style>
</head>
<body>
<section class="hero">
  ${hero ? `<img src="${hero}" alt="">` : ''}
  <div class="veil"></div>
  <div class="copy">
    <p class="kicker">${escapeHtml(profile?.title || 'Kaspa covenant')}</p>
    <h1>${escapeHtml(title)}</h1>
    <p class="lead">${escapeHtml(summary)}</p>
  </div>
</section>
<main>
  <div class="meters">
    <div class="meter"><p>Locked</p><b>{{total_locked}}</b></div>
    <div class="meter"><p>Status</p><b>{{status}}</b></div>
    <div class="meter"><p>Network</p><b>{{network}}</b></div>
  </div>
  <p class="release">${escapeHtml(release)}</p>
  ${seats}
  <div class="acts">${buttons}</div>
  <dl>${factHtml}</dl>
  <p class="note">Your wallet still has to approve any spend. This page cannot move KAS on its own.</p>
</main>
<script src="${SITE_ORIGIN}/custom-ui-bridge.js"></script>
</body>
</html>
`;
}

function pageFromKit(kit, extra = {}) {
  const profile = kit?.profile || {};
  return pageHtml({
    title: extra.name || profile.title || '{{name}}',
    summary: extra.summary || profile.summary || 'A covenant on Kaspa. The script decides who can spend.',
    release: profile.releaseCondition || profile.release || '',
    evidence: profile.evidence || '',
    tools: kit?.tools || [],
    profile,
    extra: {
      address: extra.address || '',
      txid: extra.txid || '',
      scriptBytes: extra.scriptBytes || 0,
    },
  });
}

function pageFromRaffleKit(json, extra = {}) {
  const live = kitAddress(json);
  const seats = (live.board?.slots || []).map((slot) => (slot ? `${bytesToHex(slot.owner).slice(0, 8)}...` : 'open'));
  const kit = opcodeKit({
    name: extra.name || 'Ticket lock',
    redeem_kind: 'raffle_ten',
    redeem_script_hex: bytesToHex(live.redeem),
    script_hex: live.scriptHex,
    address: live.address,
  });
  return pageHtml({
    title: extra.name || 'Ticket lock',
    summary: kit.profile.summary,
    release: kit.profile.releaseCondition,
    evidence: kit.profile.evidence,
    tools: [],
    profile: kit.profile,
    extra: {
      address: live.address,
      scriptBytes: live.redeem.length,
      seats,
    },
  });
}

export async function siteFromCode(raw, { covenant = {}, liveData = {}, compilePost } = {}) {
  const detected = detectSource(raw);
  if (detected.kind === 'empty') {
    return { ok: false, error: 'Paste SilverScript, redeem hex, a raffle kit, or HTML.' };
  }
  if (detected.kind === 'html') {
    return { ok: true, html: detected.text, source: 'html', note: 'This is already a page. Publish it when you are ready.' };
  }
  if (detected.kind === 'unknown') {
    return { ok: false, error: 'Paste SilverScript, redeem hex, a raffle kit JSON, or HTML.' };
  }
  if (detected.kind === 'raffle_kit') {
    try {
      return {
        ok: true,
        html: pageFromRaffleKit(detected.json, { name: liveData.name || covenant.name }),
        source: 'raffle_kit',
        note: 'Built a ten-seat ticket board from the pasted kit. Buy, draw, and refund still run from the wallet on the live draw page.',
      };
    } catch (error) {
      return { ok: false, error: error?.message || 'That kit could not be compiled into a page.' };
    }
  }
  let redeemHex = detected.kind === 'redeem_hex' ? detected.hex : '';
  if (detected.kind === 'silverscript') {
    if (typeof compilePost !== 'function') {
      return { ok: false, error: 'Compile this SilverScript on Build, then paste the redeem hex here.' };
    }
    const compiled = await compileSilverDocument({ source: detected.text, post: compilePost });
    if (!compiled.ok || !compiled.result?.script_hex) {
      return { ok: false, error: compiled.error || compiled.diagnostic || 'The compiler returned no redeem script.' };
    }
    redeemHex = String(compiled.result.script_hex).toLowerCase().replace(/[^0-9a-f]/g, '');
  }
  const cov = {
    ...covenant,
    redeem_script_hex: redeemHex,
    script_hex: covenant.script_hex || '',
    address: covenant.address || covenant.p2sh_address || liveData.address || '',
    tx_id: covenant.tx_id || liveData.txId || '',
    name: liveData.name || covenant.name,
  };
  const kit = opcodeKit(cov);
  const html = pageFromKit(kit, {
    name: cov.name || kit.profile.title,
    summary: kit.profile.summary,
    address: cov.address,
    txid: cov.tx_id,
    scriptBytes: redeemHex.length / 2,
  });
  return {
    ok: true,
    html,
    source: detected.kind,
    profile: kit.profile,
    note: `Built a ${kit.profile.title || 'covenant'} page from ${redeemHex.length / 2} bytes of redeem.`,
  };
}
