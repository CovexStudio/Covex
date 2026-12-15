// ComposerTreeCanvas.jsx - the recursive AND/OR tree canvas (plan I3).
//
// Renders the composition tree with add/remove/regroup controls. Every control
// is a real <button> (keyboard reachable, honest disabled states with the
// refusal reason in the aria-label); every leaf param is a labeled Input. The
// auto-inserted refund backstop renders visibly LOCKED (slate status chip +
// plain-language explanation) and simply has no remove control while a
// funds-gating condition remains - the lock itself is enforced again in
// composerTreeState.js, so the UI cannot be tricked past it.

import { LEAF_KINDS, MAX_DEPTH, depth } from '../../lib/composer/tree';
import {
  BACKSTOP_LOCK_REASON,
  isGroup,
  isBackstop,
  isBackstopLocked,
  canRemoveAt,
  canToggleOpAt,
  wrapAt,
} from './composerTreeState';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { badgeTextFor, badgeVariantFor } from '../../lib/enforcement-palette.js';
import { Input } from '../ui/Input';

// The composer's own tier keys, mapped onto the four canonical badge words in
// lib/enforcement-palette.js. The chip used to say "Oracle", a fifth word for the
// class every other surface calls resolver-attested.
const TIER_BADGE_VARIANT = { on_chain: badgeVariantFor('on-chain'), oracle_gated: badgeVariantFor('oracle-attested') };
const TIER_CHIP_TEXT = { on_chain: badgeTextFor('on-chain'), oracle_gated: badgeTextFor('oracle-attested') };
const TIER_HONEST_PHRASE = {
  on_chain: 'On-chain: Kaspa consensus enforces this condition once deployed.',
  oracle_gated:
    'Resolver-attested: an off-chain outcome input determines release. Inspect the exact emitted script to see whether it binds a configured signature, committed secret hash, or neither; the DAG does not decide the outcome.',
};

const PARAM_LABELS = {
  pubkey: 'public key (32-byte hex)',
  hash32: 'secret hash (32-byte hex)',
  lock_daa: 'unlock at DAA score',
  min_sequence: 'delay (DAA ticks)',
  pubkeys: 'public keys (comma separated)',
  required: 'required signatures',
  oracle: 'oracle id',
  winner: 'winning outcome',
};

const samePath = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fmtParam = (v) => (Array.isArray(v) ? v.join(',') : String(v ?? ''));

function RemoveButton({ ctx, path, label }) {
  const gate = canRemoveAt(ctx.root, path);
  if (!gate.ok) return null; // locked backstop: the chip + copy explain, no dead control
  return (
    <Button size="sm" variant="ghost" aria-label={`Remove ${label}`} onClick={() => ctx.onRemove(path)}>
      Remove
    </Button>
  );
}

function WrapButtons({ ctx, path, label }) {
  return ['and', 'or'].map((op) => {
    const opLabel = op === 'and' ? 'ALL of' : 'EITHER';
    const gate = wrapAt(ctx.root, path, op);
    return (
      <Button
        key={op}
        size="sm"
        variant="ghost"
        disabled={!gate.ok}
        aria-disabled={!gate.ok}
        aria-label={
          gate.ok
            ? `Wrap ${label} in an ${opLabel} group`
            : `Cannot wrap ${label} in an ${opLabel} group: ${gate.reason}`
        }
        onClick={() => ctx.onWrap(path, op)}
      >
        Group: {opLabel}
      </Button>
    );
  });
}

function LeafView({ node, path, ctx }) {
  const meta = LEAF_KINDS[node.kind] || null;
  const backstop = isBackstop(node);
  const locked = backstop && isBackstopLocked(ctx.root);
  const label = backstop ? 'refund backstop' : `${meta?.label ?? node.kind} condition`;
  const idBase = `composer-${path.join('-') || 'root'}`;
  return (
    <div
      data-node="leaf"
      data-kind={node.kind}
      data-role={node.role || 'primary'}
      className="rounded-xl border border-white/10 bg-white/[0.02] p-3 sm:p-4 light:border-slate-200 light:bg-white"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-white light:text-slate-900">
          {meta?.label ?? node.kind}
        </span>
        <Badge
          variant={TIER_BADGE_VARIANT[meta?.tier] ?? 'metadata'}
          dot
          className="text-[10px] uppercase tracking-wider"
          aria-label={TIER_HONEST_PHRASE[meta?.tier] ?? 'Metadata only: no enforcement.'}
        >
          {TIER_CHIP_TEXT[meta?.tier] ?? 'Metadata'}
        </Badge>
        {backstop && (
          <Badge
            variant="decorative"
            dot
            className="text-[10px] uppercase tracking-wider"
            aria-label={
              locked
                ? `Locked refund backstop. ${BACKSTOP_LOCK_REASON}`
                : 'Refund backstop. No condition currently depends on a secret or another party, so it can be removed.'
            }
          >
            {locked ? 'Locked backstop' : 'Backstop'}
          </Badge>
        )}
        <div className="ml-auto flex flex-wrap gap-1">
          {!backstop && <WrapButtons ctx={ctx} path={path} label={label} />}
          <RemoveButton ctx={ctx} path={path} label={label} />
        </div>
      </div>
      {backstop && (
        <p className="mt-2 body-xs text-slate-400 light:text-slate-500">
          Auto-added so the covenant always keeps a refund path you alone control: after the
          delay, your key can reclaim the funds. It unlocks for removal only when no condition
          depends on a secret, another party, or an oracle.
        </p>
      )}
      {meta?.tier === 'oracle_gated' && (
        <p className="mt-2 body-xs text-amber-200/80 light:text-amber-800">
          Off-chain outcome input. Inspect the exact emitted script for the bound key,
          committed hashes, and timeout path.
        </p>
      )}
      <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
        {(meta?.params || []).map((name) => (
          <div key={name}>
            <label htmlFor={`${idBase}-${name}`} className="label-xs text-slate-400 light:text-slate-500">
              {PARAM_LABELS[name] ?? name}
            </label>
            <Input
              id={`${idBase}-${name}`}
              value={fmtParam(node.params?.[name])}
              onChange={(e) => ctx.onParamChange(path, name, e.target.value)}
              className="mt-1 font-mono"
            />
          </div>
        ))}
      </div>
    </div>
  );
}

