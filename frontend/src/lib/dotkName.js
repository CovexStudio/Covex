// Pure .k spelling rules, matching the dotk reader: trim, ASCII lowercase, one
// `.k` suffix. `.kas` is not a .k name. A failed spelling is explained. Nothing
// here asks the network or invents an address.

export const DOTK_NOT_A_NAME = 'That is not a .k name. A name is 1 to 32 letters, digits, or hyphens, and it cannot start or end with a hyphen.';
export const DOTK_BAD_PARENT = 'That is not a .k name. The parent under a label cannot be k, and it must be a name.';
export const DOTK_BAD_LABEL = 'That is not a .k name. Each part of the label is a name, none of them is k, and the label is at most 64 bytes.';

function asciiLowerTrim(raw) {
  return String(raw ?? '').trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
}

function validName(s) {
  if (!s || s.length > 32) return false;
  if (!/^[a-z0-9-]+$/.test(s)) return false;
  return !s.startsWith('-') && !s.endsWith('-');
}

function validLabel(label) {
  if (!label || label.length > 64) return false;
  return label.split('.').every((seg) => validName(seg) && seg !== 'k');
}

/**
 * Classify a search string as a .k name or subname.
 * Returns null when the string is not a .k attempt (including `.kas` and a bare `.k`).
 * Returns `{ ok:false, reason }` when it ends in `.k` but the spelling is refused.
 * Returns `{ ok:true, kind, parent, label, display }` when the spelling is a name.
 */
export function classifyDotk(raw) {
  const s = asciiLowerTrim(raw);
  if (!s.endsWith('.k') || s.length <= 2 || s.endsWith('.kas')) return null;
  const body = s.slice(0, -2);
  if (!body.includes('.')) {
    if (!validName(body)) return { ok: false, reason: DOTK_NOT_A_NAME };
    return { ok: true, kind: 'name', parent: body, label: null, display: `${body}.k` };
  }
  const at = body.lastIndexOf('.');
  const label = body.slice(0, at);
  const parent = body.slice(at + 1);
  if (!validName(parent) || parent === 'k') return { ok: false, reason: DOTK_BAD_PARENT };
  if (!validLabel(label)) return { ok: false, reason: DOTK_BAD_LABEL };
  return { ok: true, kind: 'subname', parent, label, display: `${label}.${parent}.k` };
}
