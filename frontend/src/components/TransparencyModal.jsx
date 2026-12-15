import { createPortal } from 'react-dom';
import { useState } from 'react';
import {
  X, ShieldCheck, Radio, ShieldQuestion, ExternalLink, Check, Copy,
  FileKey, Cpu, AlertTriangle, BadgeCheck,
} from '../lib/icons.js';
// The badge WORD, ACCENT and TEXT COLOUR of every row below come from the single
// vocabulary module. This modal states the honest DIFFERENCES between tiers in its
// `what` bodies, which is where a real distinction belongs; the chip at the top of
// the modal may only ever say one of the three words.
import { BADGE_TEXT, BADGE_ACCENT, BADGE_TEXT_CLASS } from '../lib/enforcement-palette.js';
import { explorerAddressUrl, explorerTxUrl } from '../lib/explorer';
import { useDialog } from '../lib/useDialog';

/**
 * TransparencyModal - press any resolver / enforcement badge to see, in plain terms:
 *   what it is · where verification actually happens · the source you can inspect · a live check.
 *
 * Honest by construction: every claim is grounded in a real endpoint or served artifact, and the
 * panel is explicit about what CANNOT be proven in the browser. Two modes:
 *   - covenant : opened from an explorer / detail TrustBadge     (props.covenant = the covenant object)
 */

// Exported so lib/__tests__/realityCopyAgreement.test.js can pin this table against
// enforcement-copy.js REALITY_BODY/REALITY_VOCAB and trustInfo.js: the badge, the modal,
// and the summary copy must agree on each tier's honesty vocabulary. The export only
// affects dev Fast Refresh granularity, never the production build or tests (same
// reasoning as the CovexTerminal.jsx file-level disable).
// eslint-disable-next-line react-refresh/only-export-components
export const REALITY_UI = {
  'on-chain': { name: BADGE_TEXT['on-chain'], accent: BADGE_ACCENT['on-chain'], textCls: BADGE_TEXT_CLASS['on-chain'], Icon: ShieldCheck,
    what: 'Kaspa consensus enforces the spend condition. The funds are locked to a P2SH script and only a redeem script that hashes to the on-chain commitment can move them. No resolver, no trust in Covex.' },
  hybrid: { name: BADGE_TEXT['resolver-attested'], accent: BADGE_ACCENT['resolver-attested'], textCls: BADGE_TEXT_CLASS['resolver-attested'], Icon: Radio,
    what: 'An on-chain script holds custody, but release depends on an externally supplied input the DAG cannot decide, such as a committed secret reveal or configured attestor signature. Kaspa checks only the hashes, keys, payout constraints, and timeout branches encoded by this covenant. Inspect the exact script, disclosed provider, and recovery path. The outcome input is not trustless.' },
  // The market leg keeps its own BODY (custody is on-chain, the outcome is not) but
  // wears the resolver-attested word and hue like every other resolver-dependent
  // tier. Its old sky blue was a fifth enforcement hue AND the BUILDER tier's blue.
  market: { name: BADGE_TEXT['resolver-attested'], accent: BADGE_ACCENT['resolver-attested'], textCls: BADGE_TEXT_CLASS['resolver-attested'], Icon: Radio,
    what: 'A shared-pool market. Each ticket is a P2SH covenant. The secret revealed by the named attestor selects the winning side. The covenant does not bind every settlement input to a funded roster ticket. Covex will not broadcast a settlement. Locked buyers keep the refund path. Not trustless: you trust the named attestor to reveal the secret for the true result.' },
  'oracle-attested': { name: BADGE_TEXT['resolver-attested'], accent: BADGE_ACCENT['resolver-attested'], textCls: BADGE_TEXT_CLASS['resolver-attested'], Icon: Radio,
    what: 'An off-chain attestation asserts an event or data result. This label does not prove the redeem script checks the assertion, so funds are not script-gated to it. Inspect the exact record for the attestor identity, key or committed hashes, integration status, and recovery path. The asserted outcome is not trustless.' },
  decorative: { name: BADGE_TEXT.metadata, accent: BADGE_ACCENT.metadata, textCls: BADGE_TEXT_CLASS.metadata, Icon: ShieldQuestion,
    what: 'A metadata marker. The DAG records this covenant but does not enforce the stated logic. Not for locked KAS.' },
};