function GroupView({ node, path, ctx }) {
  const opLabel = node.node === 'and' ? 'ALL of' : 'EITHER';
  const otherLabel = node.node === 'and' ? 'EITHER' : 'ALL of';
  const toggleGate = canToggleOpAt(ctx.root, path);
  const isTarget = samePath(ctx.selectedPath ?? [], path);
  return (
    <div
      data-node="group"
      data-op={node.node}
      className="rounded-xl border border-white/10 bg-white/[0.02] p-3 sm:p-4 light:border-slate-200 light:bg-slate-50"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="label-xs text-slate-200 light:text-slate-700">{opLabel}</span>
        <span className="body-xs text-slate-500">
          {node.node === 'and' ? 'every condition must pass' : 'any one path can spend'}
        </span>
        <div className="ml-auto flex flex-wrap gap-1">
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={isTarget}
            aria-label={
              isTarget ? 'New blocks are added into this group' : 'Add new blocks into this group'
            }
            onClick={() => ctx.onSelectTarget(path)}
          >
            {isTarget ? 'Adding here' : 'Add here'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!toggleGate.ok}
            aria-disabled={!toggleGate.ok}
            aria-label={
              toggleGate.ok
                ? `Switch this group to ${otherLabel}`
                : `Cannot switch this group to ${otherLabel}: ${toggleGate.reason}`
            }
            onClick={() => ctx.onToggleOp(path)}
          >
            Switch to {otherLabel}
          </Button>
          {path.length > 0 && (
            <>
              <WrapButtons ctx={ctx} path={path} label={`this ${opLabel} group`} />
              <RemoveButton ctx={ctx} path={path} label={`this ${opLabel} group`} />
            </>
          )}
        </div>
      </div>
      <ul className="mt-3 space-y-3 list-none p-0 m-0">
        {(node.children || []).map((child, i) => (
          <li key={`${i}-${child.node}-${child.kind ?? child.node}`}>
            <NodeView node={child} path={[...path, i]} ctx={ctx} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function NodeView({ node, path, ctx }) {
  return isGroup(node) ? (
    <GroupView node={node} path={path} ctx={ctx} />
  ) : (
    <LeafView node={node} path={path} ctx={ctx} />
  );
}

export default function ComposerTreeCanvas({
  root,
  selectedPath,
  support,
  onSelectTarget,
  onToggleOp,
  onWrap,
  onRemove,
  onParamChange,
  onClear,
  onQuickAdd,
}) {
  const ctx = { root, selectedPath, onSelectTarget, onToggleOp, onWrap, onRemove, onParamChange };
  const firstKind = support?.deployEmittable?.[0] ?? null;
  const firstMeta = firstKind ? LEAF_KINDS[firstKind] : null;
  return (
    <section aria-label="Covenant tree" className="glass-panel rounded-2xl p-5 sm:p-6">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="h-section text-white light:text-slate-900">Covenant tree</h2>
        <span className="ml-auto label-xs text-slate-400 light:text-slate-500">
          Depth <span className="num">{root ? depth(root) : 0}</span> of{' '}
          <span className="num">{MAX_DEPTH}</span>
        </span>
        {root && (
          <Button
            size="sm"
            variant="ghost"
            aria-label="Start over: clear every condition"
            onClick={onClear}
          >
            Start over
          </Button>
        )}
      </div>
      {root ? (
        <div className="mt-4">
          <NodeView node={root} path={[]} ctx={ctx} />
        </div>
      ) : (
        <div className="mt-4 rounded-xl border border-dashed border-white/15 p-6 text-center light:border-slate-300">
          <p className="text-sm text-gray-400 light:text-slate-500">
            No conditions yet. Add blocks from the palette to shape who can spend, and when.
          </p>
          {firstMeta && (
            <Button
              size="sm"
              variant="outline"
              className="mt-4"
              aria-label={`Add ${firstMeta.label}`}
              onClick={() => onQuickAdd?.(firstKind)}
            >
              Add {firstMeta.label}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
