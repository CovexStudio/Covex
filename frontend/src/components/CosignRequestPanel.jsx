// CosignRequestPanel.jsx - the I8 co-signer verify-then-sign surface (multi-party
// plan I8: kill co-signer blind-signing).
//
// A REMOTE co-signer lands here with a portable signing-request container (JSON,
// copy-paste or file). This panel:
//   1. runs the FULL fail-closed verification (lib/multiparty/signingRequest.js
//      parseSigningRequest): version, content hash, quorum-vs-redeem-script,
//      network/destination, output = amount - fee, and the load-bearing check -
//      the claimed sighash MUST equal the one THIS browser recomputes from the
//      container's own tx parameters (the extracted, wasm-proven spendSighash
//      construction). A request that fails ANY layer renders a refusal and
//      NOTHING else - no value from a lying container ever reaches the screen
//      as if it were verified;
//   2. renders who-pays-what-where in plain language (KAS out, destination, fee,
//      quorum, network, outpoint) so the co-signer signs INFORMED;
//   3. only then lets them sign with their raw member key - schnorr BIP340 over
//      the verified sighash, the exact message the node checks (proven by
//      spendSighash.wasm.test.js). The key is used once, locally, and cleared;
//   4. emits a signed-response JSON line (signature only, bound to this request's
//      sighash + content hash) to send back to the coordinator, whose browser
//      re-verifies it again (collectQuorum).
//
// Honesty contract SSR-pinned by __tests__/CosignRequestPanel.test.jsx.

import { useState } from 'react';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { FileCheck2, ShieldCheck, AlertTriangle, KeyRound, Upload } from '../lib/routeIcons.js';
import {
  parseSigningRequest,
  describeSigningRequest,
  buildSignedResponse,
} from '../lib/multiparty/signingRequest';
import { requireAcceptance } from '../lib/legalGate';

const short = (x) => `${String(x).slice(0, 12)}…`;

// Pure verify step: returns { req, summary } or { error }. Never throws.
function verifyText(text) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  try {
    const req = parseSigningRequest(t);
    return { req, summary: describeSigningRequest(req) };
  } catch (e) {
    return { error: e && e.message ? e.message : String(e) };
  }
}

