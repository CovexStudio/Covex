import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, ChevronDown, ChevronRight, ExternalLink } from '../lib/routeIcons.js';
import CopyButton from './CopyButton';
import { apiUrl } from '../lib/apiBase';
import { getCurrentNetwork } from './WalletContext';
import {
  DAA_PER_SECOND,
  LOCKTIME_THRESHOLD,
  PRESETS,
  daaFromSeconds,
  extrapolateDaa,
  monotonicDaa,
  formatDuration,
  formatNumber,
  formatUtc,
  locktimeReading,
  parseWhen,
  secondsBetweenDaa,
  secondsUntil,
  silverScriptSnippet,
  timestampForDaa,
} from '../lib/daa.js';

/**
 * DaaCalculator - time <-> DAA score, next to the editor that needs it.
 *
 * A covenant cannot read a clock. To lock a deposit window ("funds may enter
 * until Tuesday 14:00") the author needs the DAA score that moment corresponds
 * to, and that conversion is arithmetic nobody should do by hand next to real
 * money. The math lives in lib/daa.js and is unit tested; this is its surface.
 *
 * The current DAA score is read from the live node through /api/status
 * (node_sync.<network>.tip_daa), so the estimate starts from a real chain
 * reading rather than a number pasted from a blog post. It stays editable: an
 * offline author, or one targeting another network, types their own.
 *
 * IT MOVES ON ITS OWN. A DAA score is a block count that advances about ten
 * times a second, so a figure fetched once and then frozen is wrong within a
 * breath of being shown, and every conversion made from it inherits that error.
 * The field is therefore anchored to a real node reading and advanced from that
 * anchor each second, with a fresh reading every POLL_MS re-anchoring it so the
 * extrapolation can never accumulate drift. Typing in the field takes it over
 * (source becomes 'manual' and the ticking stops); "Use live score" hands it
 * back.
 *
 * HONESTY: every number here is an ESTIMATE at the 10 BPS target. Real block
 * production drifts with hashrate and the error grows with the horizon. The
 * panel says so where the number is, not in a footnote.
 */
// How often the node is re-read. Short enough that the displayed figure is
// never more than this far from a real reading, long enough that an open Build
// page is not hammering /status.
const POLL_MS = 15000;

