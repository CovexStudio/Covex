/* eslint-disable react-refresh/only-export-components -- this module intentionally co-exports its component(s) with related constants/hooks/helpers (e.g. a Provider plus its useX hook). That only affects dev Fast Refresh granularity, never the production build or tests; splitting these into separate files is not warranted here. */
import { useEffect, useMemo, useState } from 'react';
import { GitBranch, Clock, KeyRound, Hash, ShieldAlert, FileDown } from '../lib/routeIcons.js';
import { apiUrl } from '../lib/apiBase';
import registry from '../../../shared/covenant-actions/registry.json';

/**
 * CovenantActionPanel - the Write tab the decompiler was built to feed (Atlas phase 3).
 *
 * THE RENDERABLE RULE (recorded in phase 1, enforced by scripts/check-action-descriptors.mjs,
 * bound here): interactive controls exist ONLY for a decode that is matched AND re-emit
 * VERIFIED, whose commitment (when checked) matches, and whose kind has a curated action
 * descriptor. Anything less renders NOTHING - not a downgraded panel, nothing. Wrapper-only
 * records never decode, so the tier C fact sheet keeps its two deliberate absences
 * (no invented form, no embedded payment destination; see backend/src/ui_generator.rs).
 *
 * Honesty constraints bound into this component (each pinned by a test):
 * - Conditions come from the DECODED branches. Enforcement reality is NEVER read or
 *   rendered here; the existing banner pipeline owns it.
 * - A wallet-styled spend button exists ONLY when BOTH are true: the kind is on the
 *   explicit spend pin below AND the host page wired a real intent consumer (onIntent).
 *   Without a wired consumer the same action is honestly a PREVIEW, and the intent it
 *   produces says spend_path preview, never wallet. The hostile-critic review of this
 *   phase found the first draft claiming a wallet flow that was not wired; this split is
 *   the fix, and the spend-pin test keeps it a conscious decision.
 * - The DAA gate FAILS CLOSED on the wallet path: the spend button arms only when the
 *   node read is healthy, the lock param decoded, and the score reached. A failed fetch,
 *   a stalled node, or a missing param disables it. Previews are not spends and are
 *   never DAA-blocked; the precondition row still tells the truth about state.
 * - simulatable:false renders inert. The note names the construction pin and
 *   does not deny an opcode the Atlas marks executable.
 * - No descriptor string is ever rendered as a payment destination.
 */

// The decompiler roster, quoted so the generated Atlas can verify panel wiring per kind
// (its panel_wired column scans this file for each kind id). Pinned to the descriptor
// registry keys by CovenantActionPanel.roster.test.jsx.
export const PANEL_KINDS = [
  'singlesig', 'hashlock', 'timelock', 'rcsv', 'htlc', 'channel', 'deadman',
  'oracle_escrow', 'binary_oracle_select', 'conditional_pool', 'oracle_escrow_refundable',
  'oracle_enforced_refundable', 'multisig', 'timedecay',
];

// The EXPLICIT spend pin: kinds whose actions may present a wallet-styled spend control
// when a host wires one. Deliberately a second list rather than a read of the deploy pin:
// widening the deploy pin must NOT silently widen spends. The roster test asserts this
// list maps INTO the deploy pin (spends never exceed deploys) AND pins its exact content,
// so any widening is a conscious edit here with its own red.
export const WALLET_SPEND_KINDS = [
  'singlesig', 'hashlock', 'timelock', 'rcsv', 'htlc', 'channel', 'deadman',
  'binary_oracle_select', 'multisig',
];

// Construction pin named on an inert control. Atlas engine.dependency names the
// execution oracle (kaspa-txscript 2.0.1). This string stays the crates.io crate.
// The roster test locks both. It is not a verdict against an opcode the Atlas marks executable.
export const ENGINE_PIN = 'kaspa-txscript 0.15.0';

// Decoder kind ids vs the deploy pin's vocabulary: the pin says relative_timelock where the
// decoder says rcsv. Used only by the roster test's subset assertion.
export const PIN_ALIAS = { rcsv: 'relative_timelock' };

/** The one renderable rule, exported so specs and future surfaces bind to the same truth. */
export function renderableActions(decoded, commitmentMatch) {
  if (!decoded || !decoded.matched || !decoded.verified) return null;
  if (commitmentMatch === false) return null;
  const base = String(decoded.kind || '').split(':')[0];
  if (!PANEL_KINDS.includes(base)) return null;
  const entry = registry[base];
  if (!entry) return null;
  return { base, entry };
}

const HEX_RE = /^[0-9a-fA-F]*$/;

