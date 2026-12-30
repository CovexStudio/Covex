// Public checks catch concrete endpoints and explicitly supplied synthetic
// exclusions. The local release scan separately covers all files, deleted
// lines, encoded data and the owner's external exclusion set.
const directCall = /\b(?:fetch|EventSource|WebSocket|sendBeacon|importScripts|axios\.(?:get|post))\s*\(\s*["'\x60]\s*(?:https?|wss?):\/\/[a-z0-9]/i;
const attachedSource = /\b(?:feed|issuer|attestor|oracle|provider|observation|external)(?:_?(?:endpoint|host|origin|url|server|base|api))?\s*["']?\s*[:=]\s*["'\x60]\s*(?:https?|wss?):\/\/[a-z0-9]/i;
const unescapeText = text => String(text).normalize('NFKC')
  .replace(/\\u\{([0-9a-f]{1,6})\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|%([0-9a-f]{2})/gi,
    (_, a, b, c, d) => String.fromCodePoint(Math.min(0x10ffff, parseInt(a || b || c || d, 16))))
  .replace(/\\\//g, '/').replace(/[\u200B-\u200F\uFEFF]/g, '').toLowerCase();

export function includesExcludedText(text, exclusions) {
  if (!Array.isArray(exclusions) || !exclusions.every(s => typeof s === 'string' && s.trim())) {
    throw new Error('Invalid local exclusion list.');
  }
  if (!exclusions.length) return false;
  const normalized = unescapeText(text);
  return exclusions.some(s => normalized.includes(unescapeText(s)));
}

export function hardcodedSource(text, exclusions = []) {
  const clean = unescapeText(text);
  return directCall.test(clean) || attachedSource.test(clean) || includesExcludedText(clean, exclusions);
}