export default function DaaCalculator() {
  const [currentDaa, setCurrentDaa] = useState('');
  const [daaSource, setDaaSource] = useState('loading'); // loading | live | manual | unavailable
  const [mode, setMode] = useState('relative');          // relative | absolute | reverse
  const [relSeconds, setRelSeconds] = useState(86400);
  const [absWhen, setAbsWhen] = useState('');
  const [targetDaa, setTargetDaa] = useState('');
  const [showDocs, setShowDocs] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // The last real node reading and the instant it arrived. Everything the live
  // field shows is this anchor plus elapsed time, never a running counter that
  // could wander off on its own.
  const anchorRef = useRef(null);
  // Mirrors "an anchor exists" into state so render can read it (a ref must not be read
  // during render). Set once, the first time the poll lands an anchor; it never clears.
  const [hasAnchor, setHasAnchor] = useState(false);

  // A live clock, so "seconds from now" does not go stale while the panel sits open.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // The chain's own current DAA score, re-read on a timer. Failure is not an
  // error state: the field simply stays yours to fill, which is also the offline
  // path. A reading never overwrites a score you typed yourself, so the poll can
  // keep running behind a manual entry and be there the moment you want it back.
  useEffect(() => {
    let mounted = true;
    const net = getCurrentNetwork();
    const read = () => {
      fetch(apiUrl('/status'))
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!mounted) return;
          const tip = d && d.node_sync && d.node_sync[net] && d.node_sync[net].tip_daa;
          if (Number.isFinite(tip)) {
            anchorRef.current = { daa: Math.floor(tip), atMs: Date.now() };
            setHasAnchor(true);
            setDaaSource((s) => (s === 'manual' ? s : 'live'));
          } else {
            setDaaSource((s) => (s === 'manual' || s === 'live' ? s : 'unavailable'));
          }
        })
        .catch(() => {
          // A failed re-read keeps the last good anchor rather than blanking a
          // working field: one flaky request is not proof the node is gone.
          if (mounted) setDaaSource((s) => (s === 'manual' || s === 'live' ? s : 'unavailable'));
        });
    };
    read();
    const id = setInterval(read, POLL_MS);
    return () => { mounted = false; clearInterval(id); };
  }, []);

  // Advance the live field from its anchor once a second, so the number on
  // screen tracks the chain instead of freezing at whatever it was on load.
  useEffect(() => {
    if (daaSource !== 'live') return;
    const a = anchorRef.current;
    if (!a) return;
    const live = extrapolateDaa(a.daa, a.atMs, now);
    if (live == null) return;
    // Never let a re-anchor walk the number DOWN. Measured live: the 10 BPS
    // estimate slightly out-runs the real chain, so each fresh reading used to
    // snap the display backwards by 60 to 140. A block count does not count down.
    setCurrentDaa((prev) => String(monotonicDaa(prev === '' ? null : Number(prev), live)));
  }, [now, daaSource]);

  const cur = Number(currentDaa);
  const haveCur = Number.isFinite(cur) && cur > 0;

  // ONE result object for every mode, so the output block below has a single shape.
  const result = useMemo(() => {
    if (!haveCur) return null;
    if (mode === 'reverse') {
      const tgt = Number(targetDaa);
      if (!Number.isFinite(tgt) || tgt <= 0) return null;
      const secs = secondsBetweenDaa(cur, tgt);
      return { daa: Math.floor(tgt), seconds: secs, whenMs: timestampForDaa(cur, tgt, now) };
    }
    const secs = mode === 'absolute'
      ? secondsUntil(parseWhen(absWhen), now)
      : Number(relSeconds);
    if (secs == null || !Number.isFinite(secs)) return null;
    const daa = daaFromSeconds(cur, secs);
    return { daa, seconds: secs, whenMs: Math.round(now + secs * 1000) };
  }, [haveCur, cur, mode, relSeconds, absWhen, targetDaa, now]);

  // ONE source for both the "Reads as" sentence and the paste-snippet gate below,
  // so a value the classifier rejects can never be described as something it is not.
  const reading = result ? locktimeReading(result.daa) : null;
  const kind = reading ? reading.kind : null;
  const snippet = result ? silverScriptSnippet(result.daa, formatUtc(result.whenMs)) : '';

  const inputCls = 'h-10 w-full rounded-xl border border-white/15 bg-black/40 px-3 font-mono text-[13px] text-[#f7f8fa] outline-none placeholder:text-white/35 focus-visible:ring-2 focus-visible:ring-kaspa-green/50 light:border-slate-300 light:bg-white light:text-slate-900 light:placeholder:text-slate-500';
  const chipOff = 'border-white/15 text-[#c8c8cc] hover:border-white/40 light:border-slate-300 light:text-slate-800';
  const chipOn = 'border-[#49eacb] bg-[#49eacb] text-[#04120e]';

  return (
    <div className="space-y-4">
      <div>
        <div className="mb-1.5 flex items-center gap-2">
          <label htmlFor="daa-current" className="text-[11px] font-semibold uppercase tracking-wider text-[#86868b]">
            Current DAA score
          </label>
          {daaSource === 'unavailable' && (
            <span className="text-[10px] text-amber-200 light:text-amber-700">Enter manually</span>
          )}
          {daaSource === 'manual' && hasAnchor && (
            <button
              type="button"
              onClick={() => {
                const a = anchorRef.current;
                if (!a) return;
                setCurrentDaa(String(a.daa + Math.floor(Math.max(0, (Date.now() - a.atMs) / 1000) * DAA_PER_SECOND)));
                setDaaSource('live');
              }}
              className="text-[11px] font-semibold text-kaspa-green hover:underline disabled:cursor-not-allowed disabled:opacity-40 disabled:no-underline light:text-teal-700"
            >
              Use live score
            </button>
          )}
        </div>
        <div className="relative">
          <input
            id="daa-current"
            type="text"
            inputMode="numeric"
            value={currentDaa}
            onChange={(e) => { setCurrentDaa(e.target.value.replace(/[^\d]/g, '')); setDaaSource('manual'); }}
            placeholder={daaSource === 'loading' ? 'Reading DAA score' : 'e.g. 511896661'}
            className={inputCls}
          />
          {daaSource === 'loading' && (
            <Loader2 size={13} className="absolute right-3 top-3 text-[#f7f8fa]/70" aria-hidden="true" />
          )}
        </div>
      </div>

      <div role="tablist" aria-label="Conversion direction" className="flex flex-wrap gap-1.5">
        {[
          { id: 'relative', label: 'In' },
          { id: 'absolute', label: 'At' },
          { id: 'reverse', label: 'DAA to time' },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={mode === t.id}
            onClick={() => setMode(t.id)}
            className={`h-9 rounded-full border px-3 text-[12px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/60 ${mode === t.id ? chipOn : chipOff}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {mode === 'relative' ? (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => setRelSeconds(p.seconds)}
                className={`h-9 rounded-full border px-3 text-[12px] font-semibold ${Number(relSeconds) === p.seconds ? 'border-[#49eacb] bg-[#49eacb]/15 text-[#49eacb]' : chipOff}`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="daa-seconds" className="sr-only">Seconds from now</label>
            <input
              id="daa-seconds"
              type="number"
              min="0"
              value={relSeconds}
              onChange={(e) => setRelSeconds(e.target.value)}
              className={`${inputCls} min-w-0 max-w-[9rem] flex-1`}
              aria-describedby="daa-seconds-unit"
            />
            <span id="daa-seconds-unit" className="shrink-0 whitespace-nowrap text-[12px] text-[#c8c8cc]">seconds</span>
          </div>
        </div>
      ) : null}
      {mode === 'absolute' ? (
        <div>
          <label htmlFor="daa-when" className="sr-only">Target moment</label>
          <input
            id="daa-when"
            type="text"
            value={absWhen}
            onChange={(e) => setAbsWhen(e.target.value)}
            placeholder="2026-08-20T14:00:00Z, or a Unix time"
            className={inputCls}
          />
        </div>
      ) : null}
      {mode === 'reverse' ? (
        <div>
          <label htmlFor="daa-target" className="sr-only">DAA score</label>
          <input
            id="daa-target"
            type="text"
            inputMode="numeric"
            value={targetDaa}
            onChange={(e) => setTargetDaa(e.target.value.replace(/[^\d]/g, ''))}
            placeholder="score to place in time"
            className={inputCls}
          />
        </div>
      ) : null}

      {!haveCur ? (
        <p className="text-[13px] text-[#c8c8cc]">Enter the current DAA score to convert.</p>
      ) : !result ? (
        <p className="text-[13px] text-[#c8c8cc]">
          {mode === 'absolute' ? 'Enter a moment to convert.' : 'Enter a value to convert.'}
        </p>
      ) : (
        <div className="space-y-2 rounded-2xl border border-white/10 bg-black/25 p-4 light:border-slate-200 light:bg-slate-50">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#86868b]">
            {mode === 'reverse' ? 'Expected arrival' : 'Estimated DAA score'}
          </p>
          {mode === 'reverse' ? (
            <p className="font-mono text-[15px] font-semibold text-[#f7f8fa] light:text-slate-900">{formatUtc(result.whenMs)}</p>
          ) : (
            <div className="flex items-center gap-2">
              <span className="font-mono text-[22px] font-semibold tabular-nums leading-none text-[#f7f8fa] light:text-slate-900">{formatNumber(result.daa)}</span>
              <CopyButton value={String(result.daa)} label="Copy the estimated DAA score" size={13} />
            </div>
          )}
          <p className="text-[13px] text-[#c8c8cc]">
            {formatDuration(Math.abs(result.seconds))}
            {result.seconds < 0 ? ' in the past' : ' from now'}
            {mode !== 'reverse' ? `, ${formatUtc(result.whenMs)}` : ''}
          </p>
          <p className="text-[13px] text-[#c8c8cc]">
            <span className={kind === 'daa' ? 'font-semibold text-kaspa-green light:text-teal-700' : 'font-semibold text-amber-200 light:text-amber-800'}>{reading.label}</span>
            {reading.why}
          </p>
          {kind === 'daa' && (
            <div className="flex min-w-0 items-center gap-1.5">
              <code className="min-w-0 flex-1 truncate rounded-md border border-white/10 bg-black/40 px-2 py-1 font-mono text-[11px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900">
                {snippet}
              </code>
              <CopyButton value={snippet} label="Copy the SilverScript line" size={13} />
            </div>
          )}
          <p className="text-[12px] text-[#86868b]">
            Estimate at {DAA_PER_SECOND} blocks a second. The further ahead you look, the more the arrival can move.
          </p>
        </div>
      )}

      <div>
        <button
          type="button"
          onClick={() => setShowDocs((v) => !v)}
          className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#f7f8fa] transition-colors hover:text-kaspa-green light:text-slate-800 light:hover:text-teal-700"
        >
          {showDocs ? <ChevronDown size={13} /> : <ChevronRight size={13} />} How this works
        </button>
        {showDocs && (
          <div className="mt-2 space-y-3 text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-800">
            <div>
              <div className="mb-1 text-[10px] uppercase tracking-wider text-[#f7f8fa] light:text-slate-800">The formula</div>
              <code className="block rounded-lg border border-white/10 bg-black/40 px-2.5 py-2 font-mono text-[11px] text-[#f7f8fa] light:border-slate-300 light:bg-slate-50 light:text-slate-800">
                estimated_DAA = current_DAA + (seconds_from_now x {DAA_PER_SECOND})
              </code>
            </div>
            <p>
              <span className="font-semibold text-white light:text-slate-900">Why DAA and not a clock.</span> A
              covenant is checked by every node independently, and nodes do not share a wall clock they
              can agree on to the second. The DAA score is a consensus fact: the difficulty-adjusted
              block count every node computes identically. Locking to a score is therefore exact, while
              locking to a timestamp inherits the drift the network allows in block times.
            </p>
            <p>
              <span className="font-semibold text-white light:text-slate-900">The {formatNumber(LOCKTIME_THRESHOLD)} rule.</span> One
              locktime field carries both meanings. Below {formatNumber(LOCKTIME_THRESHOLD)} it is read as
              a DAA score; at or above, as a Unix timestamp in milliseconds. Keep a DAA lock under the
              threshold, and never paste a millisecond timestamp into a field that wanted a score.
            </p>
            <p>
              <span className="font-semibold text-white light:text-slate-900">The alternatives.</span> SilverScript
              can also compare against transaction time or a relative age. Relative age is the right tool
              for "N blocks after this was funded"; an absolute DAA score is the right tool for "this exact
              future point", which is what a deposit window needs.
            </p>
            <p>
              For the reverse direction against a real node, the RPC method{' '}
              <span className="font-mono text-[#f7f8fa] light:text-slate-800">getDaaScoreTimestampEstimate</span>{' '}
              returns the chain's own estimate for a given score.
            </p>
            <a
              href="/tools/daa/"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 font-semibold text-kaspa-green hover:underline light:text-teal-700"
            >
              Offline version, one file you can keep <ExternalLink size={12} aria-hidden="true" />
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
