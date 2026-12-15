// THE single source of truth for the enforcement-reality BADGE WORD and BADGE HUE.
//
// WHY THIS FILE AND NOT trustInfo.js: trustInfo.js is a CLASSIFIER. It answers
// "what is this covenant?" with a kind plus an honest description. If the
// badge words lived there, every new classification branch would be one edit away
// from minting a new badge word, which is exactly how "hybrid" became a fifth word
// in a sixth hue. Keeping the vocabulary here, in a module that has no covenant
// logic at all, means a classifier change CANNOT invent a word: trustInfo imports
// its label from KIND_TO_BADGE below and has no label literals of its own. This
// file already owned the hue half, so text and hue now sit together in one place
// and one test file pins both.
//
// THE THREE BADGE WORDS (the language card is the authority; these are the only
// three words any surface may render inside an enforcement badge):
//
//   on-chain           Kaspa script enforces the spend; the wallet redeems; no Covex key.
//   resolver-attested  A disclosed external resolver's co-signature is required.
//   metadata           Descriptive only; nothing is enforced.
//
// THE THREE BADGE HUES, one per word, and never a fourth:
//
//   on-chain          = emerald   (consensus enforces, the strongest signal)
//   resolver-attested = amber     (an external signature, never Covex)
//   metadata          = slate     (no enforcement)
//
// WHAT COLLAPSED, AND WHERE THE DISTINCTION WENT
// Four classifier kinds map onto those three words. One collapse is deliberate:
//   hybrid    -> resolver-attested. A script that gates on an input the chain cannot
//                decide still depends on a resolver, so the honest badge word is the
//                same. The real difference (the resolver key is committed inside the
//                redeem script) lives in the DESCRIPTION BODY, never in a new word and
//                never in a new colour. This also retires the sky-blue enforcement
//                variant, which was painted the same blue as the BUILDER tier chip.
//
// A fourth word, full-zk (violet), went with the proof-settled covenant kinds on
// 2026-09-07. Nothing in the product verifies a proof any more, so the word had nothing
// left to describe, and a badge word that describes nothing is a claim.
//
// Prose may still say "on-chain enforced" or "DAG-enforced" in a SENTENCE. Those are
// not badge words and must never render inside a chip.
//
// COMMERCIAL COLLISION RULE: no enforcement hue may equal a commercial tier hue. On a
// collision the COMMERCIAL colour moves, never the trust colour. lib/tierPalette.js
// carries the commercial half and states which hues it may not use;
// __tests__/enforcementVocabulary.test.js fails if the two sets ever overlap again.
//
// No em dashes anywhere in this module by design (matches the honesty-copy byte gate).

import { ShieldCheck, Radio, ShieldQuestion } from './icons.js';

// ---------------------------------------------------------------------------
// The vocabulary. Exactly three words, exactly three hues.
// ---------------------------------------------------------------------------

/** The only three words that may render inside an enforcement badge. Order matches
 *  the language card. Adding a fourth entry fails enforcementVocabulary.test.js. */
export const BADGE_WORDS = ['on-chain', 'resolver-attested', 'metadata'];

/** Sacred hue family per badge word. Never alias two words to one hue, and never
 *  move one of these because a commercial colour sits next to it. */
export const BADGE_HUE = {
  'on-chain': 'emerald',
  'resolver-attested': 'amber',
  metadata: 'slate',
};

/** Display casing for the word. Chips uppercase this in CSS; screen readers and
 *  title attributes get this exact string. */
export const BADGE_TEXT = {
  'on-chain': 'On-chain',
  'resolver-attested': 'Resolver-attested',
  metadata: 'Metadata',
};

/** Raw accent hex per badge word, for the surfaces that style with inline colour
 *  (the TransparencyModal header) instead of Tailwind classes. */
export const BADGE_ACCENT = {
  'on-chain': '#34d399',
  'resolver-attested': '#fbbf24',
  metadata: '#f3f5f8',
};

/** Chip classes per badge word, dark plus explicit light: overrides so the honesty
 *  palette stays >= 4.5:1 against white in both themes. */
export const BADGE_CHIP = {
  'on-chain': 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 light:bg-emerald-50 light:text-emerald-700 light:border-emerald-600/60',
  'resolver-attested': 'bg-amber-500/10 border-amber-500/30 text-amber-300 light:bg-amber-50 light:text-amber-700 light:border-amber-600/60',
  metadata: 'bg-white/[0.04] border-white/10 text-gray-300 light:bg-slate-100 light:border-slate-300 light:text-slate-600',
};

/** The softer chip weight used by the assistant
 *  pills, split so those surfaces can compose it with their own layout classes.
 *  Kept as literal strings: Tailwind's JIT only emits classes it can see in source,
 *  so a computed `bg-${hue}-500/12` would silently render unstyled. */
export const BADGE_SOFT = {
  'on-chain': { bg: 'bg-emerald-500/12', border: 'border-emerald-500/35' },
  'resolver-attested': { bg: 'bg-amber-500/12', border: 'border-amber-500/35' },
  metadata: { bg: 'bg-white/[0.06]', border: 'border-white/15' },
};

