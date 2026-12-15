import { describe, it, expect } from 'vitest';
import {
  LEAF_KINDS,
  MAX_DEPTH,
  MAX_BACKSTOP_HORIZON_DAA,
  either,
  leaf,
  leaves,
  depth,
  canonical,
} from '../../../lib/composer/tree';
import { describe as describeTree, enforcementLabel } from '../../../lib/composer/describe';
import { validateAlwaysSpendable } from '../../../lib/composer/validate';
import { composerSupport } from '../../../lib/composer/composerSupport';
import {
  BACKSTOP_DEFAULT_MIN_SEQUENCE,
  BACKSTOP_LOCK_REASON,
  BACKSTOP_EITHER_REASON,
  createBackstopLeaf,
  blankLeaf,
  nodeAt,
  hasGatingLeaf,
  hasBackstop,
  isBackstopLocked,
  addLeaf,
  canRemoveAt,
  removeAt,
  wrapAt,
  canToggleOpAt,
  toggleOpAt,
  updateLeafParamAt,
  readComposition,
} from '../composerTreeState';

// Pure edit-state logic for the composer page (plan I3). These tests are the
// gate for the backstop LAW at the UI-state level: the always-spendable refund
// branch is auto-inserted with the first funds-gating leaf and cannot be edited
// away while a gating leaf remains. The engine's validate.js stays the final
// authority; this layer must never be able to hand it a backstop-less gated tree.

const HEX = (two) => two.repeat(32);

const gatedTree = () => addLeaf(null, 'hashlock').root;

describe('composerTreeState: adding leaves', () => {
  it('adds the first condition as a bare root leaf with blank declared params', () => {
    const res = addLeaf(null, 'singlesig');
    expect(res.ok).toBe(true);
    expect(res.root.node).toBe('leaf');
    expect(res.root.kind).toBe('singlesig');
    expect(res.root.role).toBe('primary');
    expect(Object.keys(res.root.params)).toEqual(LEAF_KINDS.singlesig.params);
    expect(res.root.params.pubkey).toBe('');
  });

  it('auto-inserts the locked backstop the moment the first gating leaf lands', () => {
    const root = gatedTree();
    expect(root.node).toBe('or');
    expect(root.children).toHaveLength(2);
    expect(root.children[0].kind).toBe('hashlock');
    const bs = root.children[1];
    expect(bs.kind).toBe('rcsv');
    expect(bs.role).toBe('backstop');
    expect(bs.params.signer).toBe('deployer');
    expect(bs.params.min_sequence).toBe(BACKSTOP_DEFAULT_MIN_SEQUENCE);
    expect(BACKSTOP_DEFAULT_MIN_SEQUENCE).toBeGreaterThan(0);
    expect(BACKSTOP_DEFAULT_MIN_SEQUENCE).toBeLessThanOrEqual(MAX_BACKSTOP_HORIZON_DAA);
    expect(hasBackstop(root)).toBe(true);
    expect(isBackstopLocked(root)).toBe(true);
  });

  it('never duplicates the backstop and keeps it as the last root branch', () => {
    let root = gatedTree();
    root = addLeaf(root, 'hashlock').root;
    const backstops = leaves(root).filter((lf) => lf.role === 'backstop');
    expect(backstops).toHaveLength(1);
    const kids = root.children;
    expect(kids[kids.length - 1].role).toBe('backstop');
    expect(kids.filter((c) => c.kind === 'hashlock')).toHaveLength(2);
  });

  it('wraps a non-OR root in an EITHER group so the backstop is a real alternative path', () => {
    let root = addLeaf(null, 'singlesig').root;
    root = wrapAt(root, [], 'and').root;
    root = addLeaf(root, 'hashlock', []).root;
    expect(root.node).toBe('or');
    expect(root.children[0].node).toBe('and');
    expect(root.children[0].children.map((c) => c.kind)).toEqual(['singlesig', 'hashlock']);
    expect(root.children[1].role).toBe('backstop');
  });

  it('refuses every kind the capability facade says is not deploy-emittable (fail-closed)', () => {
    const support = composerSupport();
    const notAddable = [...support.satisfierOnly, ...support.modelOnly];
    expect(notAddable.length).toBeGreaterThan(0); // non-vacuous
    for (const kind of notAddable) {
      const res = addLeaf(null, kind);
      expect(res.ok, `${kind} must not be addable`).toBe(false);
      expect(res.reason).toBeTruthy();
      expect(res.root).toBe(null);
    }
  });

  it('accepts every kind the facade marks deploy-emittable', () => {
    const support = composerSupport();
    expect(support.deployEmittable.length).toBeGreaterThan(0);
    for (const kind of support.deployEmittable) {
      expect(addLeaf(null, kind).ok, `${kind} must be addable`).toBe(true);
    }
  });

  it('refuses unknown kinds outright', () => {
    const res = addLeaf(null, 'nonsense');
    expect(res.ok).toBe(false);
    expect(res.root).toBe(null);
  });

  it('refuses to add into a non-group target', () => {
    const root = addLeaf(null, 'singlesig').root;
    const res = addLeaf(root, 'singlesig', []);
    // root is a bare leaf: [] target is not a group, so the add must fall back
    // to the documented wrap-in-EITHER behavior, not fail. Explicit leaf paths fail.
    expect(res.ok).toBe(true);
    expect(res.root.node).toBe('or');
    const deeper = addLeaf(res.root, 'singlesig', [0]);
    expect(deeper.ok).toBe(false);
    expect(deeper.root).toBe(res.root);
  });
});

