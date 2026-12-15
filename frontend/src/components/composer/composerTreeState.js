// composerTreeState.js - pure edit-state logic for the /composer page (plan I3).
//
// The page's tree edits all run through this module so the backstop LAW holds at
// the UI-state level, before validate.js ever runs: the moment a funds-gating
// leaf (secret / oracle / counterparty) enters the tree, a deployer-controlled
// rcsv refund backstop is auto-inserted as an EITHER sibling, and no edit can
// produce a tree that gates funds without a backstop. The engine
// (lib/composer/) stays the single authority for grammar, depth and honesty;
// this layer only sequences immutable edits and refuses the illegal ones with
// user-facing reasons. No UI, no network, no globals - plain data in, plain
// data out, so composerTreeState.test.js can drive every rule directly.
//
// Addability is double-gated: the palette consumes the capability facade
// (composerSupport.js) for what it OFFERS, and addLeaf() re-checks
// isDeployEmittable() here, so even a UI bug cannot slip a non-emittable kind
// (multisig, oracle) into a tree that users believe is deployable.

import { LEAF_KINDS, MAX_DEPTH, leaf, either, leaves, depth, compositionTier } from '../../lib/composer/tree';
import { describe, summarize, enforcementLabel } from '../../lib/composer/describe';
import { isDeployEmittable } from '../../lib/composer/composerSupport';

// 4320 DAA ticks is the engine's own canonical short refund delay (the value
// its probe params and composer tests use). Editable on the backstop card; the
// I4 validation gate enforces the positive / <= ~1 year horizon rules.
export const BACKSTOP_DEFAULT_MIN_SEQUENCE = 4320;

export const BACKSTOP_LOCK_REASON =
  'The refund backstop cannot be removed while any condition in the tree depends on a secret, another party, or an oracle.';
export const BACKSTOP_EITHER_REASON =
  'The refund backstop must stay on an EITHER path so you can always claim it on your own.';

const DEPTH_CAP_REASON = `Nesting is limited to ${MAX_DEPTH} levels.`;

export const isGroup = (n) => !!n && (n.node === 'and' || n.node === 'or');
export const isBackstop = (n) => !!n && n.node === 'leaf' && n.role === 'backstop';
export const hasGatingLeaf = (root) => leaves(root).some((lf) => !!LEAF_KINDS[lf.kind]?.gatesFunds);
export const hasBackstop = (root) => leaves(root).some((lf) => lf.role === 'backstop');
export const isBackstopLocked = (root) => hasBackstop(root) && hasGatingLeaf(root);

/** The plan's exact backstop shape: rcsv (relative delay), deployer-signed,
 * role 'backstop'. The pubkey stays a user-visible param; deploy wiring
 * prefills it from the connected wallet in a later iteration. */
export function createBackstopLeaf(pubkey = '') {
  return leaf('rcsv', { min_sequence: BACKSTOP_DEFAULT_MIN_SEQUENCE, pubkey, signer: 'deployer' }, 'backstop');
}

/** A fresh leaf with every ENGINE-declared param present but blank, so the
 * canvas renders one labeled input per required param. */
export function blankLeaf(kind) {
  const params = {};
  for (const name of LEAF_KINDS[kind]?.params || []) params[name] = '';
  return leaf(kind, params);
}

/** Node at a child-index path ([] = root). undefined when the path is stale. */
export function nodeAt(root, path = []) {
  let n = root;
  for (const i of path) {
    if (!isGroup(n)) return undefined;
    n = n.children?.[i];
  }
  return n ?? undefined;
}

function replaceAt(root, path, next) {
  if (path.length === 0) return next;
  const [i, ...rest] = path;
  const kids = [...(root.children || [])];
  kids[i] = replaceAt(kids[i], rest, next);
  return { ...root, children: kids };
}

// Groups emptied by a removal disappear; single-child groups are kept (they
// are legal to the engine and are the natural target of wrap-then-add).
function pruneEmptyGroups(n) {
  if (!n) return null;
  if (n.node === 'leaf') return n;
  const kids = (n.children || []).map(pruneEmptyGroups).filter(Boolean);
  if (kids.length === 0) return null;
  return { ...n, children: kids };
}

const ok = (root) => ({ ok: true, root });
const blocked = (root, reason) => ({ ok: false, root, reason });

// Append into a group, keeping an auto-inserted backstop visually last in its
// EITHER group so the refund path always reads as the final alternative.
function appendChild(group, child) {
  const kids = [...(group.children || [])];
  if (group.node === 'or' && isBackstop(kids[kids.length - 1])) kids.splice(kids.length - 1, 0, child);
  else kids.push(child);
  return { ...group, children: kids };
}

/** THE law, applied on every add: a tree that gates funds always carries the
 * backstop. Non-OR roots are wrapped in an EITHER group so the backstop is a
 * genuine alternative spend path, not a further condition. */
export function ensureBackstop(root) {
  if (!root || !hasGatingLeaf(root) || hasBackstop(root)) return root;
  const bs = createBackstopLeaf();
  return root.node === 'or' ? { ...root, children: [...root.children, bs] } : either(root, bs);
}

