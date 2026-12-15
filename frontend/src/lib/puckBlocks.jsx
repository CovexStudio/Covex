// Stateful / icon-rendering block bodies for the Puck catalog, hoisted to module
// scope so they never remount across editor re-renders. Moved here from
// puckConfig.jsx so that module exports no components and react-refresh stays
// happy (react-refresh/only-export-components). Pure moves - identical markup,
// identical behavior; puckConfig imports these for its render functions.
import * as React from 'react';
import useEmblaCarousel from 'embla-carousel-react';
import { ChevronDown } from './routeIcons.js';
import { SAFE_COLOR } from './safeColor';
import { DynamicLucideIcon } from './lucideLazy.jsx';
import { resolveTokens, toNum, isUploadedImg, placeholder, useCountUp } from './puckShared';
import { countdownAfterClose } from './eventLifecycle.js';
import { studioDisplaySentence } from './eventWebsite.js';

/**
 * VideoFacade - the Video block's click-to-play cover.
 *
 * A creator video used to be a live third-party iframe the moment the covenant page rendered,
 * so every reader's browser contacted www.youtube-nocookie.com or player.vimeo.com on load,
 * before they had shown any interest in the video. The frame now mounts only when the reader
 * presses play; until then the block is this first-party cover, which names the host that will
 * be loaded so the press is an informed one. The embed src stays the platform-built provider
 * URL (parseVideoEmbed), never the creator's raw string, and the frame stays sandboxed.
 */
export function VideoFacade({ src, title, provider, caption, aspect, initialPlaying = false }) {
  // initialPlaying exists for the static-markup tests, which cannot press the button; the
  // block never sets it, so a page load starts on the cover.
  const [playing, setPlaying] = React.useState(!!initialPlaying);
  const pad = aspect === '4x3' ? '75%' : '56.25%';
  const host = (() => { try { return new URL(src).host; } catch { return ''; } })();
  const label = `Play ${title || `${provider} video`} (loads ${host})`;
  const playSrc = `${src}${src.includes('?') ? '&' : '?'}autoplay=1`;
  return (
    <figure className="mx-4 mb-3">
      <div className="relative w-full rounded-2xl overflow-hidden border border-white/10 light:border-slate-200 cvx-panel" style={{ paddingTop: pad }}>
        {playing ? (
          <iframe
            src={playSrc}
            title={title}
            className="absolute inset-0 w-full h-full"
            loading="lazy"
            referrerPolicy="strict-origin-when-cross-origin"
            sandbox="allow-scripts allow-same-origin allow-popups allow-presentation allow-popups-to-escape-sandbox"
            allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
            allowFullScreen
          />
        ) : (
          <button
            type="button"
            data-video-facade="1"
            onClick={() => setPlaying(true)}
            aria-label={label}
            className="absolute inset-0 w-full h-full flex flex-col items-center justify-center gap-3 text-center px-6 cvx-panel hover:bg-white/[0.04] light:hover:bg-slate-900/[0.03] transition-colors cursor-pointer"
          >
            <span
              aria-hidden="true"
              className="inline-flex items-center justify-center w-16 h-16 rounded-full border-2 border-kaspa-green/70 bg-black/40 light:bg-white/60"
            >
              <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor" className="text-kaspa-green ml-1"><path d="M8 5v14l11-7z" /></svg>
            </span>
            <span className="text-sm font-semibold text-white light:text-slate-900">Play video</span>
            <span className="text-[11px] leading-relaxed cvx-faint max-w-[46ch]">
              Loads from {host} ({provider}). Nothing is fetched from it until you press play.
            </span>
          </button>
        )}
      </div>
      {caption && <figcaption className="text-[11px] cvx-faint mt-1 text-center">{caption}</figcaption>}
    </figure>
  );
}

// Render a stored lucide icon name -> component, with an optional emoji fallback
// (legacy blocks stored an emoji string). Honest, inert, no markup injected. The
// lucide barrel is loaded LAZILY (see ./lucideLazy.jsx) so it never lands on the
// homepage critical path; DynamicLucideIcon repaints once the chunk arrives, so a
// creator's chosen icon always appears on the live covenant page.
export function IconOrEmoji({ name, emoji, size = 22, className }) {
  return <DynamicLucideIcon name={name} emoji={emoji} size={size} className={className} />;
}

