import { FileKey, Lock, Check, AlertTriangle, ExternalLink } from '../lib/routeIcons.js';
import { CopyChip, Section } from './TransparencyModal';
import CovenantDecoder from './CovenantDecoder';
import { explorerAddressUrl, explorerTxUrl } from '../lib/explorer';
/**
 * OnChainLockSection - the same honest lock + verification disclosure that lives inside
 * TransparencyModal, surfaced ALWAYS-VISIBLE on the covenant detail page body. No modal,
 * no click required: the full script_hex, the P2SH structural verdict (aa20<hash>87), the
 * redeem_script_hex (when the backend returns it) and the resolver x-only pubkey are
 * right on the page. Every page is fully transparent by default.
 *
 * Reuses CopyChip + Section from TransparencyModal so the look and the wording stay in lockstep
 * with the existing honest modal. Pure-frontend, read-only, non-fund-path.
 */

// Reality categories that genuinely involve the deployer-bound resolver (so the resolver pubkey is relevant).
const ORACLE_REALITIES = new Set(['oracle-attested', 'hybrid']);

// redeem_kind values whose redeem script literally commits the resolver's
// x-only pubkey as a script member (it is hashed into the on-chain P2SH commitment):
// oracle:2 -> OracleEnforced 2-of-2 [resolver, winner] (resolver is member #1)
// oracle_escrow -> <resolver> OpCheckSigVerify... (resolver is the leading data push)
// In both, the resolver's 32-byte key is the FIRST push-32 (0x20...) in the script,
// so we can extract it and prove it equals the disclosed resolver pubkey - the chain
// itself (via the P2SH hash) is bound to exactly this key, not just an off-chain claim.
const ORACLE_BOUND_KINDS = new Set(['oracle:2', 'oracle_escrow']);

