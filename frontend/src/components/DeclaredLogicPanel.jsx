import { useState } from 'react';
import { Code2, ShieldAlert } from '../lib/routeIcons.js';
import { deriveAbiPanel, DECLARED_LOGIC_WORDING } from '../lib/actions/deriveAbiPanel.js';

/**
 * DeclaredLogicPanel - tier B of the Atlas honesty model (phase 4).
 *
 * Renders the panel DERIVED from a compiled unit's own abi: entrypoint functions become
 * actions, typed arguments become validated fields, with zero hand-written descriptors.
 * Every surface here is DECLARED LOGIC and says so in the exact wording exported by the
 * derivation module: the payload is declared logic; what the chain enforces is the wrapper
 * commitment. No certainty vocabulary appears on any derived control (a strings-level test
 * pins this). An argument whose abi type this build does not speak renders as an inert
 * display naming the type - never a guessed field, never an active control.
 *
 * Firing a composable action produces a declared-call preview object; nothing here signs,
 * spends, or claims enforcement.
 */

const isSigType = (t) => /^sig$/i.test(String(t || ''));

function ArgField({ arg, value, onChange, idx }) {
  if (arg.field === null && isSigType(arg.type_name)) {
    return (
      <div className="text-[12px] text-[#f7f8fa] light:text-slate-700" data-testid={`declared-signed-arg-${arg.name}`}>
        <span className="font-bold">Signed by your wallet</span>
        <span className="text-[#c8c8cc]"> ({arg.name}). You approve it in your wallet when you send.</span>
      </div>
    );
  }
  if (arg.field === null) {
    return (
      <div className="flex items-start gap-1.5 text-[11px] text-amber-200/90" data-testid={`declared-inert-arg-${arg.name}`}>
        <ShieldAlert size={11} className="mt-0.5 shrink-0" />
        <span>
          Argument {arg.name} has abi type {arg.type_name}, which this build does not speak;
          the control stays inert rather than guessing a field.
        </span>
      </div>
    );
  }
  const shared = 'mt-1 w-full rounded-xl border border-white/[0.09] light:border-slate-300 bg-black/30 light:bg-white px-2.5 py-1.5 font-mono text-[12px] text-[#f7f8fa] light:text-slate-800 placeholder:text-[#f7f8fa]/60';
  return (
    <label className="block">
      <span className="text-[11px] font-bold text-[#f7f8fa] light:text-slate-600">
        {arg.name} <span className="font-mono uppercase text-[9.5px] text-[#f7f8fa]/70">{arg.type_name}</span>
      </span>
      {arg.field === 'checkbox' ? (
        <input
          type="checkbox"
          checked={value === 'true'}
          onChange={(e) => onChange(e.target.checked ? 'true' : 'false')}
          data-testid={`declared-arg-${idx}`}
          className="mt-1 block"
        />
      ) : (
        <input
          type={arg.field === 'number' ? 'number' : 'text'}
          value={value || ''}
          onChange={(e) => onChange(e.target.value.trim())}
          placeholder={arg.field === 'hex' ? 'hex' : '0'}
          data-testid={`declared-arg-${idx}`}
          className={shared}
        />
      )}
    </label>
  );
}

function DeclaredAction({ action }) {
  const [values, setValues] = useState({});
  const [preview, setPreview] = useState(null);
  const missing = action.args.some((a, i) => a.field !== null && a.field !== 'checkbox' && !(values[i] || '').length);
  return (
    <div className="rounded-xl border border-white/[0.07] light:border-slate-200 bg-black/20 light:bg-slate-50 p-3 space-y-2" data-testid={`declared-action-${action.name}`}>
      <div className="flex items-center gap-1.5">
        <Code2 size={11} className="text-sky-300 shrink-0" aria-hidden="true" />
        <span className="text-[11px] font-bold uppercase tracking-wide text-sky-300">declared: {action.name}</span>
      </div>
      {action.args.map((a, i) => (
        <ArgField key={i} arg={a} idx={i} value={values[i]} onChange={(v) => setValues((o) => ({ ...o, [i]: v }))} />
      ))}
      {action.composable ? (
        <button
          type="button"
          disabled={missing}
          onClick={() => setPreview(JSON.stringify({
            declared_call: action.name,
            args: action.args.map((a, i) => ({ name: a.name, type_name: a.type_name, value: values[i] || '' })),
            basis: 'declared logic only; the chain checks the wrapper commitment',
          }, null, 2))}
          data-testid={`declared-preview-${action.name}`}
          className="mt-1 rounded-xl border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-[11.5px] font-bold text-sky-300 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Preview declared call
        </button>
      ) : (
        action.args.every((a) => a.field !== null || isSigType(a.type_name)) ? (
          <div className="text-[12px] text-[#c8c8cc]" data-testid={`declared-signed-${action.name}`}>
            Signed by your wallet. Send it from the covenant's own interface once it is created.
          </div>
        ) : (
          <div className="text-[11px] text-amber-200/90" data-testid={`declared-inert-${action.name}`}>
            This action carries an argument type this build does not speak; it stays inert.
          </div>
        )
      )}
      {preview && (
        <pre
          data-testid={`declared-call-preview-${action.name}`}
          className="mt-1 max-h-40 overflow-auto rounded-xl border border-white/[0.07] light:border-slate-200 bg-black/40 light:bg-slate-50 p-2 font-mono text-[10.5px] text-[#f7f8fa] light:text-slate-700 whitespace-pre-wrap break-all"
        >
          {preview}
        </pre>
      )}
    </div>
  );
}

export default function DeclaredLogicPanel({ silvercDoc }) {
  const model = deriveAbiPanel(silvercDoc);
  if (!model || model.actions.length === 0) return null;
  return (
    <div className="space-y-2" data-testid="declared-logic-panel">
      <div className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-[#f7f8fa] light:text-slate-500">
        Declared actions ({model.actions.length})
      </div>
      <div className="text-[11px] text-[#f7f8fa] light:text-slate-600" data-testid="declared-logic-wording">
        {DECLARED_LOGIC_WORDING}
      </div>
      {model.state_layout && (
        <pre className="rounded-xl border border-white/[0.07] light:border-slate-200 bg-black/30 light:bg-slate-50 p-2 font-mono text-[10.5px] text-[#f7f8fa] light:text-slate-600 whitespace-pre-wrap break-all" data-testid="declared-state-layout">
          {JSON.stringify(model.state_layout, null, 2)}
        </pre>
      )}
      {model.actions.map((a) => (
        <DeclaredAction key={a.name} action={a} />
      ))}
    </div>
  );
}
