import { isGenericExploreTitle } from './eventOrder.js';

// Owner 2026-11-23: Explore shows only useful events the Kaspa community will
// use. Test and debug covenants never appear in the default feed. They stay
// reachable by their own covenant id URL and by search.
const TEST_TITLE = /^(test|tests|testing|tester|debug|tmp|temp|scratch|dummy|asdf|foo|foobar)(?:[\s_-]*(?:covenant|page|site|lock|coin|run|v?\d+))*$/i;
const TEST_DESCRIPTION = /^(it'?s\s+)?(just\s+)?(a|an)\s+test\b|^test(ing)?\s+(only|covenant|page|site|lock)\b/i;

export function isTestTitle(name) {
  return TEST_TITLE.test(String(name || '').trim());
}

export function isTestDescription(text) {
  return TEST_DESCRIPTION.test(String(text || '').trim());
}

/**
 * True when a row is noise for the public Explore feed:
 * - a title or page text that says it is a test or debug run, or
 * - an auto-named covenant (for example "P2sh Silverscript") with no published page.
 * A covenant with a real name or a published page is kept.
 */
export function isExploreNoise({ name = '', hasPage = false, description = '' } = {}) {
  if (isTestTitle(name)) return true;
  if (isTestDescription(description)) return true;
  if (!hasPage && isGenericExploreTitle(name)) return true;
  return false;
}
