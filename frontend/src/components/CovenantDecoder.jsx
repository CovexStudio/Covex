import { useEffect, useState } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  Loader2,
  GitBranch,
  KeyRound,
  Hash,
  Clock,
  Code2,
  ChevronDown,
  ChevronRight,
  Cpu,
} from '../lib/routeIcons.js';
import { CopyChip, Section } from './TransparencyModal';
import { apiUrl } from '../lib/apiBase';
import CovenantActionPanel from './CovenantActionPanel';
import { findPackCovenant } from '../lib/actions/packLoader';

/**
 * CovenantDecoder - the Etherscan/thirdweb-grade reader for a covenant's redeem script.
 * Calls the backend decompiler (POST /api/script/decompile) and disassembler
 * (POST /api/script/disassemble) and renders: a Verified-covenant badge (the decode is
 * re-emitted to byte-identical bytes, optionally matched to the on-chain commitment), the
 * decoded kind + honest enforcement reality, labeled parameters, the spend branches (the
 * Read view of what each path requires), and a collapsible opcode view (the disassembly).
 *
 * This replaces the old raw-hex + single-regex verdict with a real, server-verified decode.
 * Read-only, non-fund-path. No em dashes in copy.
 */

const TYPE_ICON = {
  pubkey: KeyRound,
  hash32: Hash,
  daa: Clock,
  sequence: Clock,
  int: Cpu,
};

const ROLE_FACE = Object.freeze({
  min_sequence: 'Age',
  sequence: 'Age',
  xonly_pubkey: 'Spender key',
  pubkey: 'Spender key',
  lock_daa: 'Unlock DAA',
  hash: 'Secret hash',
  hash_a: 'YES hash',
  hash_b: 'NO hash',
});

function ParamRow({ p }) {
  const Icon = TYPE_ICON[p.type] || KeyRound;
  const isLong = p.value && p.value.length > 24;
  const face = ROLE_FACE[p.role] || p.role.replace(/_/g, ' ');
  const shown = p.type === 'sequence' || p.role === 'min_sequence' ? `${p.value} blocks` : p.value;
  return (
    <div className="flex items-start gap-2.5">
      <Icon size={13} className="mt-1 shrink-0 text-[#49eacb]" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="text-[12px] font-semibold text-[#f7f8fa]">{face}</span>
          <span className="text-[10px] font-mono uppercase tracking-wider text-[#86868b]">
            {p.type}
          </span>
        </div>
        {isLong ? (
          <div className="mt-1">
            <CopyChip text={p.value} />
          </div>
        ) : (
          <div className="mt-0.5 font-mono text-[13px] text-[#49eacb] break-all">{shown}</div>
        )}
      </div>
    </div>
  );
}

function BranchCard({ b }) {
  return (
    <div className="rounded-xl border border-white/[0.08] bg-[#10131a] p-3.5">
      <div className="flex items-center gap-1.5">
        <GitBranch size={12} className="text-[#49eacb] shrink-0" />
        <span className="text-[12px] font-semibold capitalize text-[#49eacb]">{b.name}</span>
      </div>
      <div className="mt-1.5 text-[13px] text-[#c8c8cc] leading-relaxed">{b.condition}</div>
      {b.satisfier && (
        <div className="mt-2 font-mono text-[11px] text-[#86868b] break-all">
          {b.satisfier}
        </div>
      )}
    </div>
  );
}

