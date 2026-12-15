// ComposerWorkbench.jsx - the assembled composer surface (plan I3): palette on
// the wide phi track, tree canvas + live readout stacked on the narrow track.
//
// All state is local to this component (plain useState; no global stores, no
// persistence): the composition tree, the group new blocks are added into, and
// the last refusal notice. Every edit flows through the pure functions in
// composerTreeState.js, which enforce the backstop law and the engine depth
// cap; refusals surface in an aria-live status line instead of failing
// silently. The reading panel is recomputed from the tree via useMemo on every
// edit, so the description can never go stale. `initialRoot` exists as a test
// seam (SSR tests render known trees) and for nothing else.
//
// I4: the always-spendable verdict is derived the same never-stale way. The
// live nowDaa reading comes from useNowDaa() (polling the existing /api/status
// plumbing) and readValidation() recomputes via useMemo whenever EITHER the
// tree or the reading changes, so every edit and every refresh yields a fresh
// verdict; before the first reading arrives (including this SSR pass) the
// verdict is the fail-closed degraded state, never a guess.
//
// I5: the script preview follows the identical purity rule. readPreview()
// recomputes via useMemo from the tree AND the verdict, so artifacts exist
// only while the CURRENT tree passes the always-spendable check against a
// live reading; any edit, any refresh, any degraded reading immediately
// re-locks the preview. No cached bytes can outlive their inputs.

import { useMemo, useState } from 'react';
import { composerSupport } from '../../lib/composer/composerSupport';
import {
  addLeaf,
  removeAt,
  toggleOpAt,
  wrapAt,
  updateLeafParamAt,
  readComposition,
  nodeAt,
  isGroup,
} from './composerTreeState';
import { readValidation } from './composerValidation';
import { readPreview } from './composerPreview';
import useNowDaa from './useNowDaa';
import ComposerPalette from './ComposerPalette';
import ComposerTreeCanvas from './ComposerTreeCanvas';
import ComposerReadout from './ComposerReadout';
import ComposerScriptPreview from './ComposerScriptPreview';

export default function ComposerWorkbench({ initialRoot = null }) {
  const [root, setRoot] = useState(initialRoot);
  const [selectedPath, setSelectedPath] = useState(null); // null = the root group
  const [notice, setNotice] = useState('');
  const support = composerSupport();
  const daaReading = useNowDaa();
  const reading = useMemo(() => readComposition(root), [root]);
  const validation = useMemo(() => readValidation(root, daaReading), [root, daaReading]);
  const preview = useMemo(() => readPreview(root, validation), [root, validation]);

  // Apply a pure edit result: on success adopt the new tree (and drop a
  // selection that no longer points at a group); on refusal announce the
  // honest reason without touching the tree.
  const apply = (res) => {
    if (res.ok) {
      setRoot(res.root);
      setNotice('');
      setSelectedPath((p) => (p && isGroup(nodeAt(res.root, p)) ? p : null));
    } else {
      setNotice(res.reason || 'That change is not possible.');
    }
  };

  const handleAdd = (kind) => apply(addLeaf(root, kind, selectedPath));

  return (
    <div className="golden-grid mt-8">
      <ComposerPalette support={support} onAdd={handleAdd} />
      <div className="golden-stack">
        <p
          role="status"
          aria-live="polite"
          className={
            notice
              ? 'rounded-xl border border-white/15 bg-white/[0.04] px-4 py-2 body-sm text-slate-200 light:border-slate-300 light:bg-slate-100 light:text-slate-700'
              : 'sr-only'
          }
        >
          {notice}
        </p>
        <ComposerTreeCanvas
          root={root}
          selectedPath={selectedPath}
          support={support}
          onSelectTarget={(path) => setSelectedPath(path && path.length > 0 ? path : null)}
          onToggleOp={(path) => apply(toggleOpAt(root, path))}
          onWrap={(path, op) => apply(wrapAt(root, path, op))}
          onRemove={(path) => apply(removeAt(root, path))}
          onParamChange={(path, name, value) => apply(updateLeafParamAt(root, path, name, value))}
          onClear={() => apply(removeAt(root, []))}
          onQuickAdd={handleAdd}
        />
        <ComposerReadout reading={reading} validation={validation} />
        <ComposerScriptPreview preview={preview} />
      </div>
    </div>
  );
}