function sigLineError(line) {
  if (!HEX_RE.test(line)) return 'hex only';
  if (line.length !== 128 && line.length !== 130) {
    return 'a schnorr signature is 64 bytes (128 hex chars), optionally with the sighash byte (130)';
  }
  return null;
}

/** Field-level validation. Variable-arity signature inputs take one signature per line and
 *  must supply exactly the count the DECODED int param states. */
function fieldError(input, value, requiredCount) {
  if (input.item === 'signature' && input.count_from_role) {
    const lines = String(value || '').split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return 'required';
    for (const l of lines) {
      const e = sigLineError(l);
      if (e) return e;
    }
    if (requiredCount !== null && lines.length !== requiredCount) {
      return `this action needs exactly ${requiredCount} signature(s), one per line, in key order`;
    }
    return null;
  }
  if (input.item === 'signature') {
    if (!value) return 'required';
    const e = sigLineError(value);
    return e;
  }
  if (input.item === 'preimage') {
    if (!value) return 'required';
    if (!HEX_RE.test(value)) return 'hex only';
    if (value.length === 0 || value.length % 2 !== 0) return 'whole bytes only (even hex length)';
    return null;
  }
  return null;
}

function paramValue(decoded, role) {
  const p = (decoded.params || []).find((x) => x.role === role);
  return p ? p.value : null;
}

