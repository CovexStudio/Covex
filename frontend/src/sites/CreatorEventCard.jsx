// CreatorEventCard.jsx. The Explore card of an event
// deployed from Studio. The creator designs it (lib/platform/cardStyle.js): in style mode Covex
// draws it from the creator's choices; in code mode the creator's own card runs sealed
// (lib/platform/cardFrame.js). Covex adds one thing on top, always: the button into the event
// page. No tier or locked KAS badges unless the creator picks them. Without a card
// image the cover shows Covex art drawn from the event id.
// a moving SVG card image plays as an image (no script runs in it) with the live
// numbers filled in (lib/platform/movingCover.js); it holds still for reduced motion.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { creatorTierLabel } from '../components/ExploreCardFacts.jsx';
import { cardCodeUrl, coverUrl, coverVideoUrl } from '../lib/platform/api.js';
import { eventCardFacts } from '../lib/platform/creatorEvents.js';
import { coverTokenValues, coverUsesData, isSvgCover, loadSvgCover, peekSvgCover, prefersReducedMotion, renderCoverSvg, svgViewBox } from '../lib/platform/movingCover.js';
import { useEventData } from '../lib/platform/useEventData.js';
import VectorCover from '../lib/platform/VectorCover.jsx';
import { cardFigures, cardLabel, cardVars, storedCard } from '../lib/platform/cardStyle.js';
import { CARD_FRAME_SRC, cardData, cardDocument, cardFrameKey, cardTokenValues, loadCardCode, stillCardDocument, inlineSiteFiles, cardUsesData } from '../lib/platform/cardFrame.js';
import './covenantSite.css';
import './siteThemes.css';
import './siteExploreCard.css';
import './creatorEventCard.css';

/** Deterministic Covex art from the event id: a field of tiles in the Covex palette. */
export function EventArt({ id = '' }) {
  const hex = String(id).padEnd(64, '0');
  const tiles = [];
  for (let i = 0; i < 48; i += 1) {
    const v = parseInt(hex[i % 64], 16);
    if (v < 6) continue;
    const x = (i % 12) * 50; const y = Math.floor(i / 12) * 50;
    tiles.push(<rect key={i} x={x + 6} y={y + 6} width="38" height="38" rx="8" fill="var(--cs-accent)" opacity={(0.12 + (v / 15) * 0.5).toFixed(2)} style={{ '--i': i % 12, '--j': Math.floor(i / 12) }} />);
  }
  return (
    <svg className="cx-ev-art" viewBox="0 0 600 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      {tiles}
    </svg>
  );
}

export function useReducedMotion() {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    const mq = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!mq?.addEventListener) return undefined;
    const on = () => setReduced(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reduced;
}

function useSvgCover(url, row, reduced) {
  // cc92: a cover read before the card mounted is used on the first paint.
  const [svg, setSvg] = useState(() => peekSvgCover(url));
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    if (!url) { setSvg(''); return undefined; }
    const hit = peekSvgCover(url);
    if (hit) { setSvg(hit); return undefined; }
    loadSvgCover(url).then((t) => { if (!live) return; if (t) setSvg(t); else setFailed(true); });
    return () => { live = false; };
  }, [url]);
  const data = useEventData(row?.project?.id, !!svg && coverUsesData(svg));
  const key = JSON.stringify(coverTokenValues(data ? { ...row, data } : row, svg));
  const src = useMemo(() => (svg ? renderCoverSvg(svg, JSON.parse(key), { reduced }) : ''), [svg, key, reduced]);
  return { src, failed };
}

/**
 * A moving SVG card image with the live numbers in it. cc92: while it is read the
 * card shows no Covex art, because that art is not the event's cover; the real cover is drawn as
 * soon as it arrives. If the SVG text cannot be read at all, the same cover file is shown as an image.
 */
export function MovingCover({ url, row, id, style, fill = false }) {
  const reduced = useReducedMotion();
  const { src, failed } = useSvgCover(url, row, reduced);
  if (!src && failed && url) return <img className="cx-ev-cover" src={url} alt="" aria-hidden="true" decoding="async" style={style} data-cover-fallback="1" />;
  if (!src) return <span className="cs-art cx-ev-cover-wait" aria-hidden="true" data-cover-wait="1" />;
  // drawn as a vector at the full screen resolution. The soft fill is only for a cover
  // whose shape is not the card's 16 by 10, and it holds still so only one picture is animated.
  const vb = svgViewBox(src);
  const odd = !vb || Math.abs(vb.width / vb.height - 1.6) / 1.6 > 0.02;
  const slice = style?.objectFit === 'cover';
  return (
    <>
      {fill && odd ? <VectorCover svg={src} slice className="cx-ev-fill-vec" still /> : null}
      <VectorCover svg={src} slice={slice} still={reduced} className="cx-ev-cover cx-ev-moving" />
    </>
  );
}

