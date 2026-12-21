// Search a view of the existing stack. No changes to the board or its serialized order.
const normalize = text => String(text ?? '').normalize('NFC').toLowerCase();

export function layerRows(items, query) {
  const words = normalize(query).trim().split(/\s+/).filter(Boolean);
  return [...items].reverse().filter(item => {
    if (!words.length) return true;
    const type = item.type === 'rect' ? 'rectangle' : item.type;
    const text = item.type === 'text' ? item.text : '';
    const filename = item.src?.split('/').pop();
    const search = normalize([item.name, type, text, filename].join(' '));
    return words.every(word => search.includes(word));
  });
}

export function layerDestination(rows, id, key) {
  const index = rows.findIndex(item => item.id === id);
  if (index < 0) return;
  if (key === 'Home') return rows[0].id;
  if (key === 'End') return rows.at(-1).id;
  if (key === 'ArrowUp') return rows[Math.max(0, index - 1)].id;
  if (key === 'ArrowDown') return rows[Math.min(rows.length - 1, index + 1)].id;
}