function OpcodeRow({ t }) {
  // The covenant-era overlay tags each opcode with its owning KIP and whether it is
  // already live on mainnet. KIP-10 introspection (7 opcodes) is consensus-active since
  // Crescendo (May 2025); KIP-16/17/20 opcodes are gated on the Toccata fork. We surface
  // the exact KIP so the badge never conflates the two forks.
  const introLabel = t.introspection ? (t.mainnet_live ? `${t.kip || 'KIP-10'} live` : t.kip || 'Toccata') : null;
  const introCls = t.introspection && t.mainnet_live
    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
    : 'bg-sky-500/15 text-sky-300 border-sky-500/30';
  const flag =
    (t.illegal && { label: 'illegal', cls: 'bg-red-500/15 text-red-300 border-red-500/30' }) ||
    (t.disabled && { label: 'disabled', cls: 'bg-red-500/15 text-red-300 border-red-500/30' }) ||
    (introLabel && { label: introLabel, cls: introCls }) ||
    (t.reserved_unknown && { label: 'reserved', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' }) ||
    null;
  return (
    <div className="flex items-baseline gap-3 py-0.5">
      <span className="w-10 shrink-0 text-right text-[10px] text-gray-600 light:text-slate-600 tabular-nums">
        {String(t.offset).padStart(3, '0')}
      </span>
      <span className="text-[11.5px] font-bold text-gray-200 light:text-slate-700">{t.name}</span>
      {t.data_hex && (
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-kaspa-green/80" title={t.data_hex}>
          0x{t.data_hex}
        </span>
      )}
      {flag && (
        <span className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase ${flag.cls}`}>
          {flag.label}
        </span>
      )}
    </div>
  );
}

export default function CovenantDecoder({ network, redeemHex, commitmentHex, onIntent, showActions = true }) {
  // `forHex` records which redeem script the decode result belongs to. The value shown
  // in render is DERIVED: results only apply while they match the current redeemHex,
  // otherwise the panel is honestly "loading". This replaces the old synchronous
  // reset-in-effect (lint: react-hooks/set-state-in-effect) with the same steady-state
  // semantics, and stale results from a previous hex can never flash.
  const [state, setState] = useState({ forHex: null, loading: true, decoded: null, tokens: [], commitmentMatch: null, error: null });
  const [showAsm, setShowAsm] = useState(false);

  useEffect(() => {
    if (!redeemHex) {
      return undefined;
    }
    const ac = new AbortController();
    const headers = { 'Content-Type': 'application/json' };
    Promise.all([
      fetch(apiUrl('/script/decompile'), {
        method: 'POST',
        headers,
        signal: ac.signal,
        body: JSON.stringify({ redeem_hex: redeemHex, commitment_hex: commitmentHex || undefined }),
      }).then((r) => r.json()),
      fetch(apiUrl('/script/disassemble'), {
        method: 'POST',
        headers,
        signal: ac.signal,
        body: JSON.stringify({ script_hex: redeemHex }),
      }).then((r) => r.json()),
    ])
      .then(([dec, dis]) => {
        setState({
          forHex: redeemHex,
          loading: false,
          decoded: dec.ok ? dec.decoded : null,
          commitmentMatch: dec.commitment_match,
          tokens: (dis && dis.tokens) || [],
          error: dec.ok ? null : dec.error || 'decode failed',
        });
      })
      .catch((e) => {
        if (e.name !== 'AbortError') setState({ forHex: redeemHex, loading: false, decoded: null, tokens: [], commitmentMatch: null, error: String(e) });
      });
    return () => ac.abort();
  }, [redeemHex, commitmentHex]);

  if (!redeemHex) return null;

  const shown = state.forHex === redeemHex
    ? state
    : { loading: true, decoded: null, tokens: [], commitmentMatch: null, error: null };
  const { loading, decoded, tokens, commitmentMatch, error } = shown;
  // Pack recognition (Atlas phase 5, owner-flagged off by default): the commitment is
  // SLICED from the P2SH wrapper the caller already holds, never derived from pack data,
  // and the chip renders display strings the pack gate has already refused markup in.
  const wrapperCommitment = typeof commitmentHex === 'string' && /^aa20[0-9a-f]{64}87$/i.test(commitmentHex)
    ? commitmentHex.slice(4, 68).toLowerCase()
    : null;
  const packHit = wrapperCommitment ? findPackCovenant(wrapperCommitment) : null;
  const verified = !!decoded?.verified && commitmentMatch !== false;
  const commitmentChecked = commitmentMatch === true;

  return (
    <div className="rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-5">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <Code2 size={13} className="text-[#49eacb]" />
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#86868b]">
            Decoded covenant
          </span>
        </div>
        {!loading && decoded && (
          verified ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-kaspa-green/30 bg-kaspa-green/15 px-2.5 py-1 text-[10.5px] font-bold text-kaspa-green">
              <ShieldCheck size={12} /> Verified covenant
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-1 text-[10.5px] font-bold text-amber-300">
              <ShieldAlert size={12} /> {commitmentMatch === false ? 'Commitment mismatch' : decoded?.matched ? 'Unverified' : 'Non-standard'}
            </span>
          )
        )}
      </div>

      {loading && (
        <div className="flex items-center gap-2 py-3 text-[12px] text-gray-400 light:text-slate-500">
          <Loader2 size={14} className="animate-spin text-kaspa-green" /> Recovering and verifying the redeem script...
        </div>
      )}

      {!loading && error && (
        <div className="text-[12px] text-amber-300">Could not decode this script: {error}</div>
      )}

      {!loading && decoded && (
        <div className="space-y-3">
          <div>
            <div className="text-[15px] font-extrabold text-gray-100 light:text-slate-800">{decoded.label}</div>
            <div className="mt-0.5 font-mono text-[11px] text-gray-500 light:text-slate-600">{decoded.kind}</div>
            {packHit && (
              <div className="mt-1 inline-flex items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-0.5 text-[10.5px] font-bold text-sky-300" data-testid="pack-chip">
                {packHit.pack_name}: {packHit.display_label}
              </div>
            )}
            <div className="mt-1.5 text-[12px] text-gray-300 light:text-slate-600 leading-relaxed">{decoded.reality}</div>
            {verified && (
              <div className="mt-1.5 text-[11px] text-kaspa-green/90 leading-snug">
                Re-emitting the redeem from these parameters reproduces the on-chain bytes exactly
                {commitmentChecked ? ', and they hash to this covenant’s P2SH commitment.' : '.'}
              </div>
            )}
            {decoded.note && (
              <div className="mt-1.5 rounded-xl border border-amber-500/20 bg-amber-500/[0.06] px-2.5 py-1.5 text-[11px] text-amber-200/90 leading-snug">
                {decoded.note}
              </div>
            )}
          </div>

          {decoded.params?.length > 0 && (
            <Section icon={KeyRound} title="Parameters">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {decoded.params.map((p, i) => (
                  <ParamRow key={`${p.role}-${i}`} p={p} />
                ))}
              </div>
            </Section>
          )}

          {decoded.branches?.length > 0 && (
            <div>
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#86868b]">Spend path</p>
              <div className="space-y-2">
                {decoded.branches.map((b, i) => (
                  <BranchCard key={`${b.name}-${i}`} b={b} />
                ))}
              </div>
            </div>
          )}

          {showActions ? (
            <CovenantActionPanel network={network} decoded={decoded} commitmentMatch={commitmentMatch} onIntent={onIntent} />
          ) : null}

          <div>
            <button
              onClick={() => setShowAsm((v) => !v)}
              className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#86868b] hover:text-[#49eacb] transition-colors"
            >
              {showAsm ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              Opcode view ({decoded.opcode_count} ops, {decoded.byte_len} bytes)
            </button>
            {showAsm && (
              <div className="mt-2 rounded-xl border border-white/[0.07] light:border-slate-200 bg-black/40 light:bg-slate-50 p-2.5 max-h-72 overflow-y-auto">
                {tokens.length > 0 ? (
                  tokens.map((t, i) => <OpcodeRow key={i} t={t} />)
                ) : (
                  <pre className="font-mono text-[11px] text-gray-300 light:text-slate-600 whitespace-pre-wrap break-all">
                    {decoded.asm}
                  </pre>
                )}
                <div className="mt-2 pt-2 border-t border-white/5 light:border-slate-200">
                  <div className="text-[10px] uppercase tracking-wider text-gray-600 light:text-slate-600 mb-1">
                    redeem_script_hex
                  </div>
                  <CopyChip text={redeemHex} />
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