/**
 * Add a fresh leaf of `kind`. targetPath (a group) receives it; with no target
 * the root group receives it, and a bare-leaf root is wrapped in EITHER.
 * Fails closed for kinds the capability facade cannot deploy end-to-end.
 */
export function addLeaf(root, kind, targetPath = null) {
  const meta = LEAF_KINDS[kind];
  if (!meta) return blocked(root, `"${kind}" is not a condition the engine models.`);
  if (!isDeployEmittable(kind)) {
    return blocked(
      root,
      `"${meta.label}" cannot be added: the composer cannot emit deployable script bytes for it today.`,
    );
  }
  const fresh = blankLeaf(kind);
  let candidate;
  if (!root) {
    candidate = fresh;
  } else if (targetPath && targetPath.length > 0) {
    const target = nodeAt(root, targetPath);
    if (!isGroup(target)) return blocked(root, 'New conditions can only be added into a group.');
    candidate = replaceAt(root, targetPath, appendChild(target, fresh));
  } else if (isGroup(root)) {
    candidate = appendChild(root, fresh);
  } else {
    candidate = either(root, fresh);
  }
  candidate = ensureBackstop(candidate);
  if (depth(candidate) > MAX_DEPTH) return blocked(root, DEPTH_CAP_REASON);
  return ok(candidate);
}

function removedTree(root, path) {
  if (path.length === 0) return null;
  const removeChild = (n, p) => {
    const [i, ...rest] = p;
    const kids = [...(n.children || [])];
    if (rest.length === 0) kids.splice(i, 1);
    else kids[i] = removeChild(kids[i], rest);
    return { ...n, children: kids };
  };
  return pruneEmptyGroups(removeChild(root, path));
}

/** A removal is legal unless the RESULT would gate funds with no backstop -
 * the one invariant that makes the backstop undeletable while needed. */
export function canRemoveAt(root, path = []) {
  if (nodeAt(root, path) === undefined) return { ok: false, reason: 'Nothing to remove at this position.' };
  const candidate = removedTree(root, path);
  if (hasGatingLeaf(candidate) && !hasBackstop(candidate)) return { ok: false, reason: BACKSTOP_LOCK_REASON };
  return { ok: true };
}

export function removeAt(root, path = []) {
  const gate = canRemoveAt(root, path);
  if (!gate.ok) return blocked(root, gate.reason);
  return ok(removedTree(root, path));
}

/** Wrap the node at path in a fresh single-child group (the regroup gesture).
 * The locked backstop can never be pulled under an ALL-of group: that would
 * quietly turn the always-claimable refund path into a further condition. */
export function wrapAt(root, path, op) {
  const target = nodeAt(root, path);
  if (target === undefined) return blocked(root, 'Nothing to group at this position.');
  if (op !== 'and' && op !== 'or') return blocked(root, 'Groups are either ALL of or EITHER.');
  if (op === 'and' && isBackstop(target) && isBackstopLocked(root)) return blocked(root, BACKSTOP_EITHER_REASON);
  const candidate = replaceAt(root, path, { node: op, children: [target] });
  if (depth(candidate) > MAX_DEPTH) return blocked(root, DEPTH_CAP_REASON);
  return ok(candidate);
}

export function canToggleOpAt(root, path = []) {
  const target = nodeAt(root, path);
  if (!isGroup(target)) return { ok: false, reason: 'Only a group can switch between ALL of and EITHER.' };
  const nextOp = target.node === 'and' ? 'or' : 'and';
  if (nextOp === 'and' && (target.children || []).some(isBackstop) && isBackstopLocked(root)) {
    return { ok: false, reason: BACKSTOP_EITHER_REASON };
  }
  return { ok: true };
}

export function toggleOpAt(root, path = []) {
  const gate = canToggleOpAt(root, path);
  if (!gate.ok) return blocked(root, gate.reason);
  const target = nodeAt(root, path);
  return ok(replaceAt(root, path, { ...target, node: target.node === 'and' ? 'or' : 'and' }));
}

export function updateLeafParamAt(root, path, name, value) {
  const target = nodeAt(root, path);
  if (!target || target.node !== 'leaf') return blocked(root, 'Only a condition carries parameters.');
  return ok(replaceAt(root, path, { ...target, params: { ...(target.params || {}), [name]: value } }));
}

/**
 * The live readout, derived FRESH from the tree on every call (never cached
 * across edits, so a stale description cannot exist). If the engine's
 * describe path throws on a malformed intermediate state, the answer is an
 * honest `invalid` record with the error - never a guess, never old text.
 */
export function readComposition(root) {
  if (!root) return { state: 'empty' };
  try {
    return {
      state: 'ok',
      description: describe(root),
      summary: summarize(root),
      tier: compositionTier(root),
      enforcement: enforcementLabel(root),
    };
  } catch (err) {
    return { state: 'invalid', error: String((err && err.message) || err) };
  }
}
