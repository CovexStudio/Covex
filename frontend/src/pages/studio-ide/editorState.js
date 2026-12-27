import { EditorState, StateEffect } from '@codemirror/state';

// A cached EditorState owns its listeners too. On remount they still point
// to the old React refs, which can now target a completely different file.
// Reconfigure to retain history and selection but bind this editor's handlers.
export function reopenEditor(previous, doc, extensions) {
  if (!previous || previous.doc.toString() !== doc) return EditorState.create({doc,extensions});
  return previous.update({effects: StateEffect.reconfigure.of(extensions)}).state;
}
