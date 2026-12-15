import { useState } from 'react';
import { copyToClipboard, COPY_DWELL_MS } from '../lib/copy.js';
import { UNSIGNED_LOOP_NOTE, WITNESS_LIST_NOTE, fundAmountLine, sompiKasLabel, unsignedPlan } from '../lib/unsignedLoop.js';

function CopyLine({ label, value, attr }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="grid gap-1">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-white light:text-slate-900">{label}</span>
        <button
          type="button"
          className="rounded-lg border border-white/15 light:border-slate-300 px-2 py-1 text-[11px] font-semibold text-[#f7f8fa] light:text-slate-800"
          aria-label={`Copy ${label}`}
          onClick={() => {
            copyToClipboard(value).then((ok) => {
              if (!ok) return;
              setCopied(true);
              setTimeout(() => setCopied(false), COPY_DWELL_MS.inline);
            });
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p className="font-mono break-all" {...{ [attr]: true }}>{value}</p>
    </div>
  );
}

// Exact-sample notes. A row opens only after that compile. None of these fund or broadcast.
const P0_ROW_NOTES = Object.freeze({
  signature: 'One signature. The witness list is placeholders. The fund line is an intent. This plan does not sign and does not broadcast.',
  hashlock: 'Hashlock. The witness list is placeholders for the signature and the preimage. The fund line is an intent. This plan does not sign and does not broadcast.',
  timelock: 'Timelock. The witness list is a placeholder for the signature. The score stays in the script. The fund line is an intent. This plan does not sign and does not broadcast.',
  relative_timelock: 'Relative timelock. The witness list is a placeholder for the signature. The output age stays in the script. The fund line is an intent. This plan does not sign and does not broadcast.',
  htlc: 'HTLC. The witness list is placeholders for the claim signature, the preimage, and the refund signature. The score stays in the script. The fund line is an intent. This plan does not sign and does not broadcast.',
  channel: 'Channel. The witness list is placeholders for the two close signatures and the timeout signature. The score stays in the script. The fund line is an intent. This plan does not sign and does not broadcast.',
  deadman: 'Deadman. The witness list is placeholders for the owner signature and the heir signature. The score stays in the script. The fund line is an intent. This plan does not sign and does not broadcast.',
  binary_oracle_select: 'Binary select. The witness list is placeholders for the outcome signatures, the preimages, and the refund signature. The output age stays in the script. The fund line is an intent. This plan does not sign and does not broadcast.',
});

// Renders the unsigned plan for one compile result. This component does not fetch.
export default function UnsignedLoopPanel({ compile = null, blockedReason = '', ruleId = '' }) {
  const [amount, setAmount] = useState('');
  const plan = unsignedPlan({
    compile: blockedReason ? null : compile,
    amountSompi: amount,
    blockedReason,
  });
  const groups = [];
  for (const slot of plan.witness) {
    let group = groups.find((item) => item.entry === slot.entry);
    if (!group) {
      group = { entry: slot.entry, slots: [] };
      groups.push(group);
    }
    group.slots.push(slot);
  }
  const kasLabel = plan.fund.ok ? sompiKasLabel(plan.fund.amount_sompi) : '';
  return (
    <section
      aria-label="Unsigned plan"
      data-unsigned-plan={plan.ok ? 'open' : 'closed'}
      data-signed="false"
      data-broadcast="false"
      data-exec-verified="false"
      data-prepare-spend="false"
      data-submitted="false"
      data-p0-row={plan.ok && Object.prototype.hasOwnProperty.call(P0_ROW_NOTES, ruleId) ? ruleId : 'closed'}
      className="rounded-xl border border-white/[0.07] light:border-slate-200 bg-black/20 light:bg-slate-50 p-3"
    >
      <h5 className="text-[12px] font-bold uppercase tracking-wider text-[#49eacb]">Unsigned plan</h5>
      <p className="mt-2 text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-700">{UNSIGNED_LOOP_NOTE}</p>
      {!plan.ok ? (
        <p role="status" className="mt-2 text-[12px] leading-relaxed text-amber-200 light:text-amber-900" data-unsigned-reason="true">{plan.reason}</p>
      ) : (
        <div className="mt-3 grid gap-2 text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-700">
          <p data-plan-label="true">{plan.label}</p>
          {P0_ROW_NOTES[ruleId] ? (
            <p data-p0-note={ruleId}>{P0_ROW_NOTES[ruleId]}</p>
          ) : null}
          <CopyLine label="Redeem script" value={plan.redeem_hex} attr="data-redeem-hex" />
          {plan.address ? (
            <CopyLine label="P2SH address" value={plan.address} attr="data-plan-address" />
          ) : (
            <p data-plan-address="missing">{plan.address_note}</p>
          )}
          {plan.p2sh_script_hex ? (
            <CopyLine label="Lock script" value={plan.p2sh_script_hex} attr="data-plan-lock" />
          ) : (
            plan.lock_note ? <p data-plan-lock="missing">{plan.lock_note}</p> : null
          )}
          {groups.length > 0 ? (
            <div className="grid gap-2" data-witness-list="true">
              <p data-witness-list-note="true">{WITNESS_LIST_NOTE}</p>
              {groups.map((group) => (
                <div key={group.entry}>
                  <p className="font-semibold text-white light:text-slate-900">{`Entry ${group.entry}`}</p>
                  <ul className="mt-1 grid gap-1">
                    {group.slots.map((slot) => (
                      <li key={`${slot.entry}-${slot.index}`} data-witness-slot={`${slot.entry}.${slot.index}`}>
                        {`${slot.name} (${slot.type_name}). ${slot.text}`}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ) : null}
          {plan.witness_note ? <p data-witness-note="true">{plan.witness_note}</p> : null}
          <label className="block text-[12px] font-semibold text-white light:text-slate-900">
            Amount in sompi. Empty names no amount.
            <input
              aria-label="Fund amount in sompi"
              className="mt-1 w-full rounded-lg border border-white/10 light:border-slate-300 bg-black/30 light:bg-white px-2 py-1.5 font-mono text-[12px] text-[#f7f8fa] light:text-slate-900 placeholder:text-[#f7f8fa]/60 outline-none focus-visible:ring-2 focus-visible:ring-[#49EACB]"
              value={amount}
              inputMode="numeric"
              autoComplete="off"
              spellCheck={false}
              placeholder="sompi"
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
          <p data-fund-submitted="false" data-fund-ok={plan.fund.ok ? 'true' : 'false'}>
            {fundAmountLine(plan.fund, kasLabel)}
          </p>
          <p>{plan.spend.note}</p>
        </div>
      )}
    </section>
  );
}