// A single binary_oracle_select covenant is one LEG of a parimutuel market: it gets the
// market framing, never the bare on-chain "no oracle, no trust in Covex" copy.
const isMarketLeg = (covenant) => /binary_oracle_select|parimutuel_bid|conditional_pool/.test(covenant?.covenant_type || '');

// redeem_kind values whose redeem script literally commits the resolver's x-only pubkey as the
// FIRST 32-byte data push, so it is hashed into the on-chain P2SH commitment (mirrors
// OnChainLockSection.ORACLE_BOUND_KINDS): oracle:2 (OracleEnforced 2-of-2 [resolver, winner]) and
// oracle_escrow (<resolver> OpCheckSigVerify ...).
const ORACLE_BOUND_KINDS = new Set(['oracle:2', 'oracle_escrow']);

// Extract the first 32-byte data push (0x20 + 32 bytes) from a redeem script hex (mirrors
// OnChainLockSection.firstPush32). Produces { pubkey, snippet } or null.
function firstPush32(redeemHex) {
  const h = String(redeemHex || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  for (let p = 0; p < h.length - 1; p += 2) {
    if (h.slice(p, p + 2) === '20' && p + 2 + 64 <= h.length) {
      return { pubkey: h.slice(p + 2, p + 2 + 64), snippet: h.slice(p, p + 2 + 64) };
    }
  }
  return null;
}

function realityFromCovenant(covenant) {
  // Markets get their own honest framing: on-chain custody, resolver-decided outcome.
  if (covenant?.covenant_type === 'prediction-market' || isMarketLeg(covenant)) return 'market';
  const r = covenant?.enforcement_reality;
  // Mirrors TrustBadge.trustInfo so the badge and modal never disagree.
  if (r && REALITY_UI[r]) return r;
  // Honest fallback matching TrustBadge.trustInfo. The pattern used to carry a proof
  // alternative for the retired legacy category; that category is gone from the backend
  // enum and no live row carries it, and dropping it can only move a row to the WEAKER
  // claim below, never a stronger one.
  const cat = `${covenant?.category || ''} ${covenant?.covenant_type || ''}`.toLowerCase();
  if (/oracle|chess|turn_timer|range|merkle|game|predict/.test(cat)) return 'oracle-attested';
  return 'decorative';
}

export function CopyChip({ text, mono = true }) {
  const [done, setDone] = useState(false);
  if (!text) return null;
  return (
    <button
      onClick={() => { navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1400); }); }}
      className={`group inline-flex items-center gap-1.5 max-w-full rounded-xl border border-white/10 light:border-slate-200 bg-black/30 light:bg-slate-50 px-2.5 py-1.5 text-left transition-colors hover:border-kaspa-green/40 ${mono ? 'font-mono' : ''}`}
      title="Copy"
    >
      <span className="text-[11px] text-gray-300 light:text-slate-600 break-all leading-snug">{text}</span>
      {done ? <Check size={12} className="text-kaspa-green shrink-0" /> : <Copy size={12} className="text-gray-500 group-hover:text-kaspa-green shrink-0" />}
    </button>
  );
}

export function Section({ icon: Icon, title, children, accent }) {
  return (
    <div className="rounded-xl border border-white/[0.07] light:border-slate-200 bg-white/[0.02] light:bg-white p-3.5">
      <div className="flex items-center gap-2 mb-2">
        <Icon size={13} style={{ color: accent || '#49EACB' }} />
        <span className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-gray-400 light:text-slate-500">{title}</span>
      </div>
      <div className="space-y-2 text-[12.5px] text-gray-300 light:text-slate-600 leading-relaxed">{children}</div>
    </div>
  );
}