export default function CosignRequestPanel({ initialRequestText = '' }) {
  // Verified state is derived ONLY through verifyText (fail-closed). The initial
  // prop makes the verified/refused states SSR-testable and deep-prefillable.
  const [checked, setChecked] = useState(() => verifyText(initialRequestText));
  // FAIL-CLOSED DISPLAY: a request that failed verification is NOT echoed back -
  // not even in the paste box. A tampered container's destination/amounts must
  // never linger on screen where they could be eyeballed and half-believed.
  const [text, setText] = useState(() => {
    const c = verifyText(initialRequestText);
    return c && c.error ? '' : initialRequestText;
  });
  const [privKey, setPrivKey] = useState('');
  const [signErr, setSignErr] = useState(null);
  const [response, setResponse] = useState(null);

  const verify = (t) => {
    setSignErr(null);
    setResponse(null);
    const c = verifyText(t);
    setChecked(c);
    if (c && c.error) setText(''); // refused wholesale: nothing of it stays rendered
  };

  const onFile = (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => { const t = String(r.result || ''); setText(t); verify(t); };
    r.readAsText(f);
  };

  const sign = async () => {
    setSignErr(null);
    setResponse(null);
    // Action-triggered legal gate: co-signing a multiparty spend is a fresh
    // transactional decision. Declined = this sign attempt is refused; the key
    // input is untouched (no attempt happened, nothing was signed).
    if (!(await requireAcceptance())) {
      setSignErr('Signing needs the one-time acknowledgment of how Covex works.');
      return;
    }
    try {
      if (!checked || !checked.req) throw new Error('Verify a signing request first.');
      const k = String(privKey || '').trim().replace(/^0x/i, '');
      if (!/^[0-9a-fA-F]{64}$/.test(k)) throw new Error('Enter a 64-character hex private key (32 bytes).');
      const xonly = bytesToHex(schnorr.getPublicKey(k)).toLowerCase();
      // buildSignedResponse is fail-closed: non-member keys and signatures that
      // do not verify over the VERIFIED sighash are refused, never emitted.
      const line = buildSignedResponse({
        request: checked.req,
        xonly,
        sigHex: bytesToHex(schnorr.sign(checked.req.sighash_hex, k)),
      });
      setResponse(line);
    } catch (e) {
      setSignErr(e && e.message ? e.message : String(e));
    } finally {
      // The pasted key lives only inside this handler's scope + the input state,
      // which is wiped here regardless of outcome. Never transmitted, never persisted.
      setPrivKey('');
    }
  };

  const req = checked && checked.req ? checked.req : null;
  const sum = checked && checked.summary ? checked.summary : null;
  const isMainnetReq = req ? String(req.network).toLowerCase().startsWith('mainnet') : false;

  return (
    <div className="rounded-2xl border border-white/10 light:border-slate-200 bg-white/[0.02] light:bg-white p-4 space-y-4">
      <div className="flex items-center gap-2">
        <FileCheck2 size={15} className="text-kaspa-green" />
        <span className="text-sm font-bold text-white light:text-slate-900">Co-sign a spend request</span>
      </div>

      <p className="text-[12px] text-gray-300 light:text-slate-700 leading-relaxed">
        A coordinator sent you a signing request for an m-of-n multisig spend? Paste it here. The spend
        sighash is recomputed in this browser from the request&apos;s own transaction parameters. That is
        the same construction the Kaspa node checks. This page <span className="font-semibold text-white light:text-slate-900">refuses</span> any
        request whose integrity or sighash checks fail. You see exactly who pays what, where, before anything
        is signed: no blind signing.
      </p>

      <div>
        <div className="flex items-center justify-between mb-1 gap-2 flex-wrap">
          <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600">Signing request (JSON from your coordinator)</div>
          <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-kaspa-green cursor-pointer hover:text-kaspa-green/80">
            <Upload size={12} /> Load .json
            <input type="file" accept="application/json,.json" onChange={onFile} className="hidden" />
          </label>
        </div>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder='{"covex_signing_request": 1, ...}'
          rows={5}
          className="w-full rounded-xl border border-white/10 light:border-slate-300 bg-black/40 light:bg-slate-50 px-3 py-2 text-[11px] font-mono text-white light:text-slate-800 placeholder:text-gray-500 outline-none focus:border-kaspa-green/40 resize-y"
        />
        <button
          onClick={() => verify(text)}
          disabled={!String(text).trim()}
          className="mt-2 text-xs font-semibold px-4 py-2 rounded-xl bg-kaspa-green/15 border border-kaspa-green/40 text-kaspa-green hover:bg-kaspa-green/25 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
        >Verify this request</button>
      </div>

      {checked && checked.error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/[0.06] p-3 space-y-1.5">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-red-300">
            <AlertTriangle size={13} /> Refused - this request did not verify
          </div>
          <p className="text-[11.5px] text-red-300/90 leading-relaxed break-words">{checked.error}</p>
          <p className="text-[11px] text-red-300/70 leading-snug">
            Nothing from this request is shown or signable: a container that fails verification could be lying
            about the destination or amounts. Ask the coordinator to resend it.
          </p>
        </div>
      )}

      {req && sum && (
        <>
          <div className="rounded-xl border border-kaspa-green/25 bg-kaspa-green/[0.05] p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-kaspa-green">
              <ShieldCheck size={13} /> Verified in this browser - what you would be signing
            </div>
            <p className="text-[12px] text-gray-200 light:text-slate-700 leading-relaxed">
              This spend moves <span className="font-semibold text-white light:text-slate-900">{sum.amountKas} KAS</span> out
              of a <span className="font-semibold text-white light:text-slate-900">{sum.quorumText}</span> multisig covenant
              on <span className="font-mono">{sum.network}</span>. It pays{' '}
              <span className="font-semibold text-white light:text-slate-900">{sum.outputKas} KAS</span> to
            </p>
            <div className="text-[11px] font-mono text-gray-200 light:text-slate-800 break-all rounded-xl border border-white/10 light:border-slate-200 bg-black/25 light:bg-slate-50 px-2.5 py-1.5">{sum.destination}</div>
            <p className="text-[11px] text-gray-400 light:text-slate-600 leading-snug">
              plus a {sum.feeSompi}-sompi network fee - nothing else leaves the covenant. Spends outpoint{' '}
              <span className="font-mono break-all">{sum.outpointText}</span>, lockTime {sum.lockTime}, sequence {sum.sequence}.
            </p>
            <div className="pt-1">
              <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600 mb-1">
                Sighash - recomputed here from the parameters above; it matches the request&apos;s claim
              </div>
              <div className="text-[11px] font-mono text-kaspa-green break-all">{sum.sighashHex}</div>
            </div>
            <div className="space-y-1 pt-1">
              {sum.members.map((m, i) => (
                <div key={m} className="text-[11px] font-mono text-gray-400 light:text-slate-500">member {i + 1}, {short(m)}</div>
              ))}
            </div>
            <p className="text-[11px] text-amber-300/90 light:text-amber-700 leading-snug">
              A verified request can still be a DIFFERENT spend than your coordinator intended if it was swapped
              wholesale in transit. Compare the sighash above with the coordinator over a second channel
              (call, chat) before signing.
            </p>
            {isMainnetReq && (
              <div className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-2.5 py-2">
                <AlertTriangle size={13} className="text-red-400 shrink-0 mt-0.5" />
                <p className="text-[11px] text-red-300 leading-snug">
                  This request spends real KAS. Read every line above before signing, and prefer an
                  air-gapped machine (the offline cold-recovery tool) for meaningful amounts.
                </p>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-white light:text-slate-900">
              <KeyRound size={13} className="text-kaspa-green" /> Sign your member seat
            </div>
            <input
              type="password"
              aria-label="Your member private key (64 hex)"
              value={privKey}
              onChange={(e) => setPrivKey(e.target.value)}
              placeholder="64 hex characters (32 bytes) - your member key"
              autoComplete="off" spellCheck={false}
              className="w-full rounded-xl border border-amber-500/30 bg-black/40 light:bg-amber-50 px-3 py-2 text-[12px] font-mono text-white light:text-slate-800 placeholder:text-gray-500 outline-none focus:border-amber-400/60"
            />
            <p className="text-[11px] text-amber-300/90 light:text-amber-700 leading-snug flex items-start gap-1.5">
              <AlertTriangle size={12} className="shrink-0 mt-0.5" />
              Used only to sign this verified sighash locally in this tab - never transmitted, never persisted,
              and cleared after signing. No browser wallet extension can sign a covenant spend today (wrong hash
              domain), which is why this raw-key step exists.
            </p>
            <button
              onClick={sign}
              disabled={!privKey.trim()}
              className="text-xs font-semibold px-4 py-2 rounded-xl bg-kaspa-green/15 border border-kaspa-green/40 text-kaspa-green hover:bg-kaspa-green/25 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >Verify my seat &amp; sign</button>
            {signErr && (
              <p className="text-[11.5px] text-red-300 leading-snug break-words">{signErr}</p>
            )}
            {response && (
              <div>
                <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600 mb-1">Your signed response - send it back to the coordinator</div>
                <textarea
                  readOnly
                  value={response}
                  rows={3}
                  className="w-full rounded-xl border border-kaspa-green/30 bg-black/40 light:bg-slate-50 px-3 py-2 text-[10.5px] font-mono text-kaspa-green outline-none resize-y"
                />
              </div>
            )}
            <p className="text-[11px] text-gray-500 light:text-slate-600 leading-snug">
              The signed response contains your signature over the verified sighash - never your key. The
              coordinator&apos;s browser verifies it again against the same sighash before it can count toward
              the quorum.
            </p>
          </div>
        </>
      )}
    </div>
  );
}
