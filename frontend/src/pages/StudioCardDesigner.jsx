// StudioCardDesigner.jsx. The creator designs the event's Explore card in
// Studio, with a live preview of the real card. Two ways: Simple (colours, button, background,
// cover crop, corner badge, hover, which figures to show) or Custom code (the creator's own HTML,
// CSS, SVG and script, run sealed with a read only data API). Covex adds only its button on top.
// The choices are part of the one deploy signature; the server checks the same rules.
import { useEffect, useMemo, useState } from 'react';
import CreatorEventCard from '../sites/CreatorEventCard.jsx';
import { sha256Hex } from '../lib/platform/codec.js';
import { loadCardCode } from '../lib/platform/cardFrame.js';
import './studioCardDesigner.css';
import {
  CARD_BGS, CARD_BUTTONS, CARD_CODE_MAX, CARD_CODE_STARTER, CARD_HOVERS, CARD_LABELS, CARD_SHOW, CARD_SHOW_TEXT, CARD_BUTTON_ZONE,
  cardCodeProblem, cardProblem, draftCard, normalizeCard, parseHex,
} from '../lib/platform/cardStyle.js';

const SAMPLE_INSTANCES = [
  { contract: 'Main', covenant_id: 'a'.repeat(64), txid: 'b'.repeat(64), index: 0, value: 750000000, state_hex: '', unspent: true },
  { contract: 'Main', covenant_id: 'c'.repeat(64), txid: 'd'.repeat(64), index: 0, value: 500000000, state_hex: '', unspent: true },
];
const BG_TEXT = { solid: 'One colour', gradient: 'Two colour blend', cover: 'From the card image' };
const BUTTON_TEXT = { filled: 'Filled', outline: 'Outline', soft: 'Soft' };
const HOVER_TEXT = { none: 'None', lift: 'Lift', glow: 'Subtle glow' };

/** A draft card turned into what the record carries (server computes the derived colours). */
export function cardForRecord(card, code) {
  if (!card) return null;
  const { button_fg: _fg, code: _c, ...rest } = card;
  return card.mode === 'code' ? { ...rest, code: code ? { sha256: code.sha256, size: code.size } : undefined } : rest;
}

/** The custom code a draft carries: new text, else the kept file. */
export function codeFromText(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  const problem = cardCodeProblem(text, bytes.length);
  return { text: String(text || ''), bytes, size: bytes.length, sha256: problem ? '' : sha256Hex(bytes), problem };
}

function ColorField({ label, value, onChange }) {
  const ok = !!parseHex(value);
  return (
    <label className="sp-field sp-cd-color"><span>{label}</span>
      <span className="sp-cd-colorrow">
        <input type="color" aria-label={`${label}, picker`} value={ok ? (parseHex(value) && `#${parseHex(value).map((x) => x.toString(16).padStart(2, '0')).join('')}`) : '#000000'} onChange={(e) => onChange(e.target.value)} />
        <input className="sp-input" aria-label={label} value={value} onChange={(e) => onChange(e.target.value.trim())} maxLength={7} spellCheck={false} />
      </span>
    </label>
  );
}

function Choice({ label, value, options, text, onChange }) {
  return (
    <fieldset className="sp-cd-choice"><legend>{label}</legend>
      <span className="sp-cd-seg" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button key={o} type="button" role="radio" aria-checked={value === o} className={`sp-cd-opt${value === o ? ' is-on' : ''}`} onClick={() => onChange(o)}>{text[o] || o}</button>
        ))}
      </span>
    </fieldset>
  );
}

const PREVIEW_WIDTHS = { phone: 358, tablet: 340, desktop: 300 };
const PREVIEW_TEXT = { phone: 'Phone', tablet: 'Tablet', desktop: 'Desktop' };