export function CarouselBlock({ images, autoplay }) {
  const imgs = (images || []).filter((i) => isUploadedImg(i.url));
  const [emblaRef, embla] = useEmblaCarousel({ loop: true });
  const [sel, setSel] = React.useState(0);
  React.useEffect(() => {
    if (!embla) return undefined;
    const onSel = () => setSel(embla.selectedScrollSnap());
    embla.on('select', onSel); onSel();
    if (autoplay === 'yes' && imgs.length > 1) {
      const iv = setInterval(() => embla.scrollNext(), 4000);
      return () => { clearInterval(iv); embla.off('select', onSel); };
    }
    return () => embla.off('select', onSel);
  }, [embla, autoplay, imgs.length]);
  if (imgs.length === 0) return placeholder('Upload images to build a carousel.');
  return (
    <div className="mx-2 md:mx-4 mb-5">
      <div className="overflow-hidden rounded-2xl border border-white/[0.08] light:border-slate-200" ref={emblaRef}>
        <div className="flex">
          {imgs.map((im, i) => (
            <div key={i} className="relative min-w-0 flex-[0_0_100%]">
              <img src={im.url} alt={im.caption || 'carousel image'} className="w-full aspect-video object-cover" loading="lazy" decoding="async" />
              {im.caption && <span className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/70 to-transparent text-xs text-gray-200 px-3 py-2">{im.caption}</span>}
            </div>
          ))}
        </div>
      </div>
      {imgs.length > 1 && (
        <div className="flex items-center justify-center gap-1.5 mt-3">
          {imgs.map((_, i) => (
            <button key={i} type="button" aria-label={`Go to slide ${i + 1}`} onClick={() => embla && embla.scrollTo(i)}
              className="h-1.5 rounded-full transition-all" style={{ width: i === sel ? 20 : 6, background: i === sel ? '#49EACB' : 'rgba(148,163,184,0.5)' }} />
          ))}
        </div>
      )}
    </div>
  );
}

export function TabsBlock({ tabs, live }) {
  const list = tabs || [];
  const [active, setActive] = React.useState(0);
  if (list.length === 0) return null;
  const cur = list[Math.min(active, list.length - 1)];
  return (
    <div className="cvx-panel mx-2 md:mx-4 mb-5 rounded-2xl overflow-hidden">
      <div className="flex flex-wrap gap-1 px-3 pt-3 border-b cvx-divider">
        {list.map((t, i) => (
          <button key={i} type="button" data-active={i === active} onClick={() => setActive(i)}
            className="cvx-tab inline-flex min-h-11 items-center px-3 text-sm font-semibold transition-colors"
            style={i === active ? { borderBottomColor: '#49EACB' } : undefined}>
            {resolveTokens(t.label, live)}
          </button>
        ))}
      </div>
      <div className="p-4 text-sm cvx-body leading-relaxed whitespace-pre-wrap">{resolveTokens(cur.body, live)}</div>
    </div>
  );
}

export function AccordionBlock({ title, items, live }) {
  const list = items || [];
  const [open, setOpen] = React.useState(0);
  return (
    <div className="cvx-lock-bar">
      {title && <h3 className="text-lg font-bold cvx-title mb-3">{resolveTokens(title, live)}</h3>}
      <div className="space-y-1">
        {list.map((it, i) => {
          const isOpen = open === i;
          return (
            <div key={i} className="border-b border-white/10">
              <button type="button" onClick={() => setOpen(isOpen ? -1 : i)} className="w-full flex min-h-11 items-center justify-between gap-3 px-4 py-3 text-left">
                <span className="text-sm font-bold cvx-title">{resolveTokens(it.q, live)}</span>
                <ChevronDown size={16} className="cvx-muted shrink-0 transition-transform" style={{ transform: isOpen ? 'rotate(180deg)' : 'none' }} aria-hidden="true" />
              </button>
              {isOpen && <p className="px-4 pb-4 text-xs cvx-muted leading-relaxed">{studioDisplaySentence(resolveTokens(it.a, live))}</p>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function CounterBlock({ label, value, suffix, decimals, color, live }) {
  const target = toNum(value, live);
  const v = useCountUp(target);
  const dp = decimals === '2' ? 2 : 0;
  const c = SAFE_COLOR(color);
  return (
    <div className="mx-2 md:mx-4 mb-5 text-center">
      <div className="text-4xl md:text-6xl font-black leading-none tabular-nums" style={{ color: c }}>
        {v.toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp })}
        {suffix && <span className="text-2xl md:text-3xl ml-1.5 cvx-muted">{suffix}</span>}
      </div>
      {label && <p className="text-[11px] font-bold uppercase tracking-[0.2em] cvx-muted mt-2">{resolveTokens(label, live)}</p>}
    </div>
  );
}

export function CountdownBlock({ title, targetDate, endedText, accentColor, live }) {
  const ac = SAFE_COLOR(accentColor, '#E8AF34');
  const target = Date.parse(resolveTokens(String(targetDate || ''), live));
  const valid = Number.isFinite(target);
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!valid) return undefined;
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, [valid]);
  const remain = valid ? target - now : 0;
  const ended = valid && remain <= 0;
  const d = Math.floor(remain / 86400000);
  const h = Math.floor((remain % 86400000) / 3600000);
  const m = Math.floor((remain % 3600000) / 60000);
  const s = Math.floor((remain % 60000) / 1000);
  const cells = ended || !valid ? [] : [['Days', d], ['Hrs', h], ['Min', m], ['Sec', s]];
  return (
    <div className="cvx-panel mx-2 md:mx-4 mb-5 rounded-2xl p-5 text-center">
      <p className="text-[10px] uppercase tracking-[0.2em] cvx-muted font-bold mb-3">{resolveTokens(title, live)}</p>
      {!valid ? (
        <p className="text-xs cvx-faint">Set a target date in the editor to start the countdown.</p>
      ) : ended ? (
        <p className="text-base font-bold" style={{ color: ac }}>{countdownAfterClose(live?.event_lifecycle) || resolveTokens(endedText, live)}</p>
      ) : (
        <div className="flex items-stretch justify-center gap-2.5">
          {cells.map(([lbl, val]) => (
            <div key={lbl} className="cvx-panel-soft min-w-[58px] rounded-xl px-2 py-2.5">
              <div className="text-2xl md:text-3xl font-black leading-none tabular-nums" style={{ color: ac }}>{String(Math.max(0, val)).padStart(2, '0')}</div>
              <div className="text-[10px] uppercase tracking-widest cvx-faint mt-1">{lbl}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