describe('composerTreeState: backstop lock semantics (plan I3 gate)', () => {
  it('the backstop leaf cannot be removed while a gating leaf remains', () => {
    const root = gatedTree();
    const gate = canRemoveAt(root, [1]);
    expect(gate.ok).toBe(false);
    expect(gate.reason).toBe(BACKSTOP_LOCK_REASON);
    const res = removeAt(root, [1]);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe(BACKSTOP_LOCK_REASON);
    expect(res.root).toBe(root); // blocked edits return the same tree
  });

  it('a subtree containing the backstop cannot be removed while gating remains outside it', () => {
    const root = gatedTree();
    const wrapped = wrapAt(root, [1], 'or').root; // backstop now inside a nested OR
    const res = removeAt(wrapped, [1]);
    expect(res.ok).toBe(false);
    expect(res.reason).toBe(BACKSTOP_LOCK_REASON);
  });

  it('the backstop unlocks once the last gating leaf is removed', () => {
    const root = gatedTree();
    const afterGate = removeAt(root, [0]); // removing the hashlock is always allowed
    expect(afterGate.ok).toBe(true);
    const r2 = afterGate.root;
    expect(hasGatingLeaf(r2)).toBe(false);
    expect(isBackstopLocked(r2)).toBe(false);
    const bsPath = r2.node === 'leaf' ? [] : [0];
    expect(canRemoveAt(r2, bsPath).ok).toBe(true);
    const cleared = removeAt(r2, bsPath);
    expect(cleared.ok).toBe(true);
    expect(cleared.root).toBe(null); // empty groups are pruned away
  });

  it('clearing the whole tree is allowed even while the backstop is locked', () => {
    const res = removeAt(gatedTree(), []);
    expect(res.ok).toBe(true);
    expect(res.root).toBe(null);
  });

  it('the group holding the backstop cannot flip to ALL-of while gated', () => {
    const root = gatedTree();
    const gate = canToggleOpAt(root, []);
    expect(gate.ok).toBe(false);
    expect(gate.reason).toBe(BACKSTOP_EITHER_REASON);
    const res = toggleOpAt(root, []);
    expect(res.ok).toBe(false);
    expect(res.root).toBe(root);
  });

  it('a group without the backstop toggles freely', () => {
    let root = addLeaf(null, 'singlesig').root;
    root = wrapAt(root, [], 'or').root;
    const res = toggleOpAt(root, []);
    expect(res.ok).toBe(true);
    expect(res.root.node).toBe('and');
    expect(toggleOpAt(res.root, []).root.node).toBe('or');
  });

  it('the backstop cannot be wrapped into an ALL-of group while gated', () => {
    const root = gatedTree();
    const res = wrapAt(root, [1], 'and');
    expect(res.ok).toBe(false);
    expect(res.reason).toBe(BACKSTOP_EITHER_REASON);
    // wrapping the gating leaf itself is fine
    expect(wrapAt(root, [0], 'and').ok).toBe(true);
  });

  it('createBackstopLeaf matches the plan shape: rcsv, deployer signer, backstop role', () => {
    const bs = createBackstopLeaf(HEX('ee'));
    expect(bs).toMatchObject({
      node: 'leaf',
      kind: 'rcsv',
      role: 'backstop',
      params: { min_sequence: BACKSTOP_DEFAULT_MIN_SEQUENCE, pubkey: HEX('ee'), signer: 'deployer' },
    });
  });
});