// Extract the first 32-byte data push (0x20 followed by 32 bytes) from a redeem script
// hex string. Returns { pubkey, snippet } where snippet is the exact `20<pubkey>` push
// bytes a verifier sees on-chain, or null if no such push exists.
function firstPush32(redeemHex) {
  const h = String(redeemHex || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  // scan byte-aligned for the push-32 opcode (0x20) with a full 32-byte payload after it
  for (let p = 0; p < h.length - 1; p += 2) {
    if (h.slice(p, p + 2) === '20' && p + 2 + 64 <= h.length) {
      return { pubkey: h.slice(p + 2, p + 2 + 64), snippet: h.slice(p, p + 2 + 64) };
    }
  }
  return null;
}

function realityFromCovenant(covenant) {
  const r = covenant?.enforcement_reality;
  if (r) return r;
  const cfg = covenant?.custom_ui_config;
  const circuit = (typeof cfg === 'object' && cfg?.circuit) || null;
  const cat = `${covenant?.category || ''} ${covenant?.covenant_type || ''}`.toLowerCase();
  if ((circuit && circuit !== 'none') || /oracle|chess|turn_timer|range|merkle|game|predict/.test(cat)) return 'oracle-attested';
  return 'decorative';
}

export default function OnChainLockSection({ covenant, onIntent }) {
  const scriptHex = String(covenant?.script_hex || '').toLowerCase();
  const redeemHex = String(covenant?.redeem_script_hex || '');
  // Canonical P2SH lock address - the exact value a verifier pastes into a block explorer
  // to find the on-chain UTXO this covenant's redeem_script_hex hashes to.
  const p2shAddress = String(covenant?.p2sh_address || '');
  // spendable === true means the indexer has NOT seen a spend of the locked UTXO yet (live);
  // a non-null spent_tx_id means it was redeemed on-chain (settled). Only meaningful when the
  // backend returned the field (an enforced P2SH covenant); undefined => unknown, render nothing.
  const spendable = covenant?.spendable;
  const spentTxId = covenant?.spent_tx_id ? String(covenant.spent_tx_id) : '';
  const reality = realityFromCovenant(covenant);
  const redeemKind = String(covenant?.redeem_kind || '').toLowerCase();
  // The resolver x-only pubkey COMMITTED into this covenant's on-chain redeem
  // script (when the kind binds it). This is the strongest resolver disclosure: not just
  // "the resolver is X" but "the chain's P2SH hash binds spend to exactly this key".
  const boundOracle = ORACLE_BOUND_KINDS.has(redeemKind) ? firstPush32(redeemHex) : null;
  // A resolver is relevant either because the reality category says so, or because the
  // redeem script provably commits the resolver key (an on-chain-enforced resolver covenant).
  const involvesOracle = ORACLE_REALITIES.has(reality) || !!boundOracle;

  // The exact, structural P2SH lock check: OP_BLAKE2B (aa) · push-32 (20) · <32-byte hash> · OP_EQUAL (87).
  const p2shStructural = /^aa20[0-9a-f]{64}87$/.test(scriptHex);

  // MVP CUT: this component used to fetch GET /api/oracle/pubkey and render "the disclosed Covex
  // resolver key", then diff it against the key committed on-chain. Covex holds NO oracle key any
  // more, so there is nothing to disclose and the endpoint is gone. The only resolver identity that
  // was ever real is boundOracle: the x-only key actually committed inside THIS covenant's redeem
  // script, read from on-chain bytes. That is what is shown below - never a Covex identity.

  // Nothing inspectable to show (e.g. an indexed metadata marker with no script) - stay quiet.
  if (!scriptHex && !redeemHex && !p2shAddress && !involvesOracle) return null;

  return (
    <div className="mb-6">
      <div className="flex items-center gap-2 mb-4">
        <Lock size={14} className="text-[#49eacb]" />
        <h3 className="text-[13px] font-semibold tracking-tight text-[#f7f8fa]">How this lock works</h3>
      </div>
      <div className="grid grid-cols-1 gap-4">
        {redeemHex && (
          <CovenantDecoder network={covenant?.network} redeemHex={redeemHex} commitmentHex={scriptHex} onIntent={onIntent} showActions={false} />
        )}

        {p2shAddress && (
          <div className="rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#86868b]">Lock address</p>
            <CopyChip text={p2shAddress} />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <a
                href={explorerAddressUrl(p2shAddress, covenant?.network)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#49eacb] hover:underline"
              >
                View on explorer <ExternalLink size={11} className="shrink-0" />
              </a>
              {spendable === true && (
                <span className="inline-flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded-full bg-[#49eacb]/12 text-[#49eacb]">
                  <Check size={11} /> Spendable
                </span>
              )}
              {spendable === false && (
                <span className="inline-flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded-full bg-[#e8af34]/12 text-[#e8af34]">
                  <AlertTriangle size={11} /> Spent
                </span>
              )}
            </div>
            {spendable === false && spentTxId && (
              <div className="text-[12px] text-[#86868b] mt-2">
                Redeemed in tx{' '}
                <a
                  href={explorerTxUrl(spentTxId, covenant?.network)}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-[#f7f8fa] hover:text-[#49eacb] hover:underline break-all"
                >
                  {spentTxId}
                </a>
              </div>
            )}
          </div>
        )}

        {scriptHex && (
          <details open className="rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4">
            <summary className="cursor-pointer text-[13px] font-semibold text-[#f7f8fa]">Lock script</summary>
            <div className="mt-3">
              <div className="text-[10px] uppercase tracking-wider text-[#86868b] mb-1">Full script (script_hex)</div>
              <CopyChip text={scriptHex} />
              <div className={`text-[12px] mt-2 inline-flex items-start gap-1.5 ${p2shStructural ? 'text-[#49eacb]' : 'text-[#e8af34]'}`}>
                {p2shStructural ? <Check size={12} className="mt-0.5 shrink-0" /> : <AlertTriangle size={12} className="mt-0.5 shrink-0" />}
                <span>
                  {p2shStructural
                    ? 'Well-formed P2SH lock (aa = OP_BLAKE2B, 20 = push-32, 32-byte script hash, 87 = OP_EQUAL). Only a redeem script hashing to this exact value can spend it.'
                    : 'Not a standard 35-byte P2SH lock pattern (aa20...87).'}
                </span>
              </div>
            </div>
          </details>
        )}

        {boundOracle && (
          <Section icon={FileKey} title="Verification you can inspect">
            {boundOracle && (
              <div className="mt-2">
                  <div className="text-[10px] uppercase tracking-wider text-gray-500 mb-1">
                    Resolver bound on-chain ({redeemKind})
                  </div>
                  <CopyChip text={boundOracle.pubkey} />
                  <div className="text-[11px] text-gray-500 mt-1.5">
                    Committed in this covenant&apos;s redeem script as <span className="font-mono text-gray-300 break-all">{boundOracle.snippet}</span> (<span className="font-mono text-gray-300">20</span> = push-32, 32-byte x-only key), so the on-chain P2SH hash binds spend to exactly this key.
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
          </Section>
        )}
      </div>
    </div>
  );
}
