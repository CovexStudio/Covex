// Canvas outline for Studio. Layers are the same Puck content array the
// editor already stores. These helpers never invent blocks; they only
// reorder, copy, or drop what is already on the page.

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function pageOf(data) {
  const cur = data && typeof data === 'object' ? data : { content: [], root: { props: {} } };
  return {
    ...cur,
    content: Array.isArray(cur.content) ? cur.content.slice() : [],
    root: cur.root || { props: {} },
  };
}

function freshId(type) {
  const base = String(type || 'block');
  if (globalThis.crypto?.randomUUID) return `${base}-${globalThis.crypto.randomUUID()}`;
  return `${base}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function studioLayerLabel(block) {
  if (!block || typeof block !== 'object') return 'Block';
  const type = String(block.type || 'Block');
  const props = block.props && typeof block.props === 'object' ? block.props : {};
  const title = [props.title, props.heading, props.label, props.brand, props.eyebrow, props.name]
    .map((value) => String(value || '').trim())
    .find(Boolean);
  return title ? `${type}, ${title.slice(0, 48)}` : type;
}

export function moveStudioLayer(data, from, to) {
  const page = pageOf(data);
  const max = page.content.length;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0 || from >= max || to >= max || from === to) {
    return page;
  }
  const [row] = page.content.splice(from, 1);
  page.content.splice(to, 0, row);
  return page;
}

export function duplicateStudioLayer(data, index) {
  const page = pageOf(data);
  if (!Number.isInteger(index) || index < 0 || index >= page.content.length) return page;
  const source = page.content[index];
  const copy = clone(source);
  const type = String(copy?.type || 'block');
  copy.props = { ...(copy.props || {}), id: freshId(type) };
  page.content.splice(index + 1, 0, copy);
  return page;
}

export function removeStudioLayer(data, index) {
  const page = pageOf(data);
  if (!Number.isInteger(index) || index < 0 || index >= page.content.length) return page;
  page.content.splice(index, 1);
  return page;
}
