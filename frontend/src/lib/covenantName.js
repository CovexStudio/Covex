// covenantName - THE one function every surface uses to decide what a covenant is called.
//
// WHY THIS FILE EXISTS
// Three surfaces used to answer "what is this covenant called?" three different ways,
// on the same screenful:
//   - the explorer card read `paidMetadata?.name || c.name || typeLabel`
//   - the covenant page H1 read `c.name` unless it was in OPAQUE_TYPES
//   - the creator hero read the name out of the published page config
// So one covenant rendered as the machine id `timelock:112640000` in the H1 while the
// card that linked to it and the hero 500px below both said `Meridian Vesting Vault`.
// A product that cannot agree with itself about a name inside one viewport reads as
// three products stitched together. Every surface now calls covenantDisplayName().
//
// THE RULE, in order:
//   1. A human name the creator actually wrote (custom_ui_config.name) wins.
//   2. Otherwise a genuine `name` on the record wins, but ONLY when it is a human
//      name. The list serializer sets "name" to the covenant_type verbatim, so on the
//      dominant imported row `name` is literally the word `unknown`, and on a deploy
//      record it is a stem:parameter id like `timelock:112640000`. Neither is a name.
//   3. Otherwise the covenant gets a TYPED READABLE IDENTITY derived from what is
//      known: humanizeCovenantType(covenant_type). An undisclosed hashed script is a
//      `Script Commitment`, a 3-key multisig is a `3-Key Multisig`.
//
// THREE THINGS THIS FUNCTION MAY NEVER RETURN, and lib/__tests__/covenantName.test.js
// fails if any of them comes back:
//   - the word `unknown` (in any casing)
//   - a raw stem:parameter machine id
//   - an empty string
//
// A covenant with no name is a FACT, and the honest answer to it is a true type
// phrase, never a placeholder word and never a fabricated one.
//
// No em dashes anywhere in this module by design.

import { humanizeCovenantType, COVENANT_TYPE_LABEL, OPAQUE_TYPES } from './covenantType.js';

const clean = (v) => (typeof v === 'string' ? v.trim() : '');

/** A stem:parameter deploy-record id: `timelock:112640000`, `multisig:3`, `htlc:86400`.
 *  The parameter is deploy data (a DAA score, a key count, a sequence), so the whole
 *  token is a machine id and never a name. */
const STEM_PARAM_ID = /^[a-z][a-z0-9_-]*:[a-z0-9_-]+$/i;

/**
 * True when a string is a machine covenant-type id rather than something a human wrote.
 * Recognises the opaque ids, every key of the shared type table, and the stem:parameter
 * deploy forms.
 */
export function isMachineTypeId(value) {
  const s = clean(value).toLowerCase();
  if (!s) return true;
  if (OPAQUE_TYPES.has(s)) return true;
  if (COVENANT_TYPE_LABEL[s] !== undefined) return true;
  if (STEM_PARAM_ID.test(s)) return true;
  // Bare snake/kebab machine tokens the type table has not seen yet (`vault_v1`,
  // `ticket_v2`): no spaces, and a digit-suffixed or underscored shape. A real human
  // name for a covenant has a space or at least one capital letter the import cannot
  // have produced, so this stays conservative.
  if (!/\s/.test(s) && /[_-]/.test(s)) return true;
  return false;
}

/** The creator-supplied config object, whether the record carries it parsed or as JSON. */
export function creatorConfig(cov) {
  const meta = cov?.custom_ui_config;
  if (!meta) return null;
  if (typeof meta === 'object') return meta;
  if (typeof meta === 'string') {
    try {
      const parsed = JSON.parse(meta);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * The human name a person wrote for this covenant, or '' when nobody has.
 * This is the predicate a surface uses to decide whether it has a TITLE to render or
 * only a typed identity, so it must never fall through to the type.
 */
/** Coin cover, Cover stage, or root page title a creator published, or '' when the page has none.
 *  The recorded config name comes last, so a renamed page is not stuck on an earlier name. */
const PAGE_TITLE_BLOCKS = Object.freeze(['CoinCover', 'CoverStage']);

function usablePageTitle(value) {
  const title = clean(value);
  if (!title || title.includes('{{') || isMachineTypeId(title) || /^p2sh(\s|-)/i.test(title)) return '';
  return title;
}

export function pageTitleFromConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return '';
  const content = cfg.puck_data?.content;
  const cover = Array.isArray(content)
    ? content.find((block) => block && PAGE_TITLE_BLOCKS.includes(block.type))
    : null;
  return (
    usablePageTitle(cover?.props?.title)
    || usablePageTitle(cfg.puck_data?.root?.props?.title)
    || usablePageTitle(cfg.name)
  );
}

/** Merge a GET /terminal-config payload onto a covenant row so display name can read the page. */
export function withStudioPageConfig(cov, config) {
  if (!cov || typeof cov !== 'object') return cov;
  if (!config || typeof config !== 'object') return cov;
  const current = creatorConfig(cov) || {};
  return { ...cov, custom_ui_config: { ...current, ...config } };
}

function usableContractName(value) {
  const name = clean(value);
  if (!name || isMachineTypeId(name) || /^p2sh(\s|-)/i.test(name)) return '';
  return name;
}

function contractNameFromRecord(cov) {
  if (!cov || typeof cov !== 'object') return '';
  const cfg = creatorConfig(cov);
  const direct = usableContractName(cov.contract_name)
    || usableContractName(cfg?.contract_name)
    || usableContractName(cov.abi?.contract_name);
  if (direct) return direct;
  const contracts = cov.abi?.contracts;
  if (contracts && typeof contracts === 'object' && !Array.isArray(contracts)) {
    const keys = Object.keys(contracts);
    if (keys.length === 1) {
      const only = usableContractName(keys[0]);
      if (only) return only;
    }
  }
  return '';
}

export function humanCovenantName(cov) {
  const cfg = creatorConfig(cov);
  const fromPage = pageTitleFromConfig(cfg);
  if (fromPage) return fromPage;
  const fromConfig = clean(cfg?.name);
  if (fromConfig && !isMachineTypeId(fromConfig)) return fromConfig;
  const raw = clean(cov?.name);
  if (raw && raw.toLowerCase() !== clean(cov?.covenant_type).toLowerCase() && !isMachineTypeId(raw)) {
    return raw;
  }
  return contractNameFromRecord(cov);
}

/** True when a person named this covenant, so a surface may render a title. */
export const hasHumanName = (cov) => humanCovenantName(cov) !== '';

/**
 * THE display name. Every surface calls this: the explorer card, the covenant page H1,
 * the creator hero, the share/embed title, the Studio preview chrome.
 *
 * @param {object} cov covenant record from the API
 * @returns {string} a human name, or a typed readable identity. Never `unknown`,
 *                   never a raw stem:parameter id, never empty.
 */
export function covenantDisplayName(cov) {
  const human = humanCovenantName(cov);
  if (human) return human;
  const typed = clean(humanizeCovenantType(cov?.covenant_type));
  // humanizeCovenantType already maps every opaque id to 'Script Commitment' and
  // falls back to 'Covenant'; the guard below is the belt to that braces, so a future
  // table edit cannot leak a machine id into an H1. A SANCTIONED label from the shared
  // type table always passes: sanctioned labels such as Hashlock and Inscription
  // lowercase onto their own map keys, and isMachineTypeId alone was
  // sending those honest labels to the 'Covenant' fallback.
  if (!typed) return 'Covenant';
  if (Object.values(COVENANT_TYPE_LABEL).includes(typed)) return typed;
  if (isMachineTypeId(typed)) return 'Covenant';
  return typed;
}