/** The same soft weight as one ready-made class string (text + bg + border). */
export const BADGE_SOFT_CHIP = {
  'on-chain': 'text-emerald-300 bg-emerald-500/12 border-emerald-500/35 light:text-emerald-700 light:bg-emerald-50 light:border-emerald-600/50',
  'resolver-attested': 'text-amber-300 bg-amber-500/12 border-amber-500/35 light:text-amber-700 light:bg-amber-50 light:border-amber-600/50',
  metadata: 'text-gray-300 bg-white/[0.06] border-white/15 light:text-slate-600 light:bg-slate-100 light:border-slate-300',
};

/** Text-only colour classes, for surfaces that draw their own container. */
export const BADGE_TEXT_CLASS = {
  'on-chain': 'text-emerald-300 light:text-emerald-700',
  'resolver-attested': 'text-amber-300 light:text-amber-700',
  metadata: 'text-gray-300 light:text-slate-600',
};

/** Icon per badge word. on-chain reads as a verified shield, the resolver word as a
 *  signed attestation, metadata as an open question. */
export const BADGE_ICON = {
  'on-chain': ShieldCheck,
  'resolver-attested': Radio,
  metadata: ShieldQuestion,
};

/** The cva variant key in components/ui/Badge.jsx for each badge word. Badge keeps
 *  its variant map as inline literals because Tailwind's JIT only emits classes it
 *  can see in source; the drift-guard test asserts each variant carries this word's hue. */
export const BADGE_TO_VARIANT = {
  'on-chain': 'on-chain',
  'resolver-attested': 'oracle',
  metadata: 'metadata',
};

// ---------------------------------------------------------------------------
// Mapping in: classifier kinds and server reality strings both resolve to a word.
// ---------------------------------------------------------------------------

/** trustInfo() classifier kinds. Four kinds, three words: the classifier keeps the
 *  distinctions it needs for the DESCRIPTION, the badge keeps three words. */
export const KIND_TO_BADGE = {
  onchain: 'on-chain',
  hybrid: 'resolver-attested',
  oracle: 'resolver-attested',
  decorative: 'metadata',
};

/** Server-side enforcement_reality strings (covex_catalog::reality_for_script), resolved
 *  to the same three words. The retired proof-settled strings are deliberately ABSENT
 *  rather than remapped: the backend enum can no longer emit them, and an unrecognised
 *  string falls through to `metadata`, the word that claims nothing, which is the safe
 *  direction for a row nobody can classify any more. */
export const REALITY_TO_BADGE = {
  'on-chain': 'on-chain',
  hybrid: 'resolver-attested',
  oracle: 'resolver-attested',
  'oracle-attested': 'resolver-attested',
  market: 'resolver-attested',
  decorative: 'metadata',
  metadata: 'metadata',
};

/** The canonical kinds the trustInfo() classifier can produce. */
export const ENFORCEMENT_KINDS = Object.keys(KIND_TO_BADGE);

/** Resolve a BADGE WORD itself, a classifier kind, or a server reality string to one
 *  of the three words. The identity case matters: a surface that already speaks the
 *  canonical vocabulary (the About page's example cards) must not have its own word
 *  downgraded to `metadata`, which is what happened when this only knew the two maps.
 *  Anything genuinely unknown falls back to `metadata`, the one word that claims nothing. */
export function badgeWordFor(kindOrReality) {
  const k = String(kindOrReality || '').toLowerCase();
  if (BADGE_HUE[k]) return k;
  return KIND_TO_BADGE[k] || REALITY_TO_BADGE[k] || 'metadata';
}

export const badgeHueFor = (k) => BADGE_HUE[badgeWordFor(k)];
export const badgeTextFor = (k) => BADGE_TEXT[badgeWordFor(k)];
export const badgeChipFor = (k) => BADGE_CHIP[badgeWordFor(k)];
export const badgeTextClassFor = (k) => BADGE_TEXT_CLASS[badgeWordFor(k)];
export const badgeIconFor = (k) => BADGE_ICON[badgeWordFor(k)];
export const badgeSoftFor = (k) => BADGE_SOFT[badgeWordFor(k)];
export const badgeSoftChipFor = (k) => BADGE_SOFT_CHIP[badgeWordFor(k)];
export const badgeAccentFor = (k) => BADGE_ACCENT[badgeWordFor(k)];
export const badgeVariantFor = (k) => BADGE_TO_VARIANT[badgeWordFor(k)];
/** The compact (chip) rendering of the word. Same word, uppercased: compaction may
 *  never shorten a badge word into a different one. */
export const badgeCompactFor = (k) => BADGE_TEXT[badgeWordFor(k)].toUpperCase();

// ---------------------------------------------------------------------------
// Kind-keyed views. Every one of these is DERIVED from the three-word tables above,
// so a kind can never carry a hue, icon or label the vocabulary does not have.
// ---------------------------------------------------------------------------

const byKind = (fn) => Object.fromEntries(ENFORCEMENT_KINDS.map((k) => [k, fn(k)]));

export const KIND_HUE = byKind(badgeHueFor);
export const KIND_ICON = byKind(badgeIconFor);
export const KIND_TO_BADGE_VARIANT = byKind(badgeVariantFor);
export const TRUSTBADGE_STYLES = byKind(badgeChipFor);
export const COMPACT_LABEL = byKind(badgeCompactFor);
export const KIND_LABEL = byKind(badgeTextFor);