export default function TransparencyModal({ covenant, onClose }) {
  const reality = realityFromCovenant(covenant);
  const ui = REALITY_UI[reality] || REALITY_UI['oracle-attested'];
  const title = covenant?.name || covenant?.covenant_type || 'Covenant';

  const involvesOracle = reality === 'oracle-attested' || reality === 'hybrid' || reality === 'market';

  const scriptHex = String(covenant?.script_hex || '').toLowerCase();
  const p2shStructural = /^aa20[0-9a-f]{64}87$/.test(scriptHex);

  // The resolver x-only pubkey COMMITTED into THIS covenant's redeem script (when the kind binds
  // it). The match indicator below compares it against the live disclosed resolver key so a
  // verifier can confirm, from the Explorer card, that the chain binds spend to exactly that key.
  const redeemKind = String(covenant?.redeem_kind || '').toLowerCase();
  const boundOracle = ORACLE_BOUND_KINDS.has(redeemKind)
    ? firstPush32(covenant?.redeem_script_hex)
    : null;

  const titleId = 'transparency-modal-title';
  const dialogRef = useDialog({ open: true, onClose });

  // MVP CUT: this modal used to fetch GET /api/oracle/pubkey + /api/oracle/liveness and render a
  // Covex resolver identity plus a live "Signing available" indicator. Covex holds NO oracle key
  // any more and runs no signing service, so both endpoints are gone and there is no Covex resolver
  // status to report. The only resolver identity that was ever real is boundOracle: the x-only key
  // committed inside THIS covenant's own redeem script, read from on-chain bytes.

  // Escape-to-close + focus trap + focus restore are handled by useDialog (dialogRef) above.

  const network = covenant?.network;

  return createPortal(
    <div className="fixed inset-0 z-[100000] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/75 backdrop-blur-sm animate-in fade-in duration-150" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="glass-panel relative w-full sm:max-w-lg max-h-[90vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border border-white/10 light:border-slate-200 animate-in slide-in-from-bottom-4 sm:zoom-in-95 duration-200 outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="covex-aurora" style={{ top: 0, left: 0, right: 0, marginLeft: 'auto', marginRight: 'auto', width: '70%', height: 160, maxWidth: '90vw', opacity: 0.5 }} aria-hidden="true" />

        {/* Header */}
        <div className="relative z-10 flex items-start gap-3 p-5 border-b border-white/[0.07] light:border-slate-200">
          <span className="shrink-0 w-11 h-11 rounded-xl flex items-center justify-center border" style={{ background: `${ui.accent}1a`, borderColor: `${ui.accent}55` }}>
            <ui.Icon size={20} className={ui.textCls} />
          </span>
          <div className="min-w-0 flex-1">
            <div id={titleId} className="text-base font-black text-white light:text-slate-900 leading-tight truncate">{title}</div>
            <span className={`inline-flex items-center gap-1.5 mt-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${ui.textCls}`} style={{ borderColor: `${ui.accent}55`, background: `${ui.accent}14` }}>
               {ui.name}
            </span>
          </div>
          <button onClick={onClose} className="shrink-0 p-1.5 rounded-xl text-gray-400 hover:text-white light:hover:text-slate-900 hover:bg-white/5" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="relative z-10 p-5 space-y-3">
          {/* What this is */}
          <Section icon={BadgeCheck} title="What this is" accent={ui.accent}>
            <p>{ui.what}</p>
          </Section>

          {/* Where it is verified */}
          <Section icon={Cpu} title="Where verification happens" accent={ui.accent}>
            {reality === 'on-chain' && <p>At spend time, Kaspa nodes run the redeem script against this covenant&apos;s P2SH lock. If it does not satisfy the script, the network rejects the transaction. Covex is never in the spend path.</p>}
            {reality === 'hybrid' && <p>At spend time Kaspa nodes check the exact secret, signature, payout, and timeout conditions encoded by this covenant. They cannot establish the outside fact that caused a provider to reveal a secret or sign. Inspect the bound hashes or keys and the named provider for this record.</p>}
            {reality === 'market' && <p>Each ticket is a P2SH covenant. The named attestor selects the winning side by revealing one committed secret. Covex will not broadcast a settlement, because the covenant does not bind every settlement input to a funded roster ticket. Locked buyers keep the refund path. The attestor is the trust boundary for which side wins.</p>}
            {reality === 'oracle-attested' && <p>The indexed record reports an off-chain outcome assertion. Verify the disclosed provider, key or hashes, message, and status yourself. This label alone does not establish that the redeem script checks the assertion at spend.</p>}
            {reality === 'decorative' && <p>Nothing enforces this on-chain. It is a recorded marker only. Treat the stated logic as a label, not a guarantee.</p>}
          </Section>

          {/* Source you can inspect */}
          {(boundOracle || (covenant && scriptHex)) && (
            <Section icon={FileKey} title="Source you can inspect" accent={ui.accent}>
              {boundOracle && (
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-500 mb-1">Resolver bound on-chain ({redeemKind})</div>
                  <CopyChip text={boundOracle.pubkey} />
                  <div className="text-[11px] text-gray-500 light:text-slate-500 mt-1.5">
                    Committed in this covenant&apos;s redeem script as <span className="font-mono text-gray-300 light:text-slate-600 break-all">{boundOracle.snippet}</span>, so the on-chain P2SH hash binds spend to exactly this key.
                  </div>
                  <div className="text-[11px] mt-1 inline-flex items-start gap-1.5 text-amber-300">
                    <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                    <span>
                      This key is committed by the exact script. The key alone does not establish who controls
                      it or that party&apos;s relationship to the operator. Confirm the disclosed provider,
                      relationship, and key through an independent channel before sending funds.
                    </span>
                  </div>
                </div>
              )}
              {covenant && scriptHex && (
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-500 mb-1">On-chain lock script</div>
                  <CopyChip text={scriptHex} />
                  <div className={`text-[11px] mt-1.5 inline-flex items-center gap-1.5 ${p2shStructural ? 'text-kaspa-green' : 'text-amber-300'}`}>
                    {p2shStructural ? <Check size={12} /> : <AlertTriangle size={12} />}
                    {p2shStructural
                      ? 'Well-formed P2SH lock (OP_BLAKE2B, 32-byte script hash, OP_EQUAL). Only a redeem script hashing to this exact value can spend it.'
                      : 'Not a standard 35-byte P2SH lock pattern.'}
                  </div>
                </div>
              )}
            </Section>
          )}

          {/* Verify on-chain (covenant mode) */}
          {covenant && (covenant.address || covenant.tx_id) && (
            <Section icon={ExternalLink} title="Verify on-chain" accent={ui.accent}>
              <p className="mb-1">See the real UTXO and amounts on the Kaspa block explorer:</p>
              <div className="flex flex-wrap gap-2">
                {covenant.address && (
                  <a href={explorerAddressUrl(covenant.address, network)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-kaspa-green hover:underline">
                    Address <ExternalLink size={11} />
                  </a>
                )}
                {covenant.tx_id && (
                  <a href={explorerTxUrl(covenant.tx_id, network)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-kaspa-green hover:underline">
                    Transaction <ExternalLink size={11} />
                  </a>
                )}
              </div>
            </Section>
          )}

          {/* Honest limits */}
          <Section icon={AlertTriangle} title="What this does not prove" accent="#f3f5f8">
            <ul className="border-t border-white/10 text-[12px] text-gray-400 light:text-slate-500">
              {involvesOracle && <li>An off-chain outcome input may be required. Inspect the committed hashes or keys, provider identity, operator relationship, current status, and any separately encoded timeout path before relying on it.</li>}
              {reality === 'on-chain' && <li>The structural check confirms the lock pattern; the full redeem-script-hashes-to-commitment check is enforced by any Kaspa node at spend.</li>}
              {reality === 'decorative' && <li>This covenant is not enforced by consensus. Do not rely on it for value.</li>}
              <li>The enforcement label is computed by Covex from the on-chain script; the DAG itself is the final authority.</li>
            </ul>
          </Section>
        </div>
      </div>
    </div>,
    document.body,
  );
}