/**
 * A cover video: muted, looped, inline. It plays only while the card is on screen
 * and the tab is visible, so a list of cards stays light. Reduced motion shows the card image.
 */
export function CoverVideo({ src, fit = 'contain', pos = '50% 50%' }) {
  const reduced = useReducedMotion();
  const ref = useRef(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [src]);
  useEffect(() => {
    const v = ref.current;
    if (!v || reduced || !src) return undefined;
    v.muted = true;
    let seen = typeof IntersectionObserver !== 'function';
    const sync = () => { if (seen && !document.hidden) { const p = v.play(); if (p?.catch) p.catch(() => {}); } else v.pause(); };
    let io = null;
    if (!seen) {
      io = new IntersectionObserver((es) => { for (const e of es) seen = e.isIntersecting; sync(); }, { threshold: 0.1 });
      io.observe(v);
    } else sync();
    document.addEventListener('visibilitychange', sync);
    return () => { io?.disconnect(); document.removeEventListener('visibilitychange', sync); v.pause(); };
  }, [reduced, src]);
  if (reduced || !src || failed) return null;
  return <video ref={ref} className="cx-ev-video" src={src} muted loop playsInline preload="metadata" disablePictureInPicture aria-hidden="true" tabIndex={-1} onError={() => setFailed(true)} style={{ objectFit: fit, objectPosition: pos }} data-cover-video="1" />;
}

/**
 * A creator's own card, sealed. html is the card file's text (from the server, or Studio's draft
 * for the preview). The frame takes no pointer events; moving it elsewhere replaces it with art.
 */
