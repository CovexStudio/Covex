import { it, expect, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { history, undoDepth } from '@codemirror/commands';
import { reopenEditor } from '../editorState.js';

it('restores a file with its own history and the current editor’s listener after a tab change', () => {
  const prior = vi.fn(), current = vi.fn();
  const extensions = handler => [history(), EditorView.updateListener.of(handler)];
  const first = reopenEditor(null, 'a', extensions(prior));
  const edited = first.update({changes:{from:1,insert:'b'},selection:{anchor:2}}).state;
  const reopened = reopenEditor(edited, 'ab', extensions(current));
  expect(undoDepth(reopened)).toBe(1);
  expect(reopened.selection.main.head).toBe(2);
  expect(reopened.facet(EditorView.updateListener)).toEqual([current]);
  const changed = reopenEditor(edited, 'file replaced via canvas', extensions(current));
  expect(undoDepth(changed)).toBe(0);
  expect(changed.doc.toString()).toBe('file replaced via canvas');
});
