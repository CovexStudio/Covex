// MultisigCosignPanel.jsx - the shared honest surface for collecting the m
// signatures of an m-of-n multisig spend (multi-party plan I2). Used by
// EnforcedDeploy (server-session spends) and Recover (fully offline assembly).
//
// Honesty contract (SSR-pinned by __tests__/MultisigCosignPanel.test.jsx):
//   - shows the EXACT signing parameters (sighash, destination, fee, lockTime,
//     sequence) so every co-signer signs identical parameters;
//   - true m-of-n progress, per-member seat status;
//   - the hard capability truths: no browser wallet extension can sign a covenant
//     spend today; the in-browser raw-key wallet is UNENCRYPTED localStorage (weaker
//     custody than an extension); members hand over signatures, never keys;
//   - session context: the prepare-spend session is short-lived server memory.
//
// Purely presentational + controlled: all validation lives in
// lib/multiparty/multisigSpend.js (collectQuorum), all state in the parent.

import { Users, AlertTriangle, ShieldCheck } from '../lib/routeIcons.js';

const short = (x) => `${String(x).slice(0, 12)}…`;

export default function MultisigCosignPanel({
  required,
  total,
  members = [],
  signedXonlys = [],
  sighashHex,
  lockTime = 0,
  sequence = 0,
  destination,
  feeSompi,
  cosigText = '',
  onCosigText,
  onSubmit,
  busy = false,
  errors = [],
  context = 'session',
  // I8: the portable signing request (JSON) generated from the SAME verified
  // parameters shown above. Optional and additive - without it the I2 surface
  // is byte-identical.
  signingRequestJson = null,
}) {
  const signed = new Set((signedXonlys || []).map((x) => String(x).toLowerCase()));
  const signedCount = members.filter((m) => signed.has(String(m).toLowerCase())).length;
  const stillNeeded = Math.max(0, (required || 0) - signedCount);

  return (
    <div className="glass-panel p-5 space-y-4">
      <div className="flex items-center gap-2">
        <Users size={15} className="text-kaspa-green" />
        <span className="text-sm font-bold text-white light:text-slate-900">
          Collect member signatures - {required} of {total}
        </span>
      </div>

      <p className="text-[12px] text-gray-300 light:text-slate-700 leading-relaxed">
        Any {required} of the {total} committed member keys can spend this covenant (enforced by the
        on-chain script, not by Covex). {signedCount} valid signature{signedCount === 1 ? '' : 's'} so far
        {stillNeeded > 0 ? <>, <span className="font-semibold text-amber-300 light:text-amber-700">{stillNeeded} more needed</span></> : <>, <span className="font-semibold text-kaspa-green">quorum met</span></>}.
      </p>

      {/* The exact signing parameters. */}
      <div className="rounded-xl border border-white/10 light:border-slate-200 bg-black/25 light:bg-slate-50 p-3 space-y-2">
        <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600">
          Sighash - the BIP340 message each co-signer signs
        </div>
        <div className="text-[11px] font-mono text-kaspa-green break-all">{sighashHex}</div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-3 gap-y-1 text-[11px] text-gray-400 light:text-slate-600">
          <span className="col-span-2 break-all">destination: <span className="font-mono text-gray-200 light:text-slate-800">{destination}</span></span>
          <span className="break-all">fee (sompi): <span className="font-mono text-gray-200 light:text-slate-800">{String(feeSompi)}</span></span>
          {/* break-all like its destination sibling: a DAA-scale lockTime plus a sequence in one
              cell overflows the grid column on a phone and the numbers run off the card. */}
          <span className="break-all">lockTime: <span className="font-mono text-gray-200 light:text-slate-800">{String(lockTime)}</span>, sequence: <span className="font-mono text-gray-200 light:text-slate-800">{String(sequence)}</span></span>
        </div>
        <p className="text-[11px] text-gray-400 light:text-slate-600 leading-snug">
          Every co-signer must sign this exact sighash - identical parameters for every seat. The sighash
          already commits the destination, amount, lock time and sequence shown above, so a signature made
          over anything else does not verify and is refused in this browser before submit.
        </p>
      </div>

      {/* Per-member seat status. */}
      <div className="space-y-1">
        {members.map((m, i) => {
          const done = signed.has(String(m).toLowerCase());
          return (
            <div key={m} className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-mono text-gray-400 light:text-slate-500 truncate">member {i + 1}, {short(m)}</span>
              {done ? (
                <span className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border border-kaspa-green/40 bg-kaspa-green/10 text-kaspa-green text-[10px] font-bold uppercase">
                  <ShieldCheck size={10} /> signed
                </span>
              ) : (
                <span className="shrink-0 px-1.5 py-0.5 rounded-full border border-white/15 bg-white/[0.04] text-gray-400 light:border-slate-300 light:bg-slate-100 light:text-slate-600 text-[10px] font-bold uppercase">
                  needed
                </span>
              )}
            </div>
          );
        })}
      </div>

      {/* I8: the portable signing request. Everything a remote co-signer's browser
          needs to independently reconstruct and verify this spend before signing -
          redeem script, tx parameters, claimed sighash, member set, quorum, content
          hash - generated from the SAME locally verified parameters shown above. */}
      {signingRequestJson && (
        <div>
          <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600 mb-1">
            Portable signing request - send this to each co-signer
          </div>
          <textarea
            readOnly
            value={signingRequestJson}
            className="w-full h-24 font-mono text-[10.5px] bg-black/40 border border-white/10 rounded-xl p-2 text-gray-300 resize-y light:bg-white light:border-slate-200 light:text-slate-700"
          />
          <p className="mt-1 text-[11px] text-gray-500 light:text-slate-500 leading-snug">
            Each co-signer pastes it into the Recover page&apos;s <span className="font-semibold text-gray-300 light:text-slate-700">Co-sign a spend request</span> panel,
            where it is independently verified in their own browser - the redeem script, destination, amounts and
            sighash are all recomputed and cross-checked there before their key ever signs (no blind signing).
            They send back the signed response it produces; paste those responses below.
          </p>
        </div>
      )}

      <div>
        <textarea
          value={cosigText}
          onChange={onCosigText ? (e) => onCosigText(e.target.value) : undefined}
          readOnly={!onCosigText}
          placeholder={'one per line: <member_xonly>:<signature_hex>' + (signingRequestJson ? ' - or a signed-response JSON line' : '')}
          className="w-full h-20 font-mono text-[11px] bg-black/40 border border-white/10 rounded-xl p-2 text-white resize-y light:bg-white light:border-slate-200 light:text-slate-900"
        />
        <p className="mt-1 text-[11px] text-gray-500 light:text-slate-500 leading-snug">
          Each line is verified here - the key must be a committed member and the signature must verify
          over the sighash above. Ask members for their signature over this sighash, never their private key.
          {signingRequestJson ? ' Signed-response JSON lines from the co-sign tool are accepted alongside plain lines, and a response signed over different parameters is refused.' : ''}
        </p>
      </div>

      {errors.length > 0 && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/[0.06] p-2.5 space-y-1">
          {errors.map((e, i) => (
            <p key={i} className="text-[11px] text-red-300 leading-snug">{e}</p>
          ))}
        </div>
      )}

      {/* Hard capability + custody truths. */}
      <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2">
        <AlertTriangle size={14} className="text-amber-400 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="text-[11px] text-amber-200 light:text-amber-700 leading-snug">
            No browser wallet extension can sign a covenant spend today (their signMessage is the wrong
            hash domain). Each member signs in the cold-recovery tool. This page collects signatures, never a private key.
          </p>
          {context === 'session' ? (
            <p className="text-[11px] text-amber-200 light:text-amber-700 leading-snug">
              This signing session is short-lived server memory (about 10 minutes) and does not survive a
              server restart. Collect the signatures promptly; if it expires, prepare the spend again - the
              parameters are re-verified locally on every attempt.
            </p>
          ) : (
            <p className="text-[11px] text-amber-200 light:text-amber-700 leading-snug">
              The spend is assembled and signed entirely in this browser - no server session is involved,
              so take the time you need to gather the signatures.
            </p>
          )}
        </div>
      </div>

      {onSubmit && (
        <button
          onClick={onSubmit}
          disabled={busy || stillNeeded > 0}
          className="text-xs font-semibold px-4 py-2 rounded-xl bg-kaspa-green/15 border border-kaspa-green/40 text-kaspa-green hover:bg-kaspa-green/25 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >Submit spend with {required} signatures</button>
      )}
    </div>
  );
}