export function CardCodeFrame({ html: rawHtml, data, id, title, files = null, eager = false }) {
  // Studio's preview before publish: files the card loads from {{site}}/ are put inside it.
  const html = useMemo(() => (files && rawHtml ? inlineSiteFiles(rawHtml, files).html : rawHtml), [rawHtml, files]);
  const reduced = useReducedMotion();
  const ref = useRef(null);
  const loads = useRef(0);
  const [gone, setGone] = useState(false);
  const d = useMemo(() => ({ ...data, reducedMotion: reduced }), [data, reduced]);
  const tokens = cardTokenValues(d);
  // The document is fixed for one frame: tokens are filled once, live data follows by message.
  const hasData = Object.keys(d.data || {}).length > 0;
  const doc = useMemo(() => (html ? (reduced ? stillCardDocument(html, tokens) : cardDocument(html, tokens)) : ''), [html, reduced, hasData]); // eslint-disable-line react-hooks/exhaustive-deps
  const dataRef = useRef(d);
  dataRef.current = d;
  useEffect(() => { loads.current = 0; setGone(false); }, [doc]);
  useEffect(() => {
    if (reduced || !doc) return undefined;
    const on = (e) => {
      const w = ref.current?.contentWindow;
      if (!w || e.source !== w || e.data?.type !== 'COVEX_CREATOR_READY') return;
      w.postMessage({ type: 'COVEX_CARD_DATA', data: dataRef.current }, '*');
    };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, [doc, reduced]);
  useEffect(() => {
    if (reduced) return;
    ref.current?.contentWindow?.postMessage({ type: 'COVEX_CARD_DATA', data: d }, '*');
  }, [d, reduced]);
  if (!doc || gone) return <span className="cs-art"><EventArt id={id} /></span>;
  const onLoad = () => {
    loads.current += 1;
    if (loads.current > 1) { setGone(true); return; }
    if (!reduced) ref.current?.contentWindow?.postMessage({ type: 'COVEX_CREATOR_DOCUMENT', html: doc }, '*');
  };
  const common = { ref, className: 'cxc-frame', title: `${title}, card`, tabIndex: -1, 'aria-hidden': 'true', referrerPolicy: 'no-referrer', allow: '', loading: eager ? 'eager' : 'lazy', onLoad };
  return reduced
    ? <iframe key={`still-${doc.length}`} {...common} sandbox="" srcDoc={doc} data-card-frame="still" />
    : <iframe key={`run-${doc.length}`} {...common} sandbox="allow-scripts" src={CARD_FRAME_SRC} data-card-frame="sealed" />;
}

function useCardCode(p, card) {
  const [html, setHtml] = useState('');
  const url = card?.mode === 'code' ? cardCodeUrl(p) : '';
  useEffect(() => {
    let live = true;
    if (!url) { setHtml(''); return undefined; }
    loadCardCode(url).then((t) => { if (live) setHtml(t); });
    return () => { live = false; };
  }, [url]);
  return html;
}


// The card shows the same figure as the event page: up to 3 decimals below 100 KAS, 1 from 100 and
// whole KAS from 1000, rounded on whole sompi so 0.475 stays 0.475 (toFixed(2) made it 0.47).
export function platformKas(sompi) {
  const s = Math.max(0, Math.round(Number(sompi) || 0));
  if (s > 0 && s < 100000) return `0.${String(s).padStart(8, '0').replace(/0+$/, '')} KAS`;
  const n = s / 1e8;
  if (n >= 1000) return `${Math.round(n).toLocaleString('en-US')} KAS`;
  const d = n >= 100 ? 1 : 3;
  const unit = 10 ** (8 - d);
  const v = Math.round(s / unit);
  const whole = Math.floor(v / 10 ** d);
  const frac = String(v % 10 ** d).padStart(d, '0').replace(/0+$/, '');
  return `${whole}${frac ? '.' + frac : ''} KAS`;
}

export function PlatformMeta({ tier, tierKey, kas, slot = false }) {
  return (
    <div className="cx-pmeta" data-platform-meta="1">
      <span className="cx-pmeta-tier" data-event-tier={slot ? 'SLOT' : tierKey}>{slot ? 'Tier' : tier}</span>
      <span className="cx-pmeta-tvl">{slot ? 'KAS locked' : kas}</span>
    </div>
  );
}

export function PlatformActions({ to, label, onClick, detailsTo }) {
  return (
    <div className="cx-pactions" data-platform-actions="1">
      <Link to={detailsTo} onClick={onClick} className="cs-btn cx-pact-details">Details</Link>
      <Link to={to} onClick={onClick} className="cs-btn cs-btn-solid cs-xcard-cta cx-pact-main" data-covex-action="1">{label}</Link>
    </div>
  );
}

/**
 * The card. `preview` (Studio) gives a draft card, a cover image source and custom code text
 * without anything stored yet.
 */
export default function CreatorEventCard({ row, preview = null, bookmark, eager = false }) {
  // A replaced listing (a newer version took its place) or one whose title says Superseded shows a compact badge.
  const p = row.project;
  const replaced = !preview && (!!row.replaced || /\((superseded|replaced)\)\s*$/i.test(String(p.record?.name || '')));
  const f = eventCardFacts(row);
  const title = p.record?.name || p.record?.kind?.title || 'Event';
  const card = preview ? preview.card : storedCard(p.record);
  const img = preview ? (preview.coverSrc || '') : coverUrl(p);
  const svgCover = !preview && img && isSvgCover(p.cover);
  const storedHtml = useCardCode(preview ? null : p, card);
  const html = preview ? (preview.code || '') : storedHtml;
  const tier = creatorTierLabel(row.creator_tier);
  const tierKey = tier.toUpperCase();
  const eventData = useEventData(p.id, !preview && card?.mode === 'code' && cardUsesData(html));
  const data = useMemo(() => cardData(eventData ? { ...row, data: eventData } : row, { tier }), [row, tier, eventData]);
  const amount = platformKas(row.sompi);
  const kas = data.stale || row.coinsUnread ? 'Balance unavailable'
    : !preview && row.snapshot ? 'Est. ' + amount : amount;
  const label = cardLabel(card, p.record?.kind?.action);
  const to = preview ? '#' : f.to;
  const detailsTo = preview ? '#' : `${f.to}${String(f.to).includes('?') ? '&' : '?'}details`;
  const vars = cardVars(card, img && !svgCover ? img : '');
  // without the creator's own choice the whole card image shows, never cropped.
  const fit = card ? card.fit : 'contain';
  const imgStyle = { objectFit: fit, objectPosition: card ? `${card.focus_x}% ${card.focus_y}%` : '50% 50%' };
  const video = preview ? (preview.videoSrc || '') : coverVideoUrl(p);
  const figures = cardFigures(card, cardTokenValues(data));
  const onPreviewClick = preview ? (e) => e.preventDefault() : undefined;

  if (card?.mode === 'code') {
    // Keep untrusted artwork and platform actions in separate layout boxes.
    return (
      <article className="cs-site cs-xcard cxc-card cxc-code" data-theme="creator-event" data-event-id={p.id} data-card-style="code" data-card-hover={card.hover} data-card-button={card.button} style={vars}>
        <Link to={to} onClick={onPreviewClick} className="cxc-hit" aria-label={`${title}: ${label}`}>
          {/* Static tokens are filled when the frame opens. Retire a stale frame, including its initial balance. */}
          <CardCodeFrame key={cardFrameKey(html, data)} html={html} data={data} id={p.id} title={title} files={preview?.files || null} eager={eager} />
        </Link>
        <div className="cxc-platform">
          <div className="cx-card-head cxc-code-head" data-platform-meta="1">
            <span className="cx-pmeta-tier" data-event-tier={tierKey}>{tier}</span>
            {replaced ? <span className="cx-pmeta-replaced" data-event-replaced="1">Replaced</span> : null}
            {bookmark ? <span className="cx-card-save">{bookmark}</span> : null}
          </div>
          <div className="cx-card-foot">
            <span className="cx-pmeta-tvl">{kas}</span>
            <PlatformActions to={to} label={label} onClick={onPreviewClick} detailsTo={detailsTo} />
          </div>
        </div>
      </article>
    );
  }

  return (
    <article className={`cs-site cs-xcard${card ? ' cxc-card' : ''}`} data-theme="creator-event" data-event-id={p.id} data-card-style={card ? 'style' : undefined} data-card-hover={card?.hover} data-card-button={card?.button} style={card ? vars : { '--cs-accent': '#49EACB' }}>
      <Link to={to} onClick={onPreviewClick} className="cs-xcard-cover" aria-label={`${title}: ${label}`} tabIndex={-1}>
        <span className="cs-hero-bg" aria-hidden="true" />
        <span className="cs-hero-grid" aria-hidden="true" />
        {svgCover ? <MovingCover url={img} row={row} id={p.id} style={imgStyle} fill={fit === 'contain'} />
          : img ? <>{fit === 'contain' ? <img className="cx-ev-fill" src={img} alt="" aria-hidden="true" decoding="async" loading={eager ? "eager" : "lazy"} /> : null}<img className="cx-ev-cover" src={img} alt="" decoding="async" loading={eager ? "eager" : "lazy"} fetchPriority={eager ? "high" : undefined} style={imgStyle} /></> : <span className="cs-art"><EventArt id={p.id} /></span>}
        {video ? <CoverVideo src={video} fit={fit} pos={imgStyle.objectPosition} /> : null}
        {/* Owner 2026-12-09 (covers v7): the shade only softens Covex's own art. A creator's card image or
            video shows whole, with nothing dimming its lower part. */}
        {svgCover || img || video ? null : <span className="cs-xcard-shade" aria-hidden="true" />}
        {(card?.badge || figures.length > 0) && (
          <span className="cxc-overlays">
            {card?.badge && <span className="cxc-badge">{card.badge}</span>}
            {figures.length > 0 && <span className="cxc-figures">
              {figures.map(x => <span key={x.key} className="cxc-figure" data-card-figure={x.key}>{x.text}</span>)}
            </span>}
          </span>
        )}
      </Link>
      <div className="cs-xcard-body">
        {/* Owner 2026-12-24: event details belong on the Details page, not on the Explore card. */}
        <div className="cx-card-head" data-platform-meta="1">
          <h3 className="cs-xcard-title">{title}</h3>
          <span className="cx-pmeta-tier" data-event-tier={tierKey}>{tier}</span>
          {replaced ? <span className="cx-pmeta-replaced" data-event-replaced="1">Replaced</span> : null}
          {bookmark ? <span className="cx-card-save">{bookmark}</span> : null}
        </div>
        <div className="cx-card-foot">
          <span className="cx-pmeta-tvl">{kas}</span>
          <PlatformActions to={to} label={label} onClick={onPreviewClick} detailsTo={detailsTo} />
        </div>
      </div>
    </article>
  );
}
