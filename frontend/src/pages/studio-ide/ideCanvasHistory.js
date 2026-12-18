// Only the affected board is stored. One pointer gesture is one edit. Use
// compact snapshots and a size ceiling for large text-heavy designs.
const MAX_STEPS = 100;
const MAX_CHARS = 4 * 1024 * 1024;
export const emptyHistory = () => ({ past: [], future: [] });
function append(stack, boardKey, board, selected) {
  const json = JSON.stringify(board);
  let length = json.length;
  let start = stack.length;
  while (start && stack.length - start < MAX_STEPS - 1) {
    length += stack[start - 1].json.length;
    if (length > MAX_CHARS) break;
    start--;
  }
  return [...stack.slice(start), { boardKey, json, selected }];
}

export function recordEdit(history, before, after, boardKey, selected) {
  const original = before.boards[boardKey];
  if (JSON.stringify(original) === JSON.stringify(after.boards[boardKey])) return history;
  return { past: append(history.past, boardKey, original, selected), future: [] };
}

export function replayEdit(history, doc, currentKey, selected, redo = false) {
  const from = redo ? 'future' : 'past', to = redo ? 'past' : 'future';
  const step = history[from].at(-1);
  if (!step) return null;
  const { boardKey } = step;
  const restored = JSON.parse(step.json);
  return {
    boardKey,
    doc: { ...doc, boards: { ...doc.boards, [boardKey]: restored } },
    selected: step.selected.filter((id) => restored.items.some((i) => i.id === id)),
    history: {
      [from]: history[from].slice(0, -1),
      [to]: append(history[to], boardKey, doc.boards[boardKey], currentKey === boardKey ? selected : []),
    },
  };
}