export default function StudioCardDesigner({ card, setCard, code, setCode, keptCode, name, summary, eventId, kindAction, coverSrc, siteVideos = [], videoSrcFor = () => '', siteFiles = null }) {
  const [keptText, setKeptText] = useState('');
  const [width, setWidth] = useState('phone');
  const [guide, setGuide] = useState(true);
  useEffect(() => {
    let live = true;
    if (!keptCode?.url) { setKeptText(''); return undefined; }
    loadCardCode(keptCode.url).then((t) => { if (live) setKeptText(t); });
    return () => { live = false; };
  }, [keptCode?.url]);
  const on = !!card;
  const set = (patch) => setCard({ ...(card || draftCard(null)), ...patch });
  const codeText = code ? code.text : keptText;
  const problem = on ? cardProblem(cardForRecord(card, code || keptCode || { sha256: '0'.repeat(64), size: 1 })) : '';
  const shown = useMemo(() => { try { return on ? normalizeCard(cardForRecord(card, { sha256: '0'.repeat(64), size: 1 })) : null; } catch { return null; } }, [on, card]);
  const presetLabel = CARD_LABELS.includes(card?.label || '') || !card?.label ? (card?.label || '') : 'custom';
  const row = useMemo(() => ({
    project: { id: eventId || '0'.repeat(64), record: { name: name || 'Your event', summary: summary || '', kind: { action: kindAction || '' } }, cover: null },
    instances: SAMPLE_INSTANCES, counts: { open: 2, live: 1, done: 7 }, sompi: 1250000000, creator_tier: null,
  }), [eventId, name, summary, kindAction]);
  const size = code ? code.size : (keptCode?.size || 0);

  return (
    <div className="sp-cd" data-card-designer={on ? (card.mode || 'style') : 'default'}>
      <label className="sp-check"><input type="checkbox" checked={on} onChange={(e) => setCard(e.target.checked ? draftCard(null) : null)} /> Design this card myself</label>
      {!on ? <p className="sp-hint">Covex draws the card with your card image, name and line.</p> : null}
      {on ? (
        <div className="sp-cd-grid">
          <div className="sp-cd-controls">
            <Choice label="How" value={card.mode} options={['style', 'code']} text={{ style: 'Simple', code: 'Custom code' }} onChange={(m) => set({ mode: m })} />
            {card.mode === 'code' ? (
              <div className="sp-cd-code">
                <p className="sp-hint">Your own HTML, CSS, SVG and script fill the whole card. Covex places its button in the bottom {CARD_BUTTON_ZONE} px.</p>
                {card.video ? <p className="sp-err" role="alert" data-card-video-code="1">The cover video {card.video} does not play on a custom code card, because your code fills the whole card. It plays again on a Simple card. Draw the motion in your card code instead.</p> : null}
                <div className="sp-row sp-wrap-row">
                  <label className="sp-file"><span className="cs-btn cs-btn-ghost cs-btn-sm">Choose a card file</span><input type="file" accept=".html,.htm,.svg,text/html,image/svg+xml" aria-label="Choose a card file" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setCode(codeFromText(await f.text())); }} /></label>
                  {!codeText ? <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => setCode(codeFromText(CARD_CODE_STARTER))}>Start from a blank card</button> : null}
                </div>
                <label className="sp-field"><span>Card code</span>
                  <textarea className="sp-code" rows={12} value={codeText} onChange={(e) => setCode(codeFromText(e.target.value))} spellCheck={false} aria-label="Card code" />
                </label>
                <p className="sp-hint" data-card-budget={size}>{(size / 1024).toFixed(1)} KB of {CARD_CODE_MAX / 1024} KB{!code && keptCode ? ', kept from the live card' : ''}</p>
                {code?.problem ? <p className="sp-err" role="alert">{code.problem}</p> : null}
                <details className="sp-help-fold"><summary>What the card can use</summary>
                  <p className="sp-hint">Tokens filled before it starts: {'{{name}} {{line}} {{locked}} {{open}} {{live}} {{done}} {{coins}} {{tier}} {{site}}'}, and {'{{data.<source>.<field>}}'} for a value of your data sources (Studio, Data).</p>
                  <p className="sp-hint">Libraries and files: put three.js, PixiJS, p5, your own modules, images and fonts in the event files and load them with {'{{site}}/'}, for example <code>{'<script type="module" src="{{site}}/cover/main.js"></script>'}</code> or <code>{'<img src="{{site}}/still.webp">'}</code>. Imports inside a module use relative paths such as ./three.module.js. Before publishing, the preview here puts classic scripts, styles and images inside the card; module scripts run once the event is published. The Covex graphics kit loads with {'<script src="{{kit}}/gfx.js"></script>'}: a sharp canvas at any screen density, an animation loop that respects reduced motion, a WebGL shader helper and image fitting that never crops. See Graphics kit in the guide.</p>
                  <p className="sp-hint">Draw at the frame's size times window.devicePixelRatio so the card stays sharp, and fit the whole picture inside the frame, never cropped. Keep a still picture in the page (an image behind your canvas): it is what people see when they ask for less motion, because scripts do not run then.</p>
                  <p className="sp-hint">Live data: <code>{'covexCard.on(function (d) { ... })'}</code> gives <code>{'d.event, d.locked, d.assets, d.counts, d.coins, d.instances, d.tier, d.data, d.reducedMotion'}</code>. d.data holds your data sources, each with fields, at and stale, refreshed every 30 seconds; it is information only and never settles the covenant. Each asset has a symbol, decimals, amount and text; each coin has its contract, covenant id, txid, index, value, state and whether it is unspent. Read token or asset amounts from your coins' state.</p>
                  <p className="sp-hint">No network beyond the event's own files, no forms, no links out: the card is a picture that moves. People who ask for less motion see the still frame with no script.</p>
                </details>
              </div>
            ) : (
              <>
                <div className="sp-row sp-wrap-row">
                  <Choice label="Background" value={card.bg} options={CARD_BGS} text={BG_TEXT} onChange={(v) => set({ bg: v })} />
                </div>
                <div className="sp-row sp-wrap-row">
                  <ColorField label={card.bg === 'gradient' ? 'First colour' : 'Background colour'} value={card.bg_a} onChange={(v) => set({ bg_a: v })} />
                  {card.bg === 'gradient' ? <ColorField label="Second colour" value={card.bg_b} onChange={(v) => set({ bg_b: v })} /> : null}
                  {card.bg === 'gradient' ? <label className="sp-field"><span>Angle</span><input type="range" min="0" max="359" value={card.angle} onChange={(e) => set({ angle: Number(e.target.value) })} aria-label="Blend angle" /></label> : null}
                </div>
                <div className="sp-row sp-wrap-row">
                  <ColorField label="Title colour" value={card.title} onChange={(v) => set({ title: v })} />
                  <label className="sp-field"><span>Corner badge</span><input className="sp-input" value={card.badge} onChange={(e) => set({ badge: e.target.value })} maxLength={12} placeholder="Up to 12 characters" /></label>
                </div>
                <div className="sp-row sp-wrap-row">
                  <Choice label="Card image fit" value={card.fit} options={['contain', 'cover']} text={{ cover: 'Fill and crop the edges', contain: 'Whole image' }} onChange={(v) => set({ fit: v })} />
                </div>
                <div className="sp-row sp-wrap-row">
                  <label className="sp-field"><span>Cover video</span>
                    <select className="sp-input" value={card.video || ''} onChange={(e) => set({ video: e.target.value })} aria-label="Cover video">
                      <option value="">None</option>
                      {[...new Set([...(siteVideos || []), ...(card.video ? [card.video] : [])])].map((v) => <option key={v} value={v}>{v}</option>)}
                    </select>
                  </label>
                </div>
                <p className="sp-hint">A cover video is an .mp4 or .webm file in your event files, up to 24 MB. It plays muted and looped over the card image, only while the card is on screen. People who ask for less motion see the card image.{siteVideos?.length ? '' : ' Add a video file to your event files to pick it here.'}</p>
                {card.video && !(siteVideos || []).includes(card.video) ? <p className="sp-err" role="alert">The event has no file {card.video}. Add it to the event files or pick another.</p> : null}
                <div className="sp-row sp-wrap-row">
                  <label className="sp-field"><span>Focus left to right</span><input type="range" min="0" max="100" value={card.focus_x} onChange={(e) => set({ focus_x: Number(e.target.value) })} aria-label="Focus left to right" /></label>
                  <label className="sp-field"><span>Focus top to bottom</span><input type="range" min="0" max="100" value={card.focus_y} onChange={(e) => set({ focus_y: Number(e.target.value) })} aria-label="Focus top to bottom" /></label>
                </div>
                <fieldset className="sp-cd-choice"><legend>Figures on the card</legend>
                  <span className="sp-cd-checks">
                    {CARD_SHOW.map((k) => (
                      <label key={k} className="sp-check"><input type="checkbox" checked={(card.show || []).includes(k)} onChange={(e) => set({ show: e.target.checked ? [...(card.show || []), k] : (card.show || []).filter((x) => x !== k) })} /> {CARD_SHOW_TEXT[k]}</label>
                    ))}
                  </span>
                </fieldset>
              </>
            )}
            <div className="sp-row sp-wrap-row">
              <ColorField label="Accent colour" value={card.accent} onChange={(v) => set({ accent: v })} />
              <label className="sp-field"><span>Button label</span>
                <select className="sp-input" value={presetLabel} onChange={(e) => set({ label: e.target.value === 'custom' ? 'Go' : e.target.value })}>
                  <option value="">{card.mode === 'code' ? 'Details' : `Event default${kindAction ? ` (${kindAction})` : ''}`}</option>
                  {CARD_LABELS.map((l) => <option key={l} value={l}>{l}</option>)}
                  <option value="custom">My own word</option>
                </select>
              </label>
              {presetLabel === 'custom' ? <label className="sp-field"><span>Own label</span><input className="sp-input" value={card.label} onChange={(e) => set({ label: e.target.value })} maxLength={14} /></label> : null}
            </div>
            <div className="sp-row sp-wrap-row">
              <Choice label="Button style" value={card.button} options={CARD_BUTTONS} text={BUTTON_TEXT} onChange={(v) => set({ button: v })} />
              <Choice label="On hover" value={card.hover} options={CARD_HOVERS} text={HOVER_TEXT} onChange={(v) => set({ hover: v })} />
            </div>
            {problem ? <p className="sp-err" role="alert">{problem}</p> : null}
            {shown && (shown.button_fg !== card.button_fg || shown.title !== card.title) ? <p className="sp-hint">Text colours are adjusted where needed so the button and title stay readable.</p> : null}
          </div>
          <div className="sp-cd-preview" aria-label="Card preview">
            <span className="sp-label">Preview</span>
            <div className="sp-row sp-wrap-row">
              <Choice label="Card width" value={width} options={['phone', 'tablet', 'desktop']} text={PREVIEW_TEXT} onChange={setWidth} />
              <label className="sp-check"><input type="checkbox" checked={guide} onChange={(e) => setGuide(e.target.checked)} /> Show the safe area</label>
            </div>
            <div className="sp-cd-stage" data-guide={guide ? '1' : '0'} data-preview-width={width} style={{ width: `${PREVIEW_WIDTHS[width]}px`, maxWidth: '100%' }}>
              {shown ? <CreatorEventCard row={row} preview={{ card: shown, coverSrc: coverSrc || '', code: card.mode === 'code' ? codeText : '', files: card.mode === 'code' ? siteFiles : null, videoSrc: card.mode === 'code' ? '' : videoSrcFor(shown.video || '') }} /> : <p className="sp-hint">Fix the choice above to see the card.</p>}
            </div>
            {guide ? <p className="sp-hint">The cover is 16 by 10 at every width. Keep words and key shapes inside the dashed line; the top band can carry the corner badge and figures.</p> : null}
            <p className="sp-hint">Sample figures. Explore fills in this event's own.</p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
