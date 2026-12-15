import { useState } from 'react';
import { TRUSTBADGE_STYLES, COMPACT_LABEL } from '../lib/enforcement-palette.js';
import TransparencyModal from './TransparencyModal';
import { trustInfo } from '../lib/trustInfo';

/**
 * Honest resolution-trust indicator. Driven by the covenant's server-computed
 * `enforcement_reality` (covex_catalog::reality_for_script): the chain either
 * enforces the spend condition (on-chain), an external resolver asserts the
 * outcome, or it is a metadata-only marker. We never imply enforcement that is
 * not there - a plain self-pay covenant reads "Metadata", not "On-chain script".
 *
 * WORD AND HUE COME FROM lib/enforcement-palette.js AND NOWHERE ELSE. Three words
 * (on-chain, resolver-attested, metadata), three hues (emerald, amber, slate).
 * This component chooses no colour and writes no label.
 *
 * THE CLIP RULE (this chip lost a character in production, so it is a rule now):
 * an enforcement badge may FIT, or it may TRUNCATE WITH AN ELLIPSIS AND A TITLE,
 * but it may never be cut off mid-word by an ancestor's overflow. The previous
 * `whitespace-nowrap` alone stopped the mid-word WRAP and converted it into a
 * mid-word CLIP: on the first Explorer card the pill rendered "ON-CHAI" with its
 * right border sliced away, and "ON-C" at 375px. The fix is three things that
 * have to be present together:
 *   1. the pill is `max-w-full min-w-0`, so it is a shrinkable flex item that
 *      stays inside its parent instead of being sliced by the parent's overflow;
 *   2. the icon is `shrink-0` and the WORD is `truncate`, so a squeeze produces
 *      an ellipsis inside the pill's own border, which is a visible affordance;
 *   3. `title` always carries the full word, so the truncated case is still
 *      readable, and `aria-label` still reads the whole honest phrase.
 * Removing any of the three brings the silent character loss back.
 */
// trustInfo (and its isMarketLeg helper) moved to
// lib/trustInfo.js so this file only exports components
// (react-refresh/only-export-components). Same honest classifier, same output.

export default function TrustBadge({ covenant, size = 'sm', showDesc = false, inspect = true, compact = false, outline = false, reality }) {
  const [open, setOpen] = useState(false);
  // Pass the explicit override through so callers that already know the reality
  // (sandbox, terminal) don't have to construct a fake covenant.
  const t = trustInfo(covenant, { reality });
  // outline: the Explore card badge. Same word and hue, no fill behind the text.
  const styles = outline
    ? `${String(TRUSTBADGE_STYLES[t.kind] || '').split(/\s+/).filter((k) => !/(^|:)bg-/.test(k)).join(' ')} bg-transparent`
    : TRUSTBADGE_STYLES[t.kind];
  const pad = outline
    ? 'h-5 px-1.5 text-[10px] leading-none !rounded-md !font-semibold !tracking-[0.12em]'
    : size === 'sm' ? 'px-2 py-0.5 text-[10px]' : 'px-3 py-1.5 text-xs';
  // Compact is the SAME word, uppercased. Compaction may never shorten a badge
  // word into a different one, so both variants say exactly one of the three.
  const label = compact ? COMPACT_LABEL[t.kind] : t.label;
  // Honest aria-label: screen readers get the full reality phrase, so the meaning
  // reads correctly even in the compact 375px variant.
  const aria = `${t.label}. ${t.desc}`;
  const inner = (
    <span className={`${outline ? 'covex-card-badge ' : ''}inline-flex max-w-full min-w-0 items-center gap-1.5 rounded border font-bold uppercase tracking-wider ${pad} ${styles} ${inspect ? 'cursor-pointer hover:brightness-110 transition' : ''}`}
      title={t.label}
      aria-label={aria}>
      {/* NO GLYPH. The chip's entire job is to say one of three words, and a shield beside
          the word encodes nothing the word does not already state. It also removed a real
          failure mode: when the row squeezed, the ellipsis ate the WORD while the
          decorative shield survived at full size. The icon is kept in the
          TransparencyModal header, where it is the only mark on the surface. */}
      <span className="truncate">{label}</span>
      {/* The circled-i glyph is gone (owner directive 2026-08-13): the whole chip is
          already the labelled, titled trigger, so the glyph encoded nothing. */}
    </span>
  );
  return (
    <span className="inline-flex max-w-full min-w-0 flex-col gap-1" title={inspect ? 'Press to see how this is verified' : t.desc}>
      {inspect ? (
        <button type="button" onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen(true); }} className={`${outline ? 'covex-badge-shell ' : ''}inline-flex max-w-full min-w-0 text-left`} aria-label={aria}>
          {inner}
        </button>
      ) : inner}
      {showDesc && <span className="text-[11px] text-gray-400 light:text-slate-500 max-w-xs leading-snug normal-case break-words">{t.desc}</span>}
      {open && <TransparencyModal covenant={covenant} onClose={() => setOpen(false)} />}
    </span>
  );
}
