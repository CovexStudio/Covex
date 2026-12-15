// Extra locks a publisher attached to one site. Stored on the existing theme
// object so publish does not need a new backend field. The page covenant stays
// the one in the URL. These are additional compiled covenants, not new opcodes.

export function linkedCovenantIds(theme, selfId) {
  const raw = theme && theme.linked_covenants;
  const list = Array.isArray(raw) ? raw : String(raw || '').split(/[\s,]+/);
  const self = String(selfId || '').split(':')[0].toLowerCase();
  const out = [];
  for (const item of list) {
    const id = String(item || '').split(':')[0].toLowerCase().replace(/[^0-9a-f]/g, '');
    if (id.length !== 64 || id === self || out.includes(id)) continue;
    out.push(id);
    if (out.length === 8) break;
  }
  return out;
}

export function linkedCovenantText(theme) {
  return linkedCovenantIds(theme).join('\n');
}