function intParam(decoded, role) {
  const v = paramValue(decoded, role);
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function InputField({ input, decoded, value, onChange, walletWired, spendPinned, idx }) {
  if (input.item === 'branch_selector') {
    return (
      <div className="text-[11px] text-gray-500 light:text-slate-600">
        Branch selection is composed automatically from this action.
      </div>
    );
  }
  const Icon = input.item === 'preimage' ? Hash : KeyRound;
  const variable = input.item === 'signature' && !!input.count_from_role;
  const requiredCount = variable ? intParam(decoded, input.count_from_role) : null;
  const label = input.item === 'preimage'
    ? `preimage for ${input.against_role}`
    : variable
      ? `signatures (${requiredCount === null ? 'count unavailable' : `${requiredCount} required`}, one per line, in key order)`
      : `signature by ${input.against_role}`;
  if (input.item === 'signature' && walletWired) {
    return (
      <div className="flex items-center gap-2 text-[11.5px] text-gray-300 light:text-slate-600">
        <Icon size={12} className="text-kaspa-green shrink-0" />
        <span>{label}: produced in the signing flow this button opens; keys never leave your browser.</span>
      </div>
    );
  }
  if (input.item === 'preimage' && spendPinned) {
    return (
      <div className="flex items-center gap-2 text-[11.5px] text-gray-400 light:text-slate-600">
        <Icon size={12} className="shrink-0" />
        <span>{label}: entered in the signing flow this button opens; it never travels from this page.</span>
      </div>
    );
  }
  if (input.item === 'signature' && spendPinned) {
    // Pinned kind, but this surface wired no wallet flow: no field is invented and no
    // wallet is claimed. The preview leaves the signature to whatever flow spends.
    return (
      <div className="flex items-center gap-2 text-[11.5px] text-gray-400 light:text-slate-600">
        <Icon size={12} className="shrink-0" />
        <span>{label}: attached in the signing flow; not typed here.</span>
      </div>
    );
  }
  const err = fieldError(input, value || '', requiredCount);
  const shared = 'mt-1 w-full rounded-xl border border-white/[0.09] light:border-slate-300 bg-black/30 light:bg-white px-2.5 py-1.5 font-mono text-[12px] text-gray-100 light:text-slate-800 placeholder:text-gray-600';
  return (
    <label className="block">
      <span className="flex items-center gap-1.5 text-[11px] font-bold text-gray-300 light:text-slate-600">
        <Icon size={11} className="text-kaspa-green shrink-0" /> {label}
      </span>
      {variable ? (
        <textarea
          rows={Math.max(2, requiredCount || 2)}
          value={value || ''}
          onChange={(e) => onChange(e.target.value)}
          placeholder="one signature hex per line"
          data-testid={`action-input-${idx}`}
          className={shared}
        />
      ) : (
        <input
          type="text"
          value={value || ''}
          onChange={(e) => onChange(e.target.value.trim())}
          placeholder="hex"
          data-testid={`action-input-${idx}`}
          className={shared}
        />
      )}
      {value && err && (
        <span data-testid={`action-input-error-${idx}`} className="mt-1 block text-[10.5px] text-amber-300">
          {err}
        </span>
      )}
    </label>
  );
}

/** Read the chain tip DAA read-only, with node health. Unknown or unhealthy reads keep
 *  healthy=false so the wallet path fails closed. */
function useDaaScore(enabled) {
  const [state, setState] = useState({ daa: null, healthy: false });
  useEffect(() => {
    if (!enabled) return undefined;
    const ac = new AbortController();
    fetch(apiUrl('/status'), { signal: ac.signal })
      .then((r) => r.json())
      .then((j) => {
        const m = j && j.node_sync && j.node_sync.mainnet;
        if (m && typeof m.tip_daa === 'number') {
          setState({ daa: m.tip_daa, healthy: m.connected === true && m.stalled !== true });
        }
      })
      .catch(() => {});
    return () => ac.abort();
  }, [enabled]);
  return state;
}

function PreconditionRow({ pre, decoded, daaState }) {
  const bound = paramValue(decoded, pre.param_role);
  if (bound === null) {
    // A precondition whose parameter did not decode is an unknown, never a pass.
    return (
      <div className="flex items-center gap-1.5 text-[11px] text-amber-300" data-testid="pre-missing">
        <Clock size={11} />
        <span>The {pre.param_role} parameter is missing from this decode; the condition cannot be read.</span>
      </div>
    );
  }
  if (pre.check === 'daa_reached') {
    const lock = Number(bound);
    const known = daaState.daa !== null && daaState.healthy && Number.isFinite(lock);
    const met = known && daaState.daa >= lock;
    return (
      <div className="flex items-center gap-1.5 text-[11px]" data-testid="pre-daa">
        <Clock size={11} className={met ? 'text-kaspa-green' : 'text-amber-300'} />
        <span className={met ? 'text-kaspa-green' : 'text-amber-200'}>
          Requires chain DAA {bound}
          {known ? (met ? ` - reached (now ${daaState.daa})` : ` - not yet (now ${daaState.daa})`) : ' - current DAA unavailable'}
        </span>
      </div>
    );
  }
  if (pre.check === 'utxo_aged') {
    return (
      <div className="flex items-center gap-1.5 text-[11px] text-gray-400 light:text-slate-600" data-testid="pre-age">
        <Clock size={11} />
        <span>Requires the spent UTXO to have aged {bound}; checked against the actual UTXO at spend time.</span>
      </div>
    );
  }
  return null;
}

function ActionCard({ base, action, decoded, spendPinned, onIntent, daaState }) {
  const branch = (decoded.branches || []).find((b) => b.name === action.branch);
  const [values, setValues] = useState({});
  const [preview, setPreview] = useState(null);
  const walletWired = spendPinned && typeof onIntent === 'function';
  const typedInputs = useMemo(
    () => (action.inputs || []).filter(
      (i) => i.item !== 'branch_selector' && !(spendPinned && (i.item === 'signature' || i.item === 'preimage')),
    ),
    [action.inputs, spendPinned],
  );
  if (!branch) return null;

  if (!action.simulatable) {
    return (
      <div className="rounded-xl border border-white/[0.07] light:border-slate-200 bg-black/20 light:bg-slate-50 p-3" data-testid={`action-${action.branch}`}>
        <div className="text-[11px] font-bold uppercase tracking-wide text-gray-400">{action.branch}</div>
        <div className="mt-1 text-[11.5px] text-gray-400 light:text-slate-600">
          This action has no engine proof, so the control stays inert. Construction still uses {ENGINE_PIN}. Bytes the Atlas marks executable still run on Kaspa.
        </div>
      </div>
    );
  }

  const errors = typedInputs.map((i, idx) => fieldError(i, values[idx] || '', i.count_from_role ? intParam(decoded, i.count_from_role) : null));
  const incomplete = errors.some((e) => e !== null);

  // The wallet path fails CLOSED: it arms only when every daa precondition is readable,
  // the node read is healthy, and the score is reached. Previews are not spends and are
  // never blocked by chain state.
  const daaPres = (action.preconditions || []).filter((p) => p.check === 'daa_reached');
  const daaArmed = daaPres.every((p) => {
    const lock = Number(paramValue(decoded, p.param_role));
    return daaState.daa !== null && daaState.healthy && Number.isFinite(lock) && paramValue(decoded, p.param_role) !== null && daaState.daa >= lock;
  });

  const intent = () => ({
    kind: decoded.kind,
    base_kind: base,
    branch: action.branch,
    condition: branch.condition,
    witness_template: action.witness,
    effect: action.effect,
    inputs: typedInputs.map((i, idx) => {
      const raw = values[idx] || '';
      return i.count_from_role
        ? {
            item: i.item,
            against_role_format: i.against_role_format,
            count_from_role: i.count_from_role,
            values_hex: raw.split('\n').map((l) => l.trim()).filter(Boolean),
          }
        : { item: i.item, against_role: i.against_role, value_hex: raw };
    }),
    spend_path: walletWired ? 'recover-flow' : 'preview',
  });
  const fire = () => {
    const i = intent();
    if (walletWired) onIntent(i);
    else setPreview(JSON.stringify(i, null, 2));
  };

  return (
    <div className="rounded-xl border border-white/[0.07] light:border-slate-200 bg-black/20 light:bg-slate-50 p-3 space-y-2" data-testid={`action-${action.branch}`}>
      <div className="flex items-center gap-1.5">
        <GitBranch size={11} className="text-kaspa-green shrink-0" />
        <span className="text-[11px] font-bold uppercase tracking-wide text-kaspa-green">{action.branch}</span>
      </div>
      <div className="text-[12px] text-gray-300 light:text-slate-600 leading-snug">{branch.condition}</div>
      <div className="text-[11px] text-gray-500 light:text-slate-600">{action.effect}</div>
      {(action.preconditions || []).map((p, i) => (
        <PreconditionRow key={i} pre={p} decoded={decoded} daaState={daaState} />
      ))}
      {(action.inputs || []).map((inp, idx) => {
        const typedIdx = typedInputs.indexOf(inp);
        return (
          <InputField
            key={idx}
            input={inp}
            decoded={decoded}
            idx={typedIdx >= 0 ? typedIdx : idx}
            walletWired={walletWired}
            spendPinned={spendPinned}
            value={typedIdx >= 0 ? values[typedIdx] : ''}
            onChange={(v) => setValues((old) => ({ ...old, [typedIdx]: v }))}
          />
        );
      })}
      {walletWired ? (
        <button
          type="button"
          disabled={incomplete || !daaArmed}
          onClick={fire}
          data-testid={`action-go-${action.branch}`}
          className="mt-1 rounded-xl border border-kaspa-green/40 bg-kaspa-green/15 px-3 py-1.5 text-[11.5px] font-bold text-kaspa-green disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {action.branch}: continue to signing
        </button>
      ) : (
        <div className="space-y-1.5">
          <button
            type="button"
            disabled={incomplete}
            onClick={fire}
            data-testid={`action-export-${action.branch}`}
            className="mt-1 inline-flex items-center gap-1.5 rounded-xl border border-white/[0.12] light:border-slate-300 px-3 py-1.5 text-[11.5px] font-bold text-gray-200 light:text-slate-700 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <FileDown size={12} /> {spendPinned ? 'Preview spend intent' : 'Export spend intent'}
          </button>
          {!spendPinned && (
            <div className="flex items-start gap-1.5 text-[10.5px] text-amber-200/90" data-testid={`action-refusal-${action.branch}`}>
              <ShieldAlert size={11} className="mt-0.5 shrink-0" />
              <span>
                Live spends for this kind are not wired on the live network; the pinned list only
                widens through a human review. Build, preview and export stay available.
              </span>
            </div>
          )}
        </div>
      )}
      {preview && (
        <pre
          data-testid={`action-preview-${action.branch}`}
          className="mt-1 max-h-48 overflow-auto rounded-xl border border-white/[0.07] light:border-slate-200 bg-black/40 light:bg-slate-50 p-2 font-mono text-[10.5px] text-gray-300 light:text-slate-700 whitespace-pre-wrap break-all"
        >
          {preview}
        </pre>
      )}
    </div>
  );
}

export default function CovenantActionPanel({ decoded, commitmentMatch, onIntent }) {
  // An unrecognized redeem gets a report and no control. The simulation lives
  // in the backend and cannot authorize a spend or open a deploy.
  if (decoded && decoded.matched === false) {
    return (
      <div
        data-testid="unrecognized-sim-report"
        className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2 text-[12px] text-amber-100 light:text-amber-900 leading-snug"
      >
        This script does not match a known covenant kind. There is no spend control.
        A byte simulation is a report only. It does not authorize a spend and it does not open a deploy.
      </div>
    );
  }
  const renderable = renderableActions(decoded, commitmentMatch);
  const needsDaa = !!renderable
    && renderable.entry.actions.some((a) => (a.preconditions || []).some((p) => p.check === 'daa_reached'));
  const daaState = useDaaScore(needsDaa);
  if (!renderable) return null;
  const { base, entry } = renderable;
  const spendPinned = WALLET_SPEND_KINDS.includes(base);
  const rendered = entry.actions.filter((a) => (decoded.branches || []).some((b) => b.name === a.branch));

  return (
    <div className="space-y-2" data-testid="covenant-action-panel">
      <div className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-gray-400 light:text-slate-500">
        Actions ({rendered.length})
      </div>
      {rendered.map((a) => (
        <ActionCard
          key={a.branch}
          base={base}
          action={a}
          decoded={decoded}
          spendPinned={spendPinned}
          onIntent={onIntent}
          daaState={daaState}
        />
      ))}
    </div>
  );
}