describe('composerTreeState: depth cap and regroup', () => {
  it('caps nesting at the engine MAX_DEPTH', () => {
    let root = addLeaf(null, 'singlesig').root;
    for (let i = 1; i < MAX_DEPTH; i += 1) {
      const res = wrapAt(root, [], 'or');
      expect(res.ok).toBe(true);
      root = res.root;
    }
    expect(depth(root)).toBe(MAX_DEPTH);
    expect(wrapAt(root, [], 'or').ok).toBe(false);
    const deepestLeafPath = Array.from({ length: MAX_DEPTH - 1 }, () => 0);
    const res = wrapAt(root, deepestLeafPath, 'or');
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(new RegExp(String(MAX_DEPTH)));
  });

  it('wrapping produces a single-child group ready to receive more blocks', () => {
    let root = addLeaf(null, 'singlesig').root;
    root = wrapAt(root, [], 'and').root;
    expect(root.node).toBe('and');
    expect(root.children).toHaveLength(1);
    const res = addLeaf(root, 'timelock', []);
    expect(res.ok).toBe(true);
    expect(res.root.children.map((c) => c.kind)).toEqual(['singlesig', 'timelock']);
  });
});

describe('composerTreeState: params', () => {
  it('updates a leaf param immutably', () => {
    const root = gatedTree();
    const res = updateLeafParamAt(root, [0], 'hash32', HEX('ab'));
    expect(res.ok).toBe(true);
    expect(nodeAt(res.root, [0]).params.hash32).toBe(HEX('ab'));
    expect(nodeAt(root, [0]).params.hash32).toBe(''); // original untouched
    expect(res.root).not.toBe(root);
    expect(nodeAt(res.root, [1])).toBe(nodeAt(root, [1])); // untouched branch shares identity
  });

  it('blankLeaf declares exactly the engine params for the kind', () => {
    for (const kind of Object.keys(LEAF_KINDS)) {
      expect(Object.keys(blankLeaf(kind).params)).toEqual(LEAF_KINDS[kind].params);
    }
  });
});

describe('composerTreeState: agreement with the engine law (non-vacuous)', () => {
  it('a filled-in gated tree built through the state layer passes validateAlwaysSpendable', () => {
    let root = gatedTree();
    expect(validateAlwaysSpendable(root, { nowDaa: 1000 }).ok).toBe(false); // blank params fail: gate can go red
    root = updateLeafParamAt(root, [0], 'hash32', HEX('ab')).root;
    root = updateLeafParamAt(root, [0], 'pubkey', HEX('cd')).root;
    root = updateLeafParamAt(root, [1], 'pubkey', HEX('ee')).root;
    const verdict = validateAlwaysSpendable(root, { nowDaa: 1000 });
    expect(verdict.errors).toEqual([]);
    expect(verdict.ok).toBe(true);
  });

  it('canonical identity changes when the tree changes', () => {
    const a = gatedTree();
    const b = addLeaf(a, 'singlesig').root;
    expect(canonical(a)).not.toBe(canonical(b));
  });
});

describe('composerTreeState: readComposition (live describe wiring)', () => {
  it('reports an honest empty state for a missing tree', () => {
    expect(readComposition(null)).toEqual({ state: 'empty' });
  });

  it('derives description, summary, tier and enforcement fresh from the tree', () => {
    const root = gatedTree();
    const reading = readComposition(root);
    expect(reading.state).toBe('ok');
    expect(reading.description).toBe(describeTree(root));
    expect(reading.description).toMatch(/either .*reveal the secret.*refund backstop/i);
    expect(reading.summary).toMatch(/2 conditions/);
    expect(reading.tier).toBe('on_chain');
    expect(reading.enforcement).toBe(enforcementLabel(root));
  });

  it('two different trees yield two different descriptions (no shared/stale text)', () => {
    const a = gatedTree();
    const b = addLeaf(a, 'singlesig').root;
    expect(readComposition(a).description).not.toBe(readComposition(b).description);
  });

  it('reports invalid, with no description at all, when describe throws', () => {
    const bomb = {
      node: 'leaf',
      kind: 'hashlock',
      role: 'primary',
      get params() {
        throw new Error('intentionally broken node');
      },
    };
    const reading = readComposition(bomb);
    expect(reading.state).toBe('invalid');
    expect(reading.error).toMatch(/intentionally broken/);
    expect(reading).not.toHaveProperty('description');
  });

  it('sanity: an ungated singlesig-plus-backstop tree reads as removable backstop', () => {
    const root = either(leaf('singlesig', { pubkey: HEX('aa') }), createBackstopLeaf(HEX('bb')));
    expect(hasGatingLeaf(root)).toBe(false);
    expect(isBackstopLocked(root)).toBe(false);
    expect(canRemoveAt(root, [1]).ok).toBe(true);
  });
});
