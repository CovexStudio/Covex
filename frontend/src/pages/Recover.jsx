import { useState, useEffect, useMemo } from 'react';
import {
  ShieldCheck, Copy, Check, ExternalLink, Search,
  Upload, AlertTriangle, ArrowLeft, Coins, Loader2, Send, Download, Snowflake, Users,
} from '../lib/routeIcons.js';
import { explorerAddressUrl, explorerTxUrl } from '../lib/explorer';
import { hasPublicApi, fetchAddressBalanceSompi, fetchAddressUtxos, sompiToKas, wrpcNodesFor } from '../lib/kaspaPublicApi';
import { isMainnet } from '../lib/network';
import { useWallet } from '../components/WalletContext';
import { Button } from '../components/ui/Button';
import {
  KIND_CLAIM_MATRIX, claimability, assertSignerForBranch, canonicalKindBase,
  buildSatisfier, buildUnsignedSpend, signInput, assembleSigScript, broadcast, exportSignedTxJson,
  hexToBytes, bytesToHex, parseRedeemPubkeys, sigOpCount,
} from '../lib/redeemer/covenantRedeemer';
import { schnorr } from '@noble/curves/secp256k1';
import { calcSpendSighashHex } from '../lib/redeemer/spendSighash';
import { nextClaimFee } from '../lib/redeemer/claimFeeRetry';
import { parseMultisigRedeem, collectQuorum } from '../lib/multiparty/multisigSpend';
import { buildSigningRequest, encodeSigningRequest, normalizeCosigEntries } from '../lib/multiparty/signingRequest';
import MultisigCosignPanel from '../components/MultisigCosignPanel';
import CosignRequestPanel from '../components/CosignRequestPanel';
import { apiUrl } from '../lib/apiBase';
import { covenantIdArg, covenantIdCandidates } from '../lib/covenantId';
import { bakedFeeSompi, listedPayKeys } from '../lib/redeemer/continuationSpend.js';
import { parseTimedecayRedeem } from '../lib/redeemer/timedecaySpend.js';
import { outputBindingClosed } from '../lib/deployLocks.js';
import { parseConditionalPool, poolSettlementPlan, buildPoolTransaction, verifyPoolSig } from '../lib/redeemer/conditionalPoolSpend.js';
import { parseParimutuel, parimutuelSettlementPlan, buildParimutuelTransaction } from '../lib/redeemer/parimutuelSpend.js';
import { parseBound } from '../lib/redeemer/boundSpend.js';
import { encodeKaspaAddress } from '../lib/multiparty/kaspaAddress.js';
import { readRecoveryIntent, validateRecoveryIntent } from '../lib/recoveryIntent.js';
import { addressToXonly } from '../lib/studio/makers.js';
import { requireKaspaWasm } from '../lib/kasSigner';

// Standalone, Covex-independent recovery page. Every covenant Covex deploys is a script-enforced P2SH
// covenant: the KASPA CHAIN enforces the spend rules, not Covex. So a holder can settle directly from
// any Kaspa node using only the published redeem script plus their own key(s) - even if Covex is
// permanently offline. This page reads a saved recovery kit (or looks one up while the API is reachable),
// then drives the VERIFIED client-side redeemer (covenantRedeemer.js) to actually build, sign LOCALLY,
// and broadcast (or export) the spend in-browser. The private key never leaves the browser.
//
// DESIGN RULE for everything below: this is the page someone opens on their worst day, so no control
// may be offered that cannot complete. Every reason a claim cannot proceed is computed BEFORE the
// action buttons render (see `blockReason`), stated in plain words, and the buttons are disabled with
// it. The old behavior - enabled buttons that threw only after a private key had been pasted - is the
// specific failure this file must never reproduce.

// Normalize the kit network to what buildUnsignedSpend/broadcast accept.
const normNetwork = (n) => (n === 'mainnet-1' ? 'mainnet' : (n || 'mainnet'));
// User-facing network label. To a user there is just Kaspa, so the live network reads "Kaspa";
// any non-mainnet value on a legacy row is shown verbatim - honest history, never relabeled.
const networkLabel = (n) => (isMainnet(n) ? 'Kaspa' : String(n || ''));

// Default per-network fee in sompi (the SOLE output value is utxo.amount - fee, derived in buildUnsignedSpend).
const DEFAULT_FEE_SOMPI = 2000n;

// Same bytes as deployLocks ROSTER_FUND_CLOSED.parimutuel_bid. Refund stays on this page.
const PARIMUTUEL_RECOVERY_ONLY_REASON = 'This kind is recovery-only. New locks, joins and settlement broadcasts are disabled. Locked holders keep the CSV refund path.';

// Claim and concede spend both tickets in one broadcast. This page does not send that spend. Refund stays.
const CONDITIONAL_POOL_CLAIM_CLOSED = 'Claim and concede stay closed on this page. Those paths spend both tickets together, and this page will not broadcast that spend. A return sends this ticket alone once the coin has aged.';

// Pay list and Refreshing lock have no mainnet round trip. Build and Make a lock already refuse to fund them.
const CONTINUATION_RECOVERY_CLOSED = Object.freeze({
  keep: 'Refreshing lock stays closed on this page. This page will not move that coin.',
  whitelist: 'Pay list stays closed on this page. This page will not move that coin.',
  winner_bound: outputBindingClosed('winner_bound'),
  escrow_bound: outputBindingClosed('escrow_bound'),
});

// Branches a user can select per kind, with honest labels. Single-branch kinds auto-select.
// A kind ABSENT from this table is a kind this in-browser flow cannot assemble; see
// KIND_UNSUPPORTED_REASONS and the `kindSupported` gate in ClaimFlow.
const KIND_BRANCHES = {
  singlesig: [{ value: 'claim', label: 'Spend with your key' }],
  timelock: [{ value: 'claim', label: 'Spend after locktime' }],
  rcsv: [{ value: 'claim', label: 'Spend after relative delay' }],
  hashlock: [{ value: 'claim', label: 'Reveal preimage + spend' }],
  multisig: [{ value: 'claim', label: 'Spend with the threshold of keys' }],
  htlc: [
    { value: 'claim', label: 'Claim (receiver, reveal preimage)' },
    { value: 'refund', label: 'Return to sender after timeout' },
  ],
  deadman: [
    { value: 'claim', label: 'Owner spend' },
    { value: 'refund', label: 'Heir takeover (after delay)' },
  ],
  channel: [
    { value: 'close', label: 'Cooperative close (needs BOTH party signatures)' },
    { value: 'refund', label: 'Return to funder after timeout' },
  ],
  keep: [{ value: 'claim', label: 'Refresh this lock' }],
  whitelist: [{ value: 'claim', label: 'Pay a listed address' }],
  timedecay: [
    { value: 'now', label: 'Spend with the full set now' },
    { value: 'after', label: 'Spend with fewer signatures after the lock' },
  ],
  conditional_pool: [
    { value: 'claim', label: 'Claim both tickets' },
    { value: 'concede', label: 'Concede this ticket' },
    { value: 'refund', label: 'Return this ticket after it ages' },
  ],
  parimutuel_bid: [
    { value: 'settle', label: 'Pay out every ticket' },
    { value: 'refund', label: 'Return this ticket after it ages' },
  ],
  winner_bound: [
    { value: 'pay', label: 'Pay the named key' },
  ],
  escrow_bound: [
    { value: 'pay_a', label: 'Pay party A' },
    { value: 'pay_b', label: 'Pay party B' },
    { value: 'refund', label: 'Return it after it ages' },
  ],
  binary_oracle_select: [
    { value: 'revealA', label: 'Claim as winner A (after the resolver reveals the secret)' },
    { value: 'revealB', label: 'Claim as winner B (after the resolver reveals the secret)' },
    { value: 'refund', label: 'Return after the delay' },
  ],
  oracle_escrow: [
    { value: 'revealA', label: 'Payout to party A (needs resolver co-sign)' },
    { value: 'revealB', label: 'Payout to party B (needs resolver co-sign)' },
  ],
  oracle_enforced: [
    { value: 'claim', label: 'Winner payout (needs resolver co-sign)' },
  ],
  oracle_enforced_refundable: [
    { value: 'claim', label: 'Winner payout (needs resolver co-sign)' },
    { value: 'refund', label: 'Return after the lock score (offline)' },
  ],
  oracle_escrow_refundable: [
    { value: 'revealA', label: 'Payout to party A (needs resolver co-sign)' },
    { value: 'revealB', label: 'Payout to party B (needs resolver co-sign)' },
    { value: 'refund', label: 'Return after the lock score (offline)' },
  ],
};

// Kinds this in-browser flow deliberately REFUSES, with the honest reason. The entry that made
// this map necessary was the proof-settled game kind: KIND_CLAIM_MATRIX advertised it as
// offline-claimable while SIGNER_INDEX_MAP omitted it, so the page rendered a green
// "Offline-claimable" banner over enabled buttons that threw "unsupported kind" only after the
// holder had pasted a private key. That kind was deleted on 2026-09-07, so the map is empty; it
// stays because the mismatch it guards against is a property of the two tables, not of one kind,
// and claimUnsupportedReason below is the surface that keeps them honest.
const KIND_UNSUPPORTED_REASONS = {};

const KIND_HINTS = {
  singlesig: 'Provide a signature from your committed key. The script checks it; that is the whole condition.',
  timelock: 'Spendable only after the covenant’s locktime / DAA threshold. Any Kaspa node enforces the wait, then you sign with your key.',
  hashlock: 'Reveal the secret preimage whose hash the script commits to, plus a signature from your key.',
  // rcsv had no entry here, so a kit for a kind this page fully supports (KIND_BRANCHES,
  // KIND_CLAIM_MATRIX and the satisfier all know it) fell through to the `unknown` text and told
  // the holder the page "does not name a rule it recognizes" right under a working claim builder.
  rcsv: 'Spendable only once the coin itself has aged past the relative delay the script commits to (OpCheckSequenceVerify, BIP68 semantics - enter that minimum as the Sequence operand). Any Kaspa node enforces the wait, then you sign with your key.',
  multisig: 'Collect the required threshold of signatures from the committed keys, then build the spend.',
  htlc: 'Two paths: reveal the preimage to claim, or wait out the timeout to refund. Then sign and broadcast.',
  deadman: 'Two paths: the owner key spends at any time; the heir key can claim only once the DAA score reaches the dead-man deadline (OpCheckLockTimeVerify - set the deadline as the Locktime operand). Sign with the branch key and broadcast.',
  channel: 'Cooperative close needs both signatures; otherwise the funder takes the refund path after the timeout.',
  keep: CONTINUATION_RECOVERY_CLOSED.keep,
  whitelist: CONTINUATION_RECOVERY_CLOSED.whitelist,
  timedecay: 'Two signature counts. The higher count can move the coin now. The lower count can move it only after the DAA score in the script. Both arms use the same keys.',
  conditional_pool: 'Claim and concede stay closed on this page. A return sends this ticket alone once the coin has aged.',
  parimutuel_bid: 'Settlement from this page stays closed. A return sends this ticket to its owner once the coin has aged.',
  winner_bound: 'The coin can move only to the named key, for the amount minus the fee written in the script. That key signs.',
  escrow_bound: 'Party A or party B can take the coin only to their own key. The funder signs a return once the coin has aged. That return checks the signature and the age. It does not bind the output.',
  p2sh: 'Provide the redeem script in the input and satisfy its conditions with your key(s).',
  unknown: 'This kit does not name a rule this page recognizes, so it will not guess at one. The redeem script above is still the whole truth: whoever built the covenant can tell you which conditions satisfy it, and any Kaspa node will honor them.',
};

// schnorr.verify that never throws: a malformed pasted signature must read as "does not verify",
// never crash the page (the same discipline as multisigSpend's internal verifier).
function verifiesSig(sigHex, msgHex, xonlyHex) {
  try { return schnorr.verify(sigHex, msgHex, xonlyHex) === true; } catch { return false; }
}

// A CLTV/CSV operand is a positive u64, so it is checked as digits and compared as a BigInt:
// a DAA score is well inside Number range today, but the operand is committed in the sighash
// and nothing on a money path here is allowed to depend on that staying true.
function positiveOperand(v) {
  const s = String(v || '').trim();
  if (!/^[0-9]+$/.test(s)) return false;
  try { return BigInt(s) > 0n; } catch { return false; }
}

function CopyRow({ label, value }) {
  const [done, setDone] = useState(false);
  if (!value) return null;
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600 mb-1">{label}</div>
      <button
        onClick={() => navigator.clipboard?.writeText(String(value)).then(() => { setDone(true); setTimeout(() => setDone(false), 1400); })}
        className="group w-full inline-flex items-start gap-2 rounded-xl border border-white/10 light:border-slate-200 bg-black/30 light:bg-slate-50 px-3 py-2 text-left transition-colors hover:border-kaspa-green/40"
        title="Copy"
      >
        <span className="flex-1 text-[11px] font-mono text-gray-300 light:text-slate-700 break-all leading-snug">{value}</span>
        {done ? <Check size={13} className="text-kaspa-green shrink-0 mt-0.5" /> : <Copy size={13} className="text-gray-500 group-hover:text-kaspa-green shrink-0 mt-0.5" />}
      </button>
    </div>
  );
}

// One numbered station of the recovery path. Recovery is a sequence, so the page states the
// sequence instead of implying it: find the covenant, look at the coins, claim them. The step
// header owns no fill of its own, so the cards it introduces stay the only surfaces on screen.
//
// TYPE SCALE. The title was a 13px uppercase micro-label, which put every word on this page
// between 10px and 13px and left the 24px h1 with nothing beneath it: a two-step scale reads as
// one shouted line followed by fine print. It is .h-section now (index.css, the canonical scale
// the rest of the site pulls from), so the page runs h-page -> h-section -> body -> label
// instead of hand-rolled text-[11.5px] fractions.
function Step({ n, title, hint, children }) {
  return (
    <section className="space-y-4">
      <div className="relative isolate flex items-start gap-3.5">
        <span className="cx-step-n mt-0.5 shrink-0 font-mono text-[13px] tabular-nums light:text-slate-500">{n}</span>
        <div className="relative z-10 min-w-0 flex-1">
          <h2 className="h-section text-white light:text-slate-900">{title}</h2>
          {hint && <p className="body-sm text-gray-400 light:text-slate-600 mt-1.5 max-w-[72ch]">{hint}</p>}
        </div>
      </div>
      {children}
    </section>
  );
}

function normalizeKit(obj) {
  const c = (obj && typeof obj === 'object' && obj.covenant) ? obj.covenant : obj;
  if (!c || typeof c !== 'object') return null;
  return {
    tx_id: c.tx_id || c.txid || null,
    network: c.network || null,
    address: c.p2sh_address || c.address || null,
    redeem_kind: c.redeem_kind || c.kind || null,
    redeem_script_hex: c.redeem_script_hex || null,
    script_hash: c.script_hash || c.script_hex || null,
    receiving_addresses: c.receiving_addresses || null,
    // Optional enrichments the kit now carries (see RecoveryKitModal). Best-effort.
    revealed_secret: c.revealed_secret || c.preimage || null,
    branch_roles: c.branch_roles || null,
    oracle_pubkey: c.oracle_pubkey || null,
    lock_daa: c.lock_daa ?? null,
  };
}

// ===========================================================================
// In-browser CLAIM FLOW. Hoisted to module scope (never define inside Recover so
// it does not remount on every parent render and lose the key/branch state).
// Drives the VERIFIED redeemer: assertSignerForBranch -> buildUnsignedSpend ->
// signInput (LOCAL) -> assembleSigScript -> broadcast OR exportSignedTxJson.
// Exported (a component export, react-refresh-safe) so the multisig m-of-n
// collection surface is SSR-testable (Recover.multisigI2.test.jsx).
// ===========================================================================
export function ClaimFlow({ kit, utxos, utxoStatus = null, initialBranch = '' }) {
  const wallet = useWallet();
  const net = normNetwork(kit.network);
  // canonicalKindBase folds the wizard alias relative_timelock -> rcsv (the kind every redeemer
  // table here keys on) so a covenant deployed as relative_timelock recovers instead of silently
  // falling through to a default and failing. There is NO 'p2sh' fallback any more: an
  // unrecognized kind used to land on 'p2sh', which has no KIND_CLAIM_MATRIX entry, so the
  // buttons enabled and then threw. An unknown kind is now stated as unknown and refused.
  const kind = canonicalKindBase(kit.redeem_kind) || '';
  const kindLabel = kind || 'unknown';
  const matrix = KIND_CLAIM_MATRIX[kind] || null;

  // A kind is claimable HERE only if this page has both a branch set for it and a claimability
  // entry, and is not on the explicit refusal list. Everything else is a dead end, stated as one.
  const kindSupported = Boolean(KIND_BRANCHES[kind] && matrix) && !KIND_UNSUPPORTED_REASONS[kind];
  const unsupportedReason = kindSupported
    ? null
    : (KIND_UNSUPPORTED_REASONS[kind]
      || `This kit declares the rule "${kit.redeem_kind || 'unknown'}", which this page does not know how to satisfy. It will not guess at a spend for a rule it cannot read: copy the redeem script above and settle it from a Kaspa node, or ask whoever built the covenant which conditions release it.`);

  const branches = KIND_BRANCHES[kind] || [{ value: 'claim', label: 'Spend with your key' }];
  const openingBranch = branches.some((b) => b.value === initialBranch) ? initialBranch : (branches[0]?.value || 'claim');
  const [branch, setBranch] = useState(openingBranch);
  const claim = useMemo(() => claimability(kind, branch), [kind, branch]);

  // Signing source: a dev/imported wallet holds its private key in this browser and CAN sign a
  // covenant input directly. Supported wallet extensions that accept a P2SH script can sign
  // covenant spends in the normal deploy/redeem flow; this recovery page is the
  // fallback for the offline case, an older wallet that cannot sign a P2SH input, or when you only
  // hold the branch private key, so here the holder pastes the branch key, used locally and cleared after.
  // Intentional: an imported/dev key in this browser may sign a recovery spend on ANY network,
  // including mainnet. This page is the non-custodial offline fallback; the branch key is used
  // locally in the browser and cleared, never transmitted, so there is no mainnet dev-key gate here.
  const canUseDevKey = wallet.isDevMode && wallet.devMode?.privateKeyHex;
  const [preimage, setPreimage] = useState(kit.revealed_secret || '');
  // Initialized to the connected address (the same value the sync effect below keeps
  // it at) so the multisig sighash preview is available on first render too.
  const [destAddr, setDestAddr] = useState(wallet.address || '');
  const [lockTime, setLockTime] = useState('');
  const [sequence, setSequence] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(null); // { kind: 'ok'|'err'|'info', msg }
  const [result, setResult] = useState(null); // { txid } or { json }
  // Multisig m-of-n co-signature collection (multi-party plan I2): the OTHER members'
  // signatures, pasted as <xonly>:<sig> lines and validated locally before assembly.
  const [cosigText, setCosigText] = useState('');
  // Channel cooperative close: the OTHER party's signature over the same sighash.
  const [peerSig, setPeerSig] = useState('');
  const [otherId, setOtherId] = useState('');
  const [otherTicket, setOtherTicket] = useState(null);
  const [poolNote, setPoolNote] = useState('');
  const [feeSigWinner, setFeeSigWinner] = useState('');
  const [feeSigLoser, setFeeSigLoser] = useState('');
  const [ownerSigPaste, setOwnerSigPaste] = useState('');
  const [oracleSigPaste, setOracleSigPaste] = useState('');
  const [rosterIds, setRosterIds] = useState('');
  const [rosterTickets, setRosterTickets] = useState(null);
  const [rosterNote, setRosterNote] = useState('');

  const boundParsed = useMemo(() => {
    if ((kind !== 'winner_bound' && kind !== 'escrow_bound') || !kit.redeem_script_hex) return null;
    try { return parseBound(kit.redeem_script_hex); }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
  }, [kind, kit.redeem_script_hex]);
  const bakedFee = useMemo(() => {
    if (boundParsed && !boundParsed.error && Number.isSafeInteger(boundParsed.fee)) return BigInt(boundParsed.fee);
    const fee = bakedFeeSompi(kit.redeem_kind);
    return fee == null ? null : BigInt(fee);
  }, [kit.redeem_kind, boundParsed]);
  const spendFee = bakedFee ?? DEFAULT_FEE_SOMPI;
  const listedKeys = useMemo(
    () => (kind === 'whitelist' ? listedPayKeys(kit.redeem_script_hex) : []),
    [kind, kit.redeem_script_hex],
  );

  const utxoList = Array.isArray(utxos) ? utxos : [];
  const firstUtxo = utxoList.length > 0 ? utxoList[0] : null;
  const dest = String(destAddr || '').trim();

  // The spent coin's value as an EXACT bigint. kaspaPublicApi carries it as a decimal string
  // precisely so it never passes through Number(): a sompi amount above 2^53 rounded by a double
  // would be committed in the sighash and the node would reject the spend. null means the node
  // returned something this page will not round, which BLOCKS the claim rather than guessing.
  const utxoAmount = useMemo(() => {
    if (!firstUtxo || firstUtxo.amountSompi === null || firstUtxo.amountSompi === undefined) return null;
    try {
      const v = BigInt(firstUtxo.amountSompi);
      return v > 0n ? v : null;
    } catch {
      return null;
    }
  }, [firstUtxo]);

  // The on-chain m-of-n quorum, read from the redeem script itself (fail-closed:
  // a script this flow cannot faithfully spend is reported, not guessed at).
  const tdParsed = useMemo(() => {
    if (kind !== 'timedecay' || !kit.redeem_script_hex) return null;
    try { return parseTimedecayRedeem(kit.redeem_script_hex); }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
  }, [kind, kit.redeem_script_hex]);
  const msParsed = useMemo(() => {
    if (kind === 'timedecay') {
      if (!tdParsed) return null;
      if (tdParsed.error) return tdParsed;
      const arm = branch === 'after' ? tdParsed.after : tdParsed.now;
      return { required: arm.required, total: arm.total, members: arm.members, redeemHex: arm.hex };
    }
    if (kind !== 'multisig' || !kit.redeem_script_hex) return null;
    try { return parseMultisigRedeem(kit.redeem_script_hex); }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
  }, [kind, kit.redeem_script_hex, tdParsed, branch]);
  const quorumKind = kind === 'multisig' || kind === 'timedecay';
  const poolParsed = useMemo(() => {
    if (kind !== 'conditional_pool' || !kit.redeem_script_hex) return null;
    try { return parseConditionalPool(kit.redeem_script_hex); }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
  }, [kind, kit.redeem_script_hex]);
  const pariParsed = useMemo(() => {
    if (kind !== 'parimutuel_bid' || !kit.redeem_script_hex) return null;
    try { return parseParimutuel(kit.redeem_script_hex); }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
  }, [kind, kit.redeem_script_hex]);

  // The EXACT sighash every member must sign, computed locally by the extracted
  // spendSighash module from the same parameters buildUnsignedSpend commits
  // (single UTXO -> destination, output = amount - fee, sigOpCount = total N).
  const msSighash = useMemo(() => {
    if (!msParsed || msParsed.error || !firstUtxo || !utxoAmount || !dest) return null;
    try {
      return calcSpendSighashHex({
        transactionId: firstUtxo.txid,
        index: firstUtxo.index,
        amountSompi: utxoAmount,
        redeemHex: kit.redeem_script_hex,
        destAddr: dest,
        outputValueSompi: utxoAmount - DEFAULT_FEE_SOMPI,
        lockTime: kind === 'timedecay' && branch === 'after' ? BigInt(lockTime || 0) : 0,
        sequence: 0,
        sigOpCount: kind === 'timedecay' ? msParsed.total * 2 : msParsed.total,
      });
    } catch {
      return null; // e.g. an ill-formed destination; the run() path reports loudly
    }
  }, [msParsed, firstUtxo, utxoAmount, dest, kit.redeem_script_hex, kind, branch, lockTime]);

  // The I8 portable signing request: the SAME parameters the sighash above
  // commits, packaged so a remote co-signer's browser can independently verify
  // them before signing. Built through the verified generator (which re-parses
  // its own output); the sighash cross-check binds it to the panel's sighash.
  // Fail-closed: on any problem there is simply no portable request to show.
  const msRequest = useMemo(() => {
    if (!msParsed || msParsed.error || !firstUtxo || !utxoAmount || !dest || !msSighash) return null;
    try {
      const req = buildSigningRequest({
        network: net,
        transactionId: firstUtxo.txid,
        index: firstUtxo.index,
        amountSompi: utxoAmount,
        redeemHex: kit.redeem_script_hex,
        destination: dest,
        feeSompi: DEFAULT_FEE_SOMPI,
        lockTime: kind === 'timedecay' && branch === 'after' ? BigInt(lockTime || 0) : 0,
        sequence: 0,
      });
      return req.sighash_hex === msSighash ? req : null;
    } catch {
      return null;
    }
  }, [msParsed, firstUtxo, utxoAmount, dest, msSighash, kit.redeem_script_hex, net, kind, branch, lockTime]);

  // Live validation of the pasted co-signatures (pure; the local seat is added at
  // signing time, so the panel counts pasted seats only). I8: the paste accepts
  // signed-response JSON lines alongside plain <xonly>:<sig> lines; a response
  // bound to a different sighash/request becomes an error entry that poisons
  // collectQuorum (nothing silently dropped).
  const msLive = useMemo(() => {
    if (!msParsed || msParsed.error || !msSighash) return null;
    try {
      return collectQuorum({
        redeemHex: msParsed.redeemHex || kit.redeem_script_hex,
        sighashHex: msSighash,
        entries: normalizeCosigEntries(cosigText, {
          sighashHex: msSighash,
          requestHash: msRequest ? msRequest.content_hash : undefined,
        }),
      });
    } catch {
      return null;
    }
  }, [msParsed, msSighash, cosigText, kit.redeem_script_hex, msRequest]);
  // msParsed.redeemHex is the branch script for a time-decaying multisig.

  const needsPreimage = (kind === 'hashlock') || (kind === 'htlc' && branch === 'claim') || (kind === 'binary_oracle_select' && (branch === 'revealA' || branch === 'revealB')) || (kind === 'conditional_pool' && branch !== 'refund') || (kind === 'parimutuel_bid' && branch === 'settle');
  const isRefund = branch === 'refund';
  const isChannelClose = kind === 'channel' && branch === 'close';
  const oracleNeeded = claim && !claim.offline;
  // Which CLTV/CSV operand THIS branch commits. One source for both the field's visibility and
  // the value handed to buildUnsignedSpend, so a value typed for one branch can never be
  // committed on another after a branch switch (that stale operand would change the sighash
  // out from under every co-signature computed above).
  const usesLockTime = kind === 'timelock' || (kind === 'timedecay' && branch === 'after') || (isRefund && (kind === 'htlc' || kind === 'channel' || kind === 'deadman'));
  const usesSequence = kind === 'rcsv'
    || (kind === 'conditional_pool' && branch === 'refund')
    || (kind === 'parimutuel_bid' && branch === 'refund')
    || (kind === 'escrow_bound' && branch === 'refund')
    || (kind === 'binary_oracle_select' && isRefund)
    || ((kind === 'oracle_enforced_refundable' || kind === 'oracle_escrow_refundable') && isRefund);
  const poolPlan = useMemo(() => {
    if (kind !== 'conditional_pool' || (branch !== 'claim' && branch !== 'concede')) return null;
    if (!poolParsed || poolParsed.error || !otherTicket || !String(preimage || '').trim() || !firstUtxo || !utxoAmount) return null;
    try {
      return poolSettlementPlan({
        mine: {
          redeemHex: kit.redeem_script_hex,
          txid: firstUtxo.txid,
          index: firstUtxo.index,
          amountSompi: utxoAmount,
        },
        other: otherTicket,
        preimageHex: preimage,
        role: branch,
      });
    } catch (e) {
      return { error: e && e.message ? e.message : String(e) };
    }
  }, [kind, branch, poolParsed, otherTicket, preimage, firstUtxo, utxoAmount, kit.redeem_script_hex]);
  const pariPlan = useMemo(() => {
    if (kind !== 'parimutuel_bid' || branch !== 'settle') return null;
    if (!pariParsed || pariParsed.error || !rosterTickets || !String(preimage || '').trim()) return null;
    try {
      const mine = firstUtxo && utxoAmount && kit.redeem_script_hex
        ? [{ redeemHex: kit.redeem_script_hex, txid: firstUtxo.txid, index: firstUtxo.index, amountSompi: utxoAmount }]
        : [];
      const seen = new Set(mine.map((ticket) => `${ticket.txid}:${ticket.index}`));
      const tickets = mine.concat(rosterTickets.filter((ticket) => !seen.has(`${ticket.txid}:${ticket.index}`)));
      return parimutuelSettlementPlan({
        redeemHex: kit.redeem_script_hex,
        tickets,
        preimageHex: preimage,
      });
    } catch (e) {
      return { error: e && e.message ? e.message : String(e) };
    }
  }, [kind, branch, pariParsed, rosterTickets, preimage, firstUtxo, utxoAmount, kit.redeem_script_hex]);

  // ---- Channel cooperative close: the SECOND signature ----------------------------------
  // The redeemer requires both parties unconditionally ("channel close needs the second party's
  // signature"), so offering a single-key close was offering a button that could not succeed.
  // The close is collected here the same way the multisig quorum is: the exact sighash is
  // computed locally, the other party signs THAT, and their signature is verified against
  // their committed key in this browser before anything is assembled or broadcast.
  const channelKeys = useMemo(() => {
    if (kind !== 'channel' || !kit.redeem_script_hex) return null;
    try {
      // channel parses (checksigOnly) to [player1, player2, player1] in script order.
      const keys = parseRedeemPubkeys(hexToBytes(kit.redeem_script_hex), true).map((k) => bytesToHex(k));
      if (keys.length < 2) {
        return { error: `This channel redeem script parsed ${keys.length} participant key(s); a cooperative close needs both parties' keys to be readable from it.` };
      }
      return { p1: keys[0], p2: keys[1] };
    } catch (e) {
      return { error: e && e.message ? e.message : String(e) };
    }
  }, [kind, kit.redeem_script_hex]);

  const channelSighash = useMemo(() => {
    if (!isChannelClose || !channelKeys || channelKeys.error || !firstUtxo || !utxoAmount || !dest) return null;
    try {
      return calcSpendSighashHex({
        transactionId: firstUtxo.txid,
        index: firstUtxo.index,
        amountSompi: utxoAmount,
        redeemHex: kit.redeem_script_hex,
        destAddr: dest,
        outputValueSompi: utxoAmount - DEFAULT_FEE_SOMPI,
        lockTime: 0,
        sequence: 0,
        // The node sums sig-ops statically across BOTH channel arms; sigOpCount() is the
        // single source of that number, so it is read rather than restated here.
        sigOpCount: sigOpCount(kind),
      });
    } catch {
      return null;
    }
  }, [isChannelClose, channelKeys, firstUtxo, utxoAmount, dest, kit.redeem_script_hex, kind]);

  // The pasted counterparty signature, validated against the committed participant keys.
  const peerState = useMemo(() => {
    if (!isChannelClose) return null;
    const raw = String(peerSig || '').trim().replace(/^0x/i, '').toLowerCase();
    if (!raw) return { ok: false, empty: true };
    if (!/^[0-9a-f]{128}$/.test(raw)) {
      return { ok: false, error: `The other party's signature must be the 128-hex BIP340 signature (64 bytes, no sighash-type byte); this is ${raw.length} characters.` };
    }
    if (!channelSighash || !channelKeys || channelKeys.error) {
      return { ok: false, error: 'The spend sighash is not computable yet, so this signature cannot be checked. Set the destination address first.' };
    }
    const match = [channelKeys.p1, channelKeys.p2].find((k) => verifiesSig(raw, channelSighash, k));
    if (match) return { ok: true, sig: raw, xonly: match };
    return { ok: false, error: 'That signature does not verify against either party key over this spend sighash. It is corrupted, from the wrong key, or signed over different parameters. Caught here; nothing was built.' };
  }, [isChannelClose, peerSig, channelSighash, channelKeys]);

  // Whether an in-browser wRPC broadcast can actually reach a node for this network.
  // MAINNET ONLY (owner directive 2026-08-10): the public Resolver and the pinned node
  // list cover mainnet; a legacy kit from any other network steers to Sign & export,
  // where the redeemer's own mainnet-only guard states the refusal plainly.
  const canBroadcastInBrowser = net === 'mainnet' || wrpcNodesFor(kit.network).length > 0;

  // ---- The single pre-flight gate ------------------------------------------------------
  // Every reason this claim cannot complete, resolved BEFORE the buttons render. Ordered
  // structural-impossibility first, then missing inputs, so the message names the thing the
  // holder can actually act on. Null means the claim can genuinely be attempted.
  const blockReason = useMemo(() => {
    if (CONTINUATION_RECOVERY_CLOSED[kind]) return CONTINUATION_RECOVERY_CLOSED[kind];
    if (kind === 'parimutuel_bid' && branch === 'settle') return PARIMUTUEL_RECOVERY_ONLY_REASON;
    if (kind === 'conditional_pool' && (branch === 'claim' || branch === 'concede')) return CONDITIONAL_POOL_CLAIM_CLOSED;
    if (!kindSupported) return unsupportedReason;
    if (oracleNeeded && !/^[0-9a-f]{128}([0-9a-f]{2})?$/i.test(String(oracleSigPaste || '').trim())) {
      return 'Paste the resolver signature, 64 bytes of hex. This page signs your half. The resolver signs the other half.';
    }
    if (quorumKind && (!msParsed || msParsed.error)) {
      return `This signature set could not be read from the script, so this page will not guess a quorum: ${msParsed ? msParsed.error : 'no redeem script'}`;
    }
    if (kind === 'timedecay' && branch === 'after' && tdParsed && !tdParsed.error && positiveOperand(lockTime) && BigInt(lockTime) < BigInt(tdParsed.lockDaa)) {
      return `This arm opens at DAA ${tdParsed.lockDaa}. Enter that score or a later one.`;
    }
    if (kind === 'conditional_pool' && poolParsed?.error) return poolParsed.error;
    if (kind === 'conditional_pool' && (branch === 'claim' || branch === 'concede')) {
      if (!otherTicket) return CONDITIONAL_POOL_CLAIM_CLOSED;
      if (poolPlan?.error) return poolPlan.error;
      if (!poolPlan) return 'The two-ticket settlement is not ready yet.';
    }
    if ((kind === 'winner_bound' || kind === 'escrow_bound') && boundParsed?.error) return boundParsed.error;
    if (kind === 'parimutuel_bid' && pariParsed?.error) return pariParsed.error;
    if (kind === 'parimutuel_bid' && branch === 'settle') {
      if (!rosterTickets) return 'Load every ticket in the roster. Settlement spends them together.';
      if (pariPlan?.error) return pariPlan.error;
      if (!pariPlan) return 'The roster settlement is not ready yet.';
    }
    if (kind === 'channel' && channelKeys && channelKeys.error) return channelKeys.error;
    const bakedOutputs = kind === 'parimutuel_bid' && branch === 'settle';
    if (!bakedOutputs && !firstUtxo) {
      if (utxoStatus && utxoStatus.loading) return 'Still reading this address from a public Kaspa node. The claim unlocks as soon as a spendable coin is found.';
      if (utxoStatus && utxoStatus.error) return 'No public Kaspa node could be reached, so the coin this spend would consume is unknown. Nothing is signed on a guess: retry, or use the standalone cold-recovery tool, which talks to whichever node you point it at.';
      if (utxoStatus && !utxoStatus.available) return `There is no public node this page can read for ${networkLabel(kit.network) || 'this network'}, so it cannot see the coin to spend. Use the standalone cold-recovery tool below, which reads from whichever node you give it.`;
      return 'No spendable coin was found at this address. The covenant is either already settled or not yet funded, so there is nothing to redeem here.';
    }
    if (!bakedOutputs && !utxoAmount) return 'The public node returned an amount for this coin that this page cannot use as an exact positive sompi value. It will not sign for a rounded or guessed amount on a money path, so use the standalone cold-recovery tool below and give it the amount yourself.';
    if (!bakedOutputs && !dest) return 'Enter the destination address that should receive the funds. The signature commits it, so it has to be set before anything is signed.';
    if ((kind === 'keep' || kind === 'whitelist') && bakedFee == null) {
      return 'This script bakes its fee into the lock, and that fee is missing or outside the allowed range. This page will not guess a different fee.';
    }
    if (kind === 'keep' && kit.address && dest !== kit.address) {
      return `A refreshing lock can only pay its own address (${kit.address}).`;
    }
    if (kind === 'whitelist') {
      let key = '';
      try { key = addressToXonly(dest, net); } catch { key = ''; }
      if (!key || !listedKeys.includes(key)) {
        return 'A pay list can only pay an address whose key is already in the script.';
      }
    }
    if (needsPreimage && !String(preimage || '').trim()) {
      return 'This branch releases the funds by REVEALING the secret the script commits to. An empty value is not a secret: it would build and sign a transaction every Kaspa node rejects.';
    }
    if (usesLockTime && !positiveOperand(lockTime)) {
      return 'This branch is gated by an absolute locktime, so its CLTV operand (the DAA score the script checks) has to be entered above. The signature commits it, so it cannot be added afterwards.';
    }
    if (usesSequence && !positiveOperand(sequence)) {
      return 'This branch is gated by a relative delay, so its CSV sequence operand has to be entered above. The signature commits it, so it cannot be added afterwards.';
    }
    if (quorumKind && msLive) {
      // ANY invalid pasted line poisons the whole submission (collectQuorum's I2 contract:
      // a corrupted signature means a co-signer must resend, and dropping it silently would
      // hide that from both parties). The per-line reasons are already on the panel above.
      if (msLive.errors.length > 0) {
        return `${msLive.errors.length} pasted co-signature line(s) did not validate, and a spend is never assembled around a bad line. Fix or remove them above (each reason is listed there).`;
      }
      // The local key can contribute at MOST one member seat, so this is conservative: it
      // blocks only a quorum that cannot be reached even if your own key turns out to be one
      // of the members. Without it, the shortfall surfaced only after the key was pasted.
      if (msLive.signedCount + 1 < msLive.required) {
        return `This is a ${msLive.required}-of-${msLive.total} multisig and ${msLive.signedCount} member signature(s) are pasted. Even counting your own seat that is ${msLive.required - msLive.signedCount - 1} short, so collect the missing signature(s) above first.`;
      }
    }
    if (isChannelClose) {
      if (!channelSighash) return 'The exact sighash both parties sign could not be computed yet. Check the destination address.';
      if (peerState && peerState.empty) return "A cooperative close is satisfied by BOTH party signatures, so it cannot be completed with one key. Ask the other party for their signature over the sighash shown above, and paste it there.";
      if (peerState && !peerState.ok) return peerState.error;
    }
    return null;
  }, [kindSupported, unsupportedReason, oracleNeeded, kind, msParsed, msLive, channelKeys,
    firstUtxo, utxoStatus, utxoAmount, dest, needsPreimage, preimage, usesLockTime, lockTime,
    usesSequence, sequence, isChannelClose, channelSighash, peerState, kit.network, kit.address,
    bakedFee, listedKeys, net, quorumKind, tdParsed, poolParsed, otherTicket, poolPlan, pariParsed, rosterTickets, pariPlan, boundParsed, oracleSigPaste, branch]);

  // Default the destination to the connected wallet address (the holder's own payout address).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
    if (kind === 'timedecay' && branch === 'after' && tdParsed && !tdParsed.error && !lockTime) {
      setLockTime(String(tdParsed.lockDaa));
    }
    if (kind === 'conditional_pool' && branch === 'refund' && poolParsed && !poolParsed.error && !sequence) {
      setSequence(String(poolParsed.minSequence));
    }
    if (kind === 'parimutuel_bid' && branch === 'refund' && pariParsed && !pariParsed.error && !sequence) {
      setSequence(String(pariParsed.minSequence));
    }
    if (boundParsed && !boundParsed.error) {
      const key = kind === 'escrow_bound'
        ? (branch === 'pay_b' ? boundParsed.partyB : branch === 'refund' ? boundParsed.refund : boundParsed.partyA)
        : boundParsed.winner;
      if (key) {
        try {
          const addr = encodeKaspaAddress(key);
          if (destAddr !== addr) setDestAddr(addr);
        } catch { /* the key is not an address this page can show */ }
      }
      if (kind === 'escrow_bound' && branch === 'refund' && boundParsed.minSequence && !sequence) {
        setSequence(String(boundParsed.minSequence));
      }
    }
    if (kind === 'keep' && kit.address) {
      if (destAddr !== kit.address) setDestAddr(kit.address);
      return;
    }
    if (!destAddr && wallet.address) setDestAddr(wallet.address);
  }, [wallet.address, kind, kit.address, branch, tdParsed, lockTime, poolParsed, pariParsed, boundParsed, sequence]); // eslint-disable-line react-hooks/exhaustive-deps

  // Resolve the private key for this signing attempt. NEVER transmitted; lives only here.
  const resolvePrivKey = () => {
    if (!canUseDevKey) {
      throw new Error('This page does not take a private key. Use the cold-recovery tool.');
    }
    return wallet.devMode.privateKeyHex;
  };

  // Derive the signer x-only pubkey from the private key, LOCALLY via kaspa-wasm. The KAS
  // signer bootstrap INITIALIZES the wasm first: a bare import here crashed a cold visit to
  // this page with "__wbindgen_add_to_stack_pointer" (nothing else had initialized the wasm),
  // which is unacceptable on the page whose whole job is working when everything else is down.
  const deriveXonly = async (privHex) => {
    const k = await requireKaspaWasm();
    const { PrivateKey } = k;
    const pk = new PrivateKey(privHex);
    try {
      // x-only pubkey is the 32-byte schnorr pubkey the redeem script commits to.
      const xpub = pk.toXOnlyPublicKey ? pk.toXOnlyPublicKey() : (pk.toPublicKey && pk.toPublicKey().toXOnlyPublicKey ? pk.toPublicKey().toXOnlyPublicKey() : null);
      if (!xpub) throw new Error('Could not derive an x-only pubkey from this key.');
      const s = xpub.toString ? xpub.toString() : String(xpub);
      // Some builds return "<64hex>" already x-only; others return a 33-byte compressed key.
      const hex = s.replace(/^0x/i, '');
      return hex.length === 66 ? hex.slice(2) : hex; // strip a 02/03 prefix if present
    } finally {
      if (pk && typeof pk.free === 'function') pk.free();
    }
  };

  const run = async (mode /* 'broadcast' | 'export' */) => {
    setBusy(true); setStatus(null); setResult(null);
    try {
      if (CONTINUATION_RECOVERY_CLOSED[kind]) {
        throw new Error(CONTINUATION_RECOVERY_CLOSED[kind]);
      }
      if (kind === 'parimutuel_bid' && branch === 'settle') {
        throw new Error(PARIMUTUEL_RECOVERY_ONLY_REASON);
      }
      if (kind === 'conditional_pool' && (branch === 'claim' || branch === 'concede')) {
        throw new Error(CONDITIONAL_POOL_CLAIM_CLOSED);
      }
      // The same gate the buttons render, re-asserted here: the buttons are the UI contract,
      // this is the one that actually protects the funds.
      if (blockReason) throw new Error(blockReason);
      if (!kit.redeem_script_hex) throw new Error('This kit has no redeem script, so the spend cannot be assembled here.');
      if (kind === 'conditional_pool' && branch !== 'refund') {
        const privHex = resolvePrivKey();
        const xonly = (await deriveXonly(privHex)).toLowerCase();
        const tx = await buildPoolTransaction(poolPlan);
        let ownerSig = String(ownerSigPaste || '').trim().toLowerCase().replace(/^0x/, '');
        let feeWinner = String(feeSigWinner || '').trim().toLowerCase().replace(/^0x/, '');
        let feeLoser = String(feeSigLoser || '').trim().toLowerCase().replace(/^0x/, '');
        if (xonly === poolPlan.owner) ownerSig = bytesToHex(await signInput(tx, 0, privHex));
        if (xonly === poolPlan.feeKey) {
          feeWinner = bytesToHex(await signInput(tx, 0, privHex));
          feeLoser = bytesToHex(await signInput(tx, 1, privHex));
        }
        const seats = [
          [feeWinner, poolPlan.inputs[0].sighash, poolPlan.feeKey, 'fee-sink signature on the winning ticket'],
          [feeLoser, poolPlan.inputs[1].sighash, poolPlan.feeKey, 'fee-sink signature on the losing ticket'],
          [ownerSig, poolPlan.inputs[0].sighash, poolPlan.owner, 'owner signature on the winning ticket'],
        ];
        for (const [sig, sighash, key, label] of seats) {
          if (!verifyPoolSig(sig, sighash, key)) {
            throw new Error(`Missing or wrong ${label}. It has to verify against the sighash for that input.`);
          }
        }
        const image = hexToBytes(poolPlan.preimageHex);
        const winnerSat = buildSatisfier({
          kind: 'conditional_pool',
          branch: 'claim',
          feeSig65: hexToBytes(feeWinner),
          ownerSig65: hexToBytes(ownerSig),
          preimageBytes: image,
        });
        const loserSat = buildSatisfier({
          kind: 'conditional_pool',
          branch: 'concede',
          feeSig65: hexToBytes(feeLoser),
          preimageBytes: image,
        });
        tx.inputs[0].signatureScript = await assembleSigScript(poolPlan.inputs[0].redeemHex, winnerSat);
        tx.inputs[1].signatureScript = await assembleSigScript(poolPlan.inputs[1].redeemHex, loserSat);
        if (mode === 'export') {
          const json = await exportSignedTxJson(tx);
          setResult({ json });
          setStatus({ kind: 'ok', msg: 'Signed two-ticket settlement exported.' });
        } else {
          const txid = await broadcast(tx, net, { nodeUrls: wrpcNodesFor(kit.network) });
          setResult({ txid });
          setStatus({ kind: 'ok', msg: 'Broadcast accepted by a Kaspa node.' });
        }
        return;
      }
      if (kind === 'parimutuel_bid' && branch === 'settle') {
        const tx = await buildParimutuelTransaction(pariPlan);
        const sat = buildSatisfier({
          kind: 'parimutuel_bid',
          branch: 'settle',
          preimageBytes: hexToBytes(pariPlan.preimageHex),
        });
        for (let i = 0; i < pariPlan.inputs.length; i += 1) {
          tx.inputs[i].signatureScript = await assembleSigScript(pariPlan.inputs[i].redeemHex, sat);
        }
        if (mode === 'export') {
          const json = await exportSignedTxJson(tx);
          setResult({ json });
          setStatus({ kind: 'ok', msg: 'Roster settlement exported. It carries the preimage and no signature.' });
        } else {
          const txid = await broadcast(tx, net, { nodeUrls: wrpcNodesFor(kit.network) });
          setResult({ txid });
          setStatus({ kind: 'ok', msg: 'Broadcast accepted by a Kaspa node.' });
        }
        return;
      }

      const privHex = resolvePrivKey();

      // 1) FAIL-CLOSED named-key binding: prove the key is the chain-checked key for this branch.
      //    Multisig has no single named seat: membership is checked against the parsed
      //    member keys instead (a non-member key may still coordinate, contributing no seat).
      const xonly = await deriveXonly(privHex);
      let boundIndex = null;
      if (quorumKind) {
        const seat = msParsed.members.indexOf(xonly.toLowerCase());
        setStatus({
          kind: 'info',
          msg: seat === -1
            ? `Your key is not one of the ${msParsed.total} member keys - it will coordinate only, so the pasted co-signatures must cover all ${msParsed.required} seats. Building the spend...`
            : `Key bound to multisig member seat #${seat + 1} of ${msParsed.total}. Building the spend...`,
        });
      } else if (kind === 'winner_bound' || kind === 'escrow_bound') {
        const key = kind === 'escrow_bound'
          ? (branch === 'pay_b' ? boundParsed.partyB : branch === 'refund' ? boundParsed.refund : boundParsed.partyA)
          : boundParsed.winner;
        if (!boundParsed || boundParsed.error || xonly.toLowerCase() !== key) {
          throw new Error('This key is not the signer for the chosen path.');
        }
        setStatus({ kind: 'info', msg: `Key matches the ${kind} ${branch} path. Building the spend...` });
      } else {
        const bound = assertSignerForBranch(kit.redeem_script_hex, kind, branch, xonly);
        boundIndex = bound.index;
        setStatus({ kind: 'info', msg: `Key bound to the ${kind} ${branch} signer (#${bound.index}). Building the spend...` });
      }

      // 2-4) Build, sign, and assemble the spend at a given fee. A closure because the
      // broadcast path below may have to REBUILD it: mainnet relay policy prices fees by
      // mass and rejects a cheap spend naming its exact requirement, and a new fee changes
      // the sighash, so the whole build-sign-assemble sequence must rerun (claimFeeRetry
      // decides when that is safe). Every tripwire inside predates the extraction.
      const buildAndSign = async (feeSompi) => {
        // The co-signed sighashes above (multisig quorum, channel close) are computed at
        // DEFAULT_FEE_SOMPI and every collected signature commits that fee, so those paths
        // are never fee-retried; this tripwire keeps a future edit honest about it.
        if ((quorumKind || isChannelClose) && feeSompi !== DEFAULT_FEE_SOMPI) {
          throw new Error('A co-signed spend cannot change its fee: every collected signature commits it.');
        }
        // 2) Build the UNSIGNED spend (single UTXO -> destination; output = amount - fee).
        const lt = usesLockTime && lockTime ? BigInt(lockTime) : undefined;
        const sq = usesSequence && sequence ? BigInt(sequence) : undefined;
        const tx = await buildUnsignedSpend({
          utxo: { transactionId: firstUtxo.txid, index: firstUtxo.index, amount: utxoAmount },
          redeemHex: kit.redeem_script_hex,
          destAddr: dest,
          networkId: net,
          fee: feeSompi,
          kind,
          branch,
          lockTime: lt,
          sequence: sq,
          // multisig commits sigOpCount = total (N); the node enforces it.
          total: quorumKind && msParsed && !msParsed.error
            ? (kind === 'timedecay' ? msParsed.total : msParsed.total)
            : undefined,
        });

        // 3) Sign input 0 LOCALLY (the private key never leaves this function).
        const sig = await signInput(tx, 0, privHex);

        // 4) Build the satisfier for this kind+branch, then the full signature_script.
        let sat;
        if (quorumKind) {
          // TRUE M-OF-N (multi-party plan I2): validate every pasted co-signature against
          // the locally computed sighash, add the local seat, and assemble EXACTLY the
          // required m signatures in script order. A bad co-signature is caught here.
          // Invariant tripwire, not a live path: usesLockTime/usesSequence are both false for
          // multisig, so neither operand can reach here. It stays because the sighash the
          // co-signers signed commits lockTime 0 / sequence 0, and a future edit that lets an
          // operand through would silently invalidate every collected signature.
          if (kind !== 'timedecay' && (lt !== undefined || sq !== undefined)) {
            throw new Error('A plain multisig spend carries no lockTime/sequence operand; clear those fields.');
          }
          if (kind === 'timedecay' && branch === 'now' && lt !== undefined) {
            throw new Error('The now arm has no DAA lock. Clear the locktime before signing it.');
          }
          if (!msSighash) throw new Error('The spend sighash could not be computed (check the destination address).');
          const sigHex = bytesToHex(sig);
          // Tripwire: the extracted sighash must BE the message the wasm just signed.
          if (!schnorr.verify(sigHex, msSighash, xonly)) {
            throw new Error('The locally computed sighash does not match the signature the redeemer produced. Refusing to continue - report this.');
          }
          const q = collectQuorum({
            redeemHex: msParsed.redeemHex || kit.redeem_script_hex,
            sighashHex: msSighash,
            entries: normalizeCosigEntries(cosigText, {
              sighashHex: msSighash,
              requestHash: msRequest ? msRequest.content_hash : undefined,
            }),
            local: { xonly, sigHex },
          });
          if (!q.ok) {
            throw new Error(q.errors.length
              ? q.errors.join(' ')
              : `This is a ${q.required}-of-${q.total} multisig: ${q.signedCount} valid signature(s), ${q.required - q.signedCount} more needed. Each co-signer signs the sighash shown above and sends back <their_xonly>:<signature> - never a private key.`);
          }
          sat = buildSatisfier({
            kind,
            branch,
            multisigSigs: q.signatures.map((s) => hexToBytes(s.signature_hex)),
          });
        } else if (isChannelClose) {
          // BOTH parties, assembled in the script's own order. buildSatisfier pushes
          // the second party's signature first, so the two seats must be told apart, not guessed:
          // assertSignerForBranch above returned WHICH seat the local key is (0 = player1,
          // 1 = player2), and the pasted signature was already verified against the other.
          const ourSigHex = bytesToHex(sig);
          if (!verifiesSig(ourSigHex, channelSighash, xonly)) {
            throw new Error('The locally computed sighash does not match the signature the redeemer produced. Refusing to continue - report this.');
          }
          const samePlayer = channelKeys.p1 === channelKeys.p2;
          if (!samePlayer && peerState.xonly === xonly.toLowerCase()) {
            throw new Error('The pasted signature is from the SAME key you are signing with. A cooperative close is satisfied by both parties, so the other party has to sign this sighash too.');
          }
          const s1 = boundIndex === 0 ? ourSigHex : peerState.sig;
          const s2 = boundIndex === 0 ? peerState.sig : ourSigHex;
          sat = buildSatisfier({
            kind,
            branch,
            channelSig1: hexToBytes(s1),
            channelSig2: hexToBytes(s2),
          });
        } else {
          sat = buildSatisfier({
            kind,
            branch,
            sig65: sig,
            winnerSig: sig,
            refundSig: sig,
            preimageBytes: needsPreimage ? hexOrUtf8(preimage) : undefined,
            winnerIsA: branch === 'revealA' ? true : (branch === 'revealB' ? false : undefined),
            oracleSig: oracleNeeded ? hexToBytes(String(oracleSigPaste).trim().toLowerCase().slice(0, 128)) : undefined,
          });
        }
        const sigScript = await assembleSigScript(kit.redeem_script_hex, sat);
        // Attach the assembled signature_script to the input.
        if (tx.inputs && tx.inputs[0]) tx.inputs[0].signatureScript = sigScript;
        return tx;
      };

      if (mode === 'export') {
        const json = await exportSignedTxJson(await buildAndSign(spendFee));
        setResult({ json });
        setStatus({ kind: 'ok', msg: 'Signed transaction exported. Broadcast it from the cold-recovery tool or any Kaspa node.' });
      } else {
        // broadcast() asks this site's own relay first, then the public REST API, then walks
        // the known wRPC node URLs for this network and finally the public Resolver, so the
        // spend still goes out when this site is down. A network with no browser-reachable
        // public node fails here, and broadcast() surfaces an honest error pointing at the
        // always-available Sign-and-export path.
        // FEE ADAPTATION: a relay-policy rejection names the node's exact fee requirement,
        // and for a SINGLE-SIGNER spend the key is right here, so the spend is rebuilt and
        // re-signed with exactly that fee. nextClaimFee holds the whole decision rule
        // (co-signed spends are never rebuilt; there are hard ceilings) and is unit-tested.
        let feeSompi = spendFee;
        for (let attempt = 1; ; attempt += 1) {
          const tx = await buildAndSign(feeSompi);
          try {
            const txid = await broadcast(tx, net, { nodeUrls: wrpcNodesFor(kit.network) });
            setResult({ txid });
            setStatus({
              kind: 'ok',
              msg: feeSompi === DEFAULT_FEE_SOMPI
                ? 'Broadcast accepted by a Kaspa node.'
                : `Broadcast accepted by a Kaspa node (fee raised to ${feeSompi} sompi to meet its relay policy).`,
            });
            break;
          } catch (e) {
            if (bakedFee != null) throw e;
            const decision = nextClaimFee({
              errorMessage: e?.message,
              currentFee: feeSompi,
              attempt,
              cosigned: quorumKind || isChannelClose,
              utxoAmountSompi: utxoAmount,
            });
            if (!decision.retry) {
              if (decision.reason) throw new Error(decision.reason, { cause: e });
              throw e;
            }
            feeSompi = decision.fee;
            setStatus({ kind: 'info', msg: `The node's relay policy requires a ${feeSompi}-sompi fee; rebuilding and re-signing with exactly that fee...` });
          }
        }
      }
    } catch (e) {
      setStatus({ kind: 'err', msg: e?.message || 'Could not complete the spend.' });
    } finally {
      setBusy(false);
    }
  };

  // The covenant has no redeem script -> cannot assemble a spend here.
  if (!kit.redeem_script_hex) {
    return (
      <div className="rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-4 text-[12px] text-[#f7f8fa] leading-relaxed">
        This kit has no redeem script, so a spend cannot be assembled in-browser. Obtain the original redeem script from whoever built the covenant, then return here.
      </div>
    );
  }

  const actionsDisabled = busy || !!blockReason;

  return (
    <div className="rounded-2xl border border-white/[0.08] light:border-slate-200 bg-[#0c0e14] light:bg-white p-5 sm:p-6 space-y-5">
      <div className="flex items-center gap-2">
        <ShieldCheck size={15} className="text-kaspa-green shrink-0" />
        <span className="text-sm font-bold text-white light:text-slate-900">Claim in your browser</span>
        <span className="ml-auto text-[10px] px-2 py-0.5 rounded-full bg-kaspa-green/10 text-kaspa-green border border-kaspa-green/25 font-mono uppercase">{kindLabel}</span>
      </div>

      {/* Branch selector (auto-selected when there is only one). */}
      {branches.length > 1 && (
        <div>
          <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600 mb-1.5">Which path are you claiming?</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {branches.map((b) => (
              <button
                key={b.value}
                onClick={() => { setBranch(b.value); setStatus(null); setResult(null); }}
                className={`text-left rounded-xl border px-3 py-2 text-[12px] transition-colors ${branch === b.value ? 'border-kaspa-green/50 bg-kaspa-green/[0.08] text-white light:text-slate-900' : 'border-white/10 light:border-slate-200 bg-transparent light:bg-slate-50 text-gray-300 light:text-slate-600 hover:border-kaspa-green/30'}`}
              >
                {b.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {CONTINUATION_RECOVERY_CLOSED[kind] && (
        <div data-continuation-recover="closed" className="space-y-2 rounded-xl border border-white/10 light:border-slate-200 bg-transparent light:bg-slate-50 p-3">
          <p className="text-[12px] leading-relaxed text-[#f7f8fa]">{CONTINUATION_RECOVERY_CLOSED[kind]}</p>
        </div>
      )}

      {kind === 'conditional_pool' && (branch === 'claim' || branch === 'concede') && (
        <div data-pool-claim="closed" className="space-y-2 rounded-xl border border-white/10 light:border-slate-200 bg-transparent light:bg-slate-50 p-3">
          <p className="text-[12px] leading-relaxed text-[#f7f8fa]">{CONDITIONAL_POOL_CLAIM_CLOSED}</p>
          <input value={otherId} onChange={(e) => setOtherId(e.target.value)} placeholder="Claim stays closed" spellCheck={false} disabled className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-[12px] font-mono text-white disabled:cursor-not-allowed disabled:opacity-60" />
          <button type="button" disabled onClick={async () => {
            setPoolNote(CONDITIONAL_POOL_CLAIM_CLOSED);
            return;
            setPoolNote('');
            setOtherTicket(null);
            const id = otherId.trim();
            if (!id) return;
            try {
              const response = await fetch(apiUrl(`/covenants/${encodeURIComponent(id)}`));
              const body = await response.json();
              const row = body.covenant || body;
              const redeem = row.redeem_script_hex;
              const address = row.p2sh_address || row.address;
              if (!redeem || !address) { setPoolNote('That covenant has no redeem script on record.'); return; }
              const coins = await fetchAddressUtxos(address, row.network || kit.network || 'mainnet');
              const coin = Array.isArray(coins) ? coins.find((item) => item && item.amountSompi) : null;
              if (!coin) { setPoolNote('That address has no spendable coin.'); return; }
              setOtherTicket({ redeemHex: redeem, txid: coin.txid, index: coin.index, amountSompi: coin.amountSompi });
              setPoolNote('Other ticket loaded.');
            } catch (e) {
              setPoolNote(e && e.message ? e.message : 'The other ticket could not be loaded.');
            }
          }} className="min-h-11 rounded-xl border border-white/15 px-3 py-2 text-[12px] font-semibold text-[#f7f8fa] disabled:cursor-not-allowed disabled:opacity-60">Closed</button>
          {poolNote ? <p className="text-[12px] text-[#f7f8fa]">{poolNote}</p> : null}
          {poolPlan && !poolPlan.error ? (
            <div className="space-y-2 text-[11px] font-mono text-[#49eacb] break-all">
              <p>Output {poolPlan.outputSompi.toString()} sompi to {poolPlan.dest}</p>
              <p>Winning sighash {poolPlan.inputs[0].sighash}</p>
              <p>Losing sighash {poolPlan.inputs[1].sighash}</p>
              <input value={feeSigWinner} onChange={(e) => setFeeSigWinner(e.target.value)} placeholder="fee-sink signature over the winning sighash" spellCheck={false} disabled className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-white disabled:cursor-not-allowed disabled:opacity-60" />
              <input value={feeSigLoser} onChange={(e) => setFeeSigLoser(e.target.value)} placeholder="fee-sink signature over the losing sighash" spellCheck={false} disabled className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-white disabled:cursor-not-allowed disabled:opacity-60" />
              <input value={ownerSigPaste} onChange={(e) => setOwnerSigPaste(e.target.value)} placeholder="owner signature over the winning sighash, if this key is not the owner" spellCheck={false} disabled className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-white disabled:cursor-not-allowed disabled:opacity-60" />
            </div>
          ) : null}
        </div>
      )}

      {kind === 'parimutuel_bid' && branch === 'settle' && (
        <div data-pari-settle="closed" className="space-y-2 rounded-xl border border-white/10 light:border-slate-200 bg-transparent light:bg-slate-50 p-3">
          <p className="text-[12px] leading-relaxed text-[#f7f8fa]">{PARIMUTUEL_RECOVERY_ONLY_REASON}</p>
          <textarea value={rosterIds} onChange={(e) => setRosterIds(e.target.value)} rows={4} placeholder="Settlement stays closed" spellCheck={false} disabled className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-[12px] font-mono text-white disabled:cursor-not-allowed disabled:opacity-60" />
          <button type="button" disabled onClick={async () => {
            setRosterNote(PARIMUTUEL_RECOVERY_ONLY_REASON);
            return;
            setRosterNote('');
            setRosterTickets(null);
            const ids = rosterIds.split(/[\s,]+/).map((part) => part.trim()).filter(Boolean);
            if (!ids.length) { setRosterNote('Paste at least one covenant id.'); return; }
            const found = [];
            try {
              for (const id of ids) {
                const response = await fetch(apiUrl(`/covenants/${encodeURIComponent(id)}`));
                const body = await response.json();
                const row = body.covenant || body;
                const redeem = row.redeem_script_hex;
                const address = row.p2sh_address || row.address;
                if (!redeem || !address) throw new Error(`${id} has no redeem script on record.`);
                const coins = await fetchAddressUtxos(address, row.network || kit.network || 'mainnet');
                const coin = Array.isArray(coins) ? coins.find((item) => item && item.amountSompi) : null;
                if (!coin) throw new Error(`${id} has no spendable coin.`);
                found.push({ redeemHex: redeem, txid: coin.txid, index: coin.index, amountSompi: coin.amountSompi });
              }
              setRosterTickets(found);
              setRosterNote(`Loaded ${found.length} ticket${found.length === 1 ? '' : 's'}.`);
            } catch (e) {
              setRosterNote(e && e.message ? e.message : 'The roster could not be loaded.');
            }
          }} className="min-h-11 rounded-xl border border-white/15 px-3 py-2 text-[12px] font-semibold text-[#f7f8fa] disabled:cursor-not-allowed disabled:opacity-60">Closed</button>
          {rosterNote ? <p className="text-[12px] text-[#f7f8fa]">{rosterNote}</p> : null}
          {pariPlan && !pariPlan.error ? (
            <p className="text-[11px] font-mono text-[#49eacb] break-all">{pariPlan.inputs.length} inputs, {pariPlan.outputs.length} outputs, {pariPlan.yesWon ? 'YES' : 'NO'} arm.</p>
          ) : null}
        </div>
      )}

      {/* HONEST per-kind gating. A kind this flow refuses says so here, in the same slot. */}
      {CONTINUATION_RECOVERY_CLOSED[kind] ? null : !kindSupported ? (
        <div className="rounded-xl border border-white/[0.08] bg-[#10131a] p-3 text-[12px] leading-relaxed text-[#f7f8fa]">
          <div className="flex items-center gap-1.5 font-semibold mb-1">
            <AlertTriangle size={13} className="shrink-0" /> Not claimable from this page
          </div>
          <p>{unsupportedReason}</p>
        </div>
      ) : claim && (
        <div className={`rounded-xl border p-3 text-[12px] leading-relaxed ${claim.offline ? 'border-kaspa-green/25 bg-kaspa-green/[0.05] text-gray-200 light:text-slate-700' : 'border-white/[0.08] bg-[#10131a] text-[#f7f8fa]'}`}>
          <div className="flex items-center gap-1.5 font-semibold mb-1">
            {claim.offline ? <ShieldCheck size={13} className="text-kaspa-green shrink-0" /> : <AlertTriangle size={13} className="shrink-0" />}
            {claim.offline ? 'Offline-claimable - no Covex needed' : 'This branch needs the resolver co-signature'}
          </div>
          <p>{matrix?.liveness}</p>
          <p className="mt-1 text-[11px] opacity-90">This path is satisfied by: <span className="font-semibold">{claim.role}</span>.</p>
          {!claim.offline && (
            <div className="mt-2 space-y-2">
              <p className="text-[11px] text-[#f7f8fa]">Paste the resolver signature. This page signs your half and broadcasts both.</p>
              <input value={oracleSigPaste} onChange={(e) => setOracleSigPaste(e.target.value.replace(/[^0-9a-fA-F]/g, '').toLowerCase())} placeholder="resolver signature, 128 hex characters" spellCheck={false} className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 font-mono text-[12px] text-white" />
            </div>
          )}
        </div>
      )}

      {/* WHAT this transaction actually consumes. buildUnsignedSpend takes ONE utxo, so a
          multi-coin address needs one claim per coin - stated here, because a holder who
          believes one claim swept the address reads the remainder as lost funds. */}
      <div className="rounded-xl border border-white/10 light:border-slate-200 bg-transparent light:bg-slate-50 p-3">
        <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600 mb-1.5">This transaction spends</div>
        {firstUtxo ? (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <span className="font-mono text-[11px] text-gray-300 light:text-slate-700 break-all min-w-0">{String(firstUtxo.txid || '').slice(0, 20)}…:{firstUtxo.index}</span>
              <span className="shrink-0 tabular-nums text-[12px] font-bold text-kaspa-green">
                {utxoAmount
                  ? `${sompiToKas(utxoAmount.toString()).toLocaleString(undefined, { maximumFractionDigits: 8 })} KAS`
                  : 'amount unreadable'}
              </span>
            </div>
            {utxoList.length > 1 && (
              <p className="text-[11px] text-[#f7f8fa]/90 mt-2 leading-relaxed">
                This address holds {utxoList.length} separate coins, and one transaction spends exactly ONE of them: the first, shown above. The others stay locked and claimable - run this claim again for each of them.
              </p>
            )}
          </>
        ) : (
          <p className="text-[11.5px] text-gray-400 light:text-slate-600 leading-relaxed">No spendable coin is loaded for this address yet.</p>
        )}
      </div>

      <div>
        <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600 mb-1">Destination address (where the funds go)</div>
        <input
          value={destAddr}
          onChange={(e) => { if (!CONTINUATION_RECOVERY_CLOSED[kind] && kind !== 'keep' && kind !== 'winner_bound' && kind !== 'escrow_bound') setDestAddr(e.target.value); }}
          readOnly={kind === 'keep' || !!CONTINUATION_RECOVERY_CLOSED[kind]}
          disabled={!!CONTINUATION_RECOVERY_CLOSED[kind]}
          placeholder="kaspa:..."
          spellCheck={false}
          className="w-full rounded-xl border border-white/10 light:border-slate-300 bg-black/40 light:bg-slate-50 px-3 py-2 text-[12px] font-mono text-white light:text-slate-800 placeholder:text-gray-500 outline-none focus:border-kaspa-green/40 disabled:cursor-not-allowed disabled:opacity-50"
        />
        <p className="text-[11px] text-gray-500 light:text-slate-600 mt-1">{CONTINUATION_RECOVERY_CLOSED[kind]
          ? CONTINUATION_RECOVERY_CLOSED[kind]
          : bakedFee != null
          ? `Output value is the coin minus the fee baked into the script (${bakedFee.toString()} sompi). A different fee or, for a refreshing lock, a different address is rejected by the script.`
          : `Output value is derived as the UTXO amount minus the network fee (${Number(DEFAULT_FEE_SOMPI)} sompi to start; if the node's relay policy rejects that as too low, the spend is rebuilt and re-signed with exactly the fee the node demands, within a hard ceiling). The signature commits the output, so it cannot be redirected.`}
        </p>
      </div>

      {/* Branch operands. */}
      {needsPreimage && (
        <div>
          <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600 mb-1">Revealed secret / preimage (hex)</div>
          <input
            value={preimage}
            onChange={(e) => setPreimage(e.target.value)}
            placeholder={kit.revealed_secret ? 'prefilled from your kit' : 'hex of the secret the script commits to'}
            spellCheck={false}
            className="w-full rounded-xl border border-white/10 light:border-slate-300 bg-black/40 light:bg-slate-50 px-3 py-2 text-[12px] font-mono text-white light:text-slate-800 placeholder:text-gray-500 outline-none focus:border-kaspa-green/40"
          />
        </div>
      )}
      {usesLockTime && (
        <LabeledInput label="Locktime (DAA / CLTV operand)" value={lockTime} onChange={setLockTime} placeholder="required for this CLTV branch" />
      )}
      {usesSequence && (
        <LabeledInput label="Sequence (CSV relative-locktime operand)" value={sequence} onChange={setSequence} placeholder="required for this CSV branch" />
      )}

      {/* Channel cooperative close: the second party's signature, verified here. */}
      {isChannelClose && (
        <div className="rounded-xl border border-white/10 light:border-slate-200 bg-transparent light:bg-slate-50 p-3 space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-gray-400 light:text-slate-500">
            <Users size={12} className="text-kaspa-green shrink-0" /> Both parties sign this close
          </div>
          {channelKeys && channelKeys.error ? (
            <p className="text-[12px] text-red-300 leading-relaxed">{channelKeys.error}</p>
          ) : channelSighash ? (
            <>
              <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600">Sighash - the exact message both parties sign</div>
              <div className="text-[11px] font-mono text-kaspa-green break-all">{channelSighash}</div>
              <input
                value={peerSig}
                onChange={(e) => setPeerSig(e.target.value)}
                placeholder="the OTHER party's 128-hex signature over the sighash above"
                spellCheck={false}
                autoComplete="off"
                className="w-full rounded-xl border border-white/10 light:border-slate-300 bg-black/40 light:bg-white px-3 py-2 text-[11px] font-mono text-white light:text-slate-800 placeholder:text-gray-500 outline-none focus:border-kaspa-green/40"
              />
              {peerState && peerState.ok && (
                <p className="text-[11px] text-kaspa-green leading-snug">
                  Verified against party {peerState.xonly === channelKeys.p1 ? '1' : '2'}&apos;s committed key. Your own key signs the other seat when you press Sign &amp; broadcast or Sign &amp; export.
                </p>
              )}
              {peerState && !peerState.ok && !peerState.empty && (
                <p className="text-[11px] text-red-300 leading-snug">{peerState.error}</p>
              )}
              <p className="text-[11px] text-gray-500 light:text-slate-600 leading-snug">
                The script releases this branch only on BOTH party signatures, so a single key cannot close the channel. Ask the other party for their signature over this exact sighash, never for their private key. If they will not sign, the funder&apos;s refund branch opens after the timeout.
              </p>
            </>
          ) : (
            <p className="text-[12px] text-gray-400 light:text-slate-600 leading-relaxed">
              The exact sighash both parties must sign appears here once a spendable coin is found and the destination address above is set (the sighash commits both).
            </p>
          )}
        </div>
      )}

      {/* Multisig m-of-n co-signature collection (multi-party plan I2): the quorum is
          read from the ON-CHAIN redeem script; the panel shows the EXACT sighash every
          member signs (computed locally from the UTXO + destination + fee above) and
          validates each pasted signature here, before assembly. */}
      {quorumKind && msParsed && msParsed.error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/[0.06] p-3 text-[12px] text-red-300 leading-relaxed">
          This multisig redeem script could not be parsed, so it is not a supported multisig for this
          flow: {msParsed.error}
        </div>
      )}
      {quorumKind && msParsed && !msParsed.error && (
        <div className="space-y-2">
          {msSighash ? (
            <MultisigCosignPanel
              required={msParsed.required}
              total={msParsed.total}
              members={msParsed.members}
              signedXonlys={(msLive && msLive.signedXonlys) || []}
              sighashHex={msSighash}
              lockTime={kind === 'timedecay' && branch === 'after' ? Number(lockTime || 0) : 0}
              sequence={0}
              destination={dest}
              feeSompi={Number(DEFAULT_FEE_SOMPI)}
              cosigText={cosigText}
              onCosigText={setCosigText}
              busy={busy}
              errors={(msLive && msLive.errors) || []}
              context="offline"
              signingRequestJson={msRequest ? encodeSigningRequest(msRequest) : null}
            />
          ) : (
            <div className="rounded-xl border border-white/10 light:border-slate-200 bg-white/[0.02] light:bg-slate-50 p-3 text-[12px] text-gray-400 light:text-slate-600 leading-relaxed">
              This is a {msParsed.required}-of-{msParsed.total} multisig. The exact sighash the co-signers
              must sign appears here once a spendable UTXO is found and the destination address above is
              set (the sighash commits both).
            </div>
          )}
          <p className="text-[11px] text-gray-500 light:text-slate-600 leading-snug">
            Your own key signs its member seat when you press Sign &amp; broadcast / Sign &amp; export -
            paste only the OTHER members&apos; signatures above. Exactly {msParsed.required} validated
            signatures are assembled, in the redeem script&apos;s member order.
          </p>
        </div>
      )}

      <div>
        <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600 mb-1.5">How will you sign?</div>
        <p className="text-[11px] text-gray-500 light:text-slate-600 leading-relaxed">
          {canUseDevKey
            ? 'A key is already loaded in this browser. It signs locally and is never transmitted. For anything you would not keep in this browser, use the cold-recovery tool.'
            : 'This page does not take a private key. Open the cold-recovery tool, paste the recovery kit there, and sign on a machine you control.'}
        </p>
        <a href="/tools/cold-recovery/" className="mt-2 inline-flex text-[12px] font-semibold text-[#49eacb] hover:underline">
          Open the cold-recovery tool
        </a>
      </div>

      {/* Actions: broadcast OR export (offline). Both carry the pre-flight gate, so a button
          is never enabled for a claim that cannot complete. On a legacy non-mainnet kit there
          is no reachable node, so Sign & broadcast is additionally disabled. */}
      <div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <Button
            shimmer
            onClick={() => run('broadcast')}
            disabled={actionsDisabled || !canBroadcastInBrowser}
            className="w-full"
            title={blockReason || (!canBroadcastInBrowser ? 'This service is Kaspa-only; a legacy kit from another network cannot be broadcast here.' : 'Build, sign locally, and broadcast')}
          >
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} Sign &amp; broadcast
          </Button>
          <button
            onClick={() => run('export')}
            disabled={actionsDisabled}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl font-bold text-sm border border-kaspa-green/30 bg-kaspa-green/[0.06] text-kaspa-green disabled:opacity-40 disabled:cursor-not-allowed hover:bg-kaspa-green/[0.12] transition-all"
            title={blockReason || 'Sign locally and export the signed tx JSON'}
          >
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Sign &amp; export
          </button>
        </div>
        {blockReason && (
          <p className="mt-2 rounded-xl border border-white/10 light:border-slate-200 status-info px-3 py-2 text-[11.5px] leading-relaxed">
            <span className="font-semibold">Not ready yet: </span>{blockReason}
          </p>
        )}
        {!blockReason && !canBroadcastInBrowser && (
          <p className="mt-2 text-[11px] text-gray-500 light:text-slate-600 leading-relaxed">
            {networkLabel(kit.network)} has no public node a browser can broadcast to. Use <span className="text-gray-300 light:text-slate-600 font-semibold">Sign &amp; export</span> (signed locally, never transmitted) and submit the transaction from a Kaspa node CLI, a block explorer, or the cold-recovery tool below.
          </p>
        )}
      </div>

      {status && (
        <div className={`rounded-xl border p-3 text-[12px] leading-relaxed ${status.kind === 'ok' ? 'border-kaspa-green/30 bg-kaspa-green/[0.06] text-kaspa-green' : status.kind === 'err' ? 'border-red-500/30 bg-red-500/[0.06] text-red-300' : 'border-white/10 light:border-slate-200 status-info text-gray-300 light:text-slate-600'}`}>
          {status.msg}
          {result?.txid && (
            <a href={explorerTxUrl(result.txid, kit.network)} target="_blank" rel="noreferrer" className="block mt-1 font-mono break-all underline">{result.txid}</a>
          )}
        </div>
      )}
      {result?.json && (
        <div>
          <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600 mb-1">Signed transaction (broadcast elsewhere)</div>
          <textarea readOnly value={result.json} rows={4} className="w-full rounded-xl border border-white/10 light:border-slate-300 bg-black/40 light:bg-slate-50 px-3 py-2 text-[10.5px] font-mono text-gray-300 light:text-slate-700 outline-none resize-y" />
        </div>
      )}

      {/* Cold/offline tool. The cold tool is a STANDALONE static page (served outside the SPA),
          so use a real anchor, not a router Link. It is one self-contained HTML file: once saved
          it runs offline from your own disk against any Kaspa node, with no Covex frontend or
          backend in the loop. It is served by Covex today (no mirror outside Covex infrastructure
          is published yet), so a local copy is the guarantee: save it now. */}
      <div className="pt-1 space-y-2">
        <a href="/tools/cold-recovery/" target="_blank" rel="noreferrer" className="flex items-center justify-center gap-1.5 py-2 rounded-xl border border-white/10 light:border-slate-200 bg-white/[0.03] light:bg-slate-50 text-[12px] font-semibold text-gray-300 light:text-slate-600 hover:border-kaspa-green/30 hover:text-kaspa-green transition-colors">
          <Snowflake size={13} className="shrink-0" /> Fully offline? Use the standalone cold-recovery tool
        </a>
        <a
          href="/tools/cold-recovery/"
          target="_blank"
          rel="noreferrer"
          className="flex items-start sm:items-center justify-center gap-1.5 py-2 px-3 rounded-xl border border-kaspa-green/30 light:border-kaspa-green/40 bg-kaspa-green/[0.06] text-[12px] font-semibold text-kaspa-green hover:bg-kaspa-green/[0.12] transition-colors text-left sm:text-center"
        >
          <ExternalLink size={13} className="shrink-0 mt-0.5 sm:mt-0" /> Save the recovery tool to your own disk now - one self-contained file that keeps working offline even if Covex is permanently down
        </a>
      </div>
    </div>
  );
}

function LabeledInput({ label, value, onChange, placeholder }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600 mb-1">{label}</div>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        className="w-full rounded-xl border border-white/10 light:border-slate-300 bg-black/40 light:bg-slate-50 px-3 py-2 text-[12px] font-mono text-white light:text-slate-800 placeholder:text-gray-500 outline-none focus:border-kaspa-green/40"
      />
    </div>
  );
}

// Treat the secret as hex if it looks like hex; otherwise encode the UTF-8 bytes.
// An EMPTY secret is refused outright: pushData() encodes a zero-length value as OpFalse, and a
// zero-length Uint8Array is TRUTHY, so buildSatisfier's own need() guard waves it through. The
// result used to be a transaction that built, signed and broadcast, and that the node always
// rejected. Nothing downstream can catch this, so it is caught here.
function hexOrUtf8(s) {
  const t = String(s || '').trim().replace(/^0x/i, '');
  if (t.length === 0) {
    throw new Error('This branch must reveal the secret the script commits to; an empty value is not a secret and would build a transaction the network rejects.');
  }
  if (t.length % 2 === 0 && /^[0-9a-fA-F]+$/.test(t)) {
    const out = new Uint8Array(t.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(t.substr(i * 2, 2), 16);
    return out;
  }
  return new TextEncoder().encode(String(s || ''));
}

export default function Recover() {
  const [raw, setRaw] = useState('');
  // The landing state has TWO independent inputs, so it has TWO error slots: a message
  // renders beside the box that produced it. A single shared slot at the bottom of the page
  // put "could not read that as JSON" several screens below the paste box, where the person
  // who caused it never saw it.
  const [lookupError, setLookupError] = useState('');
  const [kitError, setKitError] = useState('');
  const [kit, setKit] = useState(null);
  const [txid, setTxid] = useState('');
  const [looking, setLooking] = useState(false);
  const [bal, setBal] = useState({ loading: false, kas: null, error: null, available: false, utxos: null });

  // When a kit loads, confirm the locked balance + UTXOs (read-only): this site's own node first,
  // a PUBLIC Kaspa node when this site cannot answer, so the check survives this site being down.
  useEffect(() => {
    if (!kit?.address || !hasPublicApi(kit.network)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
      setBal({ loading: false, kas: null, error: null, available: false, utxos: null });
      return undefined;
    }
    const ac = new AbortController();
    setBal({ loading: true, kas: null, error: null, available: true, utxos: null });
    (async () => {
      try {
        const [sompi, utxos] = await Promise.all([
          fetchAddressBalanceSompi(kit.address, kit.network, ac.signal),
          fetchAddressUtxos(kit.address, kit.network, ac.signal).catch(() => null),
        ]);
        setBal({ loading: false, kas: sompiToKas(sompi), error: null, available: true, utxos });
      } catch (e) {
        if (e.name !== 'AbortError') setBal({ loading: false, kas: null, error: 'Could not reach a Kaspa node for this network right now.', available: true, utxos: null });
      }
    })();
    return () => ac.abort();
  }, [kit]);

  const loadFromText = (text) => {
    setKitError('');
    let obj;
    try { obj = JSON.parse(text); }
    catch { setKitError('Could not read that as JSON. Paste the full contents of your covex-recovery-*.json file.'); return; }
    const n = normalizeKit(obj);
    if (!n || (!n.redeem_script_hex && !n.address)) {
      setKitError('That JSON does not look like a Covex recovery kit (no redeem script or P2SH address found).');
      return;
    }
    setKit(n);
  };

  const onFile = (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const r = new FileReader();
    r.onload = () => { const t = String(r.result || ''); setRaw(t); loadFromText(t); };
    r.readAsText(f);
  };

  // THIS IS THE BREAK-GLASS PAGE, so the lookup tries every id shape before it
  // tells someone their covenant does not exist. The index stores ids both bare
  // ('<hash>') and as an outpoint ('<hash>:0'), /covenants/<id> is an exact match,
  // and links into this page have arrived in both spellings, so a single-shape
  // lookup reported "Covenant not found" for covenants that were plainly there.
  //
  // The argument goes through covenantIdArg because this handler is reachable
  // three ways (the button, Enter in the field, the ?id= deep link) and one of
  // them used to hand it a click event: String(event) is "[object Object]", so
  // the button asked for /covenants/%5Bobject%20Object%5D and reported "not
  // found" for every input while Enter on the same value worked.
  const lookup = async (idArg) => {
    const id = covenantIdArg(idArg, txid);
    if (!id) return;
    setLooking(true); setLookupError('');
    try {
      for (const candidate of covenantIdCandidates(id)) {
        const r = await fetch(apiUrl(`/covenants/${encodeURIComponent(candidate)}`));
        const c = await r.json();
        const n = normalizeKit(c);
        if (n && n.address) { setKit(n); setLooking(false); return; }
      }
      setLookupError('Covenant not found, or it has no recovery data on record. Paste your saved kit instead.');
    } catch {
      setLookupError('Lookup failed (the Covex API may be unreachable). That is exactly when your saved kit matters - paste it instead.');
    }
    setLooking(false);
  };

  // Deep link: /recover?id=<txid> (e.g. from a covenant's Recover button) auto-loads that covenant.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const id = p.get('id') || p.get('txid');
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
    if (id) { setTxid(id); lookup(id); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const kind = canonicalKindBase(kit?.redeem_kind) || '';
  const kindLabel = kind || 'unknown';
  const recoveryBranch = useMemo(() => {
    const search = typeof window === 'undefined' ? '' : window.location.search;
    const intent = readRecoveryIntent(search);
    const allowed = (KIND_BRANCHES[kind] || []).map((item) => item.value);
    return validateRecoveryIntent(intent, kind, allowed).branch || '';
  }, [kind]);
  const hint = KIND_HINTS[kind] || KIND_HINTS.unknown;

  return (
    <div className="relative mx-auto max-w-5xl px-5 pb-24 sm:px-8">
      <div className="relative z-10">
        {/* ICONOGRAPHY RULING: the 20px ring-buoy in a 44px tinted tile decorated the
            heading and said nothing the heading did not. It is gone; the word stays. */}
        {/* MEASURE. The heading and the lede are held to ~62 and ~76 characters while the
            page itself is wide, because a line of text that runs the full 1024px is not
            "using the space", it is unreadable. The width buys the two-column step below. */}
        <header className="max-w-3xl pt-10 sm:pt-14">
          <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">Recover</p>
          <h1 className="h-display text-white light:text-slate-900">Recover funds from a <span className="text-kaspa-green light:text-teal-700">covenant</span>.</h1>
          <p className="lede mt-5 max-w-2xl">Paste the redeem script and the witness this lock asks for. This browser signs the spend. The chain checks the script. This page does not receive a key.</p>
          <div className="cx-recover-scope mt-7 grid max-w-[48rem] grid-cols-1 gap-3 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <div className="cx-glass p-5">
              <p className="mb-3 text-[13px] font-semibold uppercase tracking-[0.14em] text-[#8b919a]">This page can spend</p>
              <p className="text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">
                Locks that ask for your key, a hash, a time lock, output age, a sealed payment, a two-key channel, several keys, a dead man&apos;s switch, a time-decaying lock, a conditional outcome or a ticket refund.
              </p>
            </div>
            <div className="cx-glass cx-note-amber p-5">
              <p className="mb-2 text-[13px] font-semibold uppercase tracking-[0.14em] text-[#8b919a]">Closed for now</p>
              <p className="text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">Pay list, refreshing lock, pay one key, and two-key escrow stay closed until output binding is on.</p>
            </div>
          </div>
        </header>

        {!kit ? (
          <div className="mt-8 space-y-10">
            <Step
              n={1}
              title="Find your covenant"
              hint="Both options load the redeem script for your covenant. The saved kit still works when Covex is down."
            >
              {/* TWO WAYS IN, SIDE BY SIDE. These are alternatives, not a sequence, and
                  stacking them read as one long queue of small boxes down a narrow strip
                  with the rest of the screen empty. On lg they sit as a pair, which is what
                  "either way loads the same thing" actually looks like. They stack below
                  that, so the phrasing of each note stays true in both layouts (this is why
                  neither says "below" any more). */}
              {/* ONE surface split by a rule, not two cards in an equal-height grid.
                  Two cards stretched to match left a 131px hole in the shorter one,
                  measured; a divider lets each column simply be as tall as it is. */}
              <div className="rounded-2xl border border-white/10 light:border-slate-200 bg-white/[0.02] light:bg-white p-5 sm:p-6">
              <div className="grid lg:grid-cols-2">
              {/* Lookup by tx id (works while the API is reachable).
                  min-w-0 on both columns is load-bearing, not decoration: a grid item's
                  min-width is auto, so the textarea's intrinsic size (cols defaults to 20)
                  became the column's floor and forced a 358px track inside a 301px grid at
                  375px wide. Measured: the card's right edge sat at 359 and the column ran
                  to 395, clipped rather than scrolled, so the paste box lost its right edge
                  on a phone. */}
              <div className="min-w-0 lg:pr-7">
                <div className="label-xs text-gray-400 light:text-slate-600 mb-2.5">Look up by transaction id</div>
                {/* field-shell: this row is the field (icon + input + button), so it
                    owns the border. Without the class, light mode paints the inner
                    input its own hard border and fill, which drew a box inside a box
                    inside the card. See .field-shell in index.css. */}
                <div className="field-shell flex items-center gap-2 rounded-xl border border-white/10 light:border-slate-300 bg-black/40 light:bg-slate-50 px-3 py-2 focus-within:border-kaspa-green/40">
                  <Search size={15} className="text-gray-400 shrink-0" />
                  <input
                    value={txid}
                    onChange={(e) => setTxid(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') lookup(); }}
                    placeholder="covenant tx id"
                    className="flex-1 min-w-0 bg-transparent text-sm text-white light:text-slate-800 placeholder:text-gray-500 outline-none font-mono"
                  />
                  {/* Wrapped, never bound bare: Button spreads props straight onto the
                      <button>, so binding the handler itself passes the click event as the id. */}
                  <Button size="sm" onClick={() => lookup()} disabled={!txid.trim() || looking} className="shrink-0">
                    {looking ? 'Looking…' : 'Look up'}
                  </Button>
                </div>
                {lookupError && (
                  <div className="mt-2 rounded-xl border border-white/[0.08] bg-[#10131a] p-3 text-[12px] text-[#f7f8fa] flex items-start gap-2 leading-relaxed">
                    <AlertTriangle size={14} className="shrink-0 mt-0.5" /> {lookupError}
                  </div>
                )}
                <p className="body-xs text-gray-500 light:text-slate-600 mt-3">Convenient when Covex is online. If it is down, use your saved kit instead.</p>
              </div>

              {/* Paste / upload saved kit (works fully offline).
                  The rule is a left border at lg and a top border below it. The colour
                  utilities carry no variant of their own because a border-COLOUR class
                  paints nothing until some border-WIDTH class turns an edge on, which
                  keeps this to one flat set of classes instead of stacked light:lg:. */}
              <div className="min-w-0 mt-7 pt-7 border-t lg:mt-0 lg:pt-0 lg:border-t-0 lg:pl-7 lg:border-l border-white/[0.07] light:border-slate-200">
                <div className="flex items-center justify-between mb-2.5 gap-2 flex-wrap">
                  <div className="label-xs text-gray-400 light:text-slate-600">Paste your recovery kit</div>
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-kaspa-green cursor-pointer hover:text-kaspa-green/80">
                    <Upload size={12} className="shrink-0" /> Upload .json
                    <input type="file" accept="application/json,.json" onChange={onFile} className="hidden" />
                  </label>
                </div>
                <textarea
                  value={raw}
                  onChange={(e) => setRaw(e.target.value)}
                  placeholder='Paste the contents of your covex-recovery-*.json file here'
                  rows={5}
                  className="w-full flex-1 min-h-[112px] rounded-xl border border-white/10 light:border-slate-300 bg-black/40 light:bg-slate-50 px-3 py-2.5 text-[11px] font-mono text-white light:text-slate-800 placeholder:text-gray-500 outline-none focus:border-kaspa-green/40 resize-y"
                />
                {kitError && (
                  <div className="mt-2 rounded-xl border border-white/[0.08] bg-[#10131a] p-3 text-[12px] text-[#f7f8fa] flex items-start gap-2 leading-relaxed">
                    <AlertTriangle size={14} className="shrink-0 mt-0.5" /> {kitError}
                  </div>
                )}
                <Button shimmer onClick={() => loadFromText(raw)} disabled={!raw.trim()} className="mt-3 w-full">
                  Load recovery kit
                </Button>
                <p className="body-xs text-gray-500 light:text-slate-600 mt-3">No kit yet? Open any of your covenants on Covex, use <span className="text-gray-300 light:text-slate-700 font-semibold">Recover</span>, then Download recovery kit, and keep it somewhere safe.</p>
              </div>
              </div>
              </div>
            </Step>

            <details className="rounded-2xl border border-kaspa-green/20 bg-kaspa-green/[0.05] p-5 sm:px-6 sm:py-4">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2.5 text-kaspa-green font-bold text-base outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50 [&::-webkit-details-marker]:hidden">
                <ShieldCheck size={17} className="shrink-0" /> DAG-enforced, not Covex-enforced
              </summary>
              <p className="mt-3 max-w-[76ch] text-sm text-gray-300 light:text-slate-600 leading-relaxed">
                Every Covex covenant is a script-locked P2SH commitment on Kaspa. The DAG itself enforces the spend
                rules; Covex only helps build transactions and holds no keys of any kind. For deterministic kinds, your redeem script and your own key(s) settle through <span className="text-white light:text-slate-900 font-semibold">any Kaspa node</span> even if
                Covex disappears. Co-signed kinds (resolver-attested) additionally need the deployer-bound
                external resolver's half-signature or a revealed secret until any CSV timeout refund branch opens. This page never
                transmits a private key and signs every spend in your browser.
              </p>
            </details>

            {/* I8: the co-signer verify-then-sign surface. A remote multisig member
                who was handed a portable signing request needs NO kit and NO Covex
                record - they verify the request in this browser and sign their seat. */}
            {/* No hint line here on purpose: CosignRequestPanel opens with its own
                paragraph explaining exactly this, and a second one above it would say
                the same thing twice in two type sizes. */}
            <section className="space-y-4">
              <h2 className="h-section text-white light:text-slate-900">Signing for someone else?</h2>
              <CosignRequestPanel />
            </section>
          </div>
        ) : (
          <div className="mt-10 space-y-12">
            <button onClick={() => { setKit(null); setLookupError(''); setKitError(''); }} className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-400 hover:text-kaspa-green transition-colors">
              <ArrowLeft size={13} className="shrink-0" /> Load a different kit
            </button>

            <Step
              n={1}
              title="The covenant"
              hint="These values are the covenant. Keep a copy: with the redeem script and your key, any Kaspa node can settle it."
            >
              <div className="rounded-2xl border border-white/10 light:border-slate-200 bg-white/[0.02] light:bg-white p-5 space-y-3.5">
                <div className="flex items-center gap-2.5 mb-0.5">
                  <span className="label-xs text-kaspa-green">{kindLabel}</span>
                </div>
                <CopyRow label="P2SH address (where the funds are locked)" value={kit.address} />
                <CopyRow label="Redeem script (hex)" value={kit.redeem_script_hex} />
                {kit.script_hash && <CopyRow label="Stored field, not the 32-byte lock hash" value={kit.script_hash} />}
                {kit.oracle_pubkey && <CopyRow label="Bound resolver x-only pubkey" value={kit.oracle_pubkey} />}
                {!kit.redeem_script_hex && (
                  <div className="rounded-xl border border-white/[0.08] bg-[#10131a] p-2.5 text-[11px] text-[#f7f8fa] leading-relaxed">
                    This kit has no redeem script (the covenant was created elsewhere and not claimed on Covex). You need the original redeem script from whoever built it to spend the funds.
                  </div>
                )}
                <div className="flex flex-wrap gap-3 pt-1">
                  {kit.address && (
                    <a href={explorerAddressUrl(kit.address, kit.network)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-kaspa-green hover:underline">
                      View funds on explorer <ExternalLink size={11} className="shrink-0" />
                    </a>
                  )}
                  {kit.tx_id && (
                    <a href={explorerTxUrl(kit.tx_id, kit.network)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-kaspa-green hover:underline">
                      Deploy transaction <ExternalLink size={11} className="shrink-0" />
                    </a>
                  )}
                </div>
              </div>
            </Step>

            <Step
              n={2}
              title="The coins locked here"
              hint="Read from the Covex node, or a public node when Covex cannot answer. The explorer link above works even if Covex is down."
            >
              {bal.available ? (
                <div className="rounded-2xl border border-kaspa-green/25 bg-kaspa-green/[0.05] p-5">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 label-xs text-gray-400 light:text-slate-600 mb-2.5">
                    <span className="inline-flex items-center gap-2"><Coins size={13} className="text-kaspa-green shrink-0" /> Funds locked here</span>
                    <span className="sm:ml-auto normal-case tracking-normal text-[10px] text-gray-500">Read from the Covex node, or a public node if it is down</span>
                  </div>
                  {bal.loading && <div className="flex items-center gap-2 text-sm text-gray-400"><Loader2 size={14} className="animate-spin text-kaspa-green shrink-0" /> Checking the DAG…</div>}
                  {bal.error && <div className="text-[12px] text-[#f7f8fa] leading-relaxed">{bal.error} You can still verify on the explorer above.</div>}
                  {bal.kas != null && (
                    <div>
                      <div className="num-display text-kaspa-green break-words">
                        {bal.kas.toLocaleString(undefined, { maximumFractionDigits: 4 })} <span className="text-sm font-bold">KAS</span>
                      </div>
                      <div className="body-xs text-gray-400 light:text-slate-600 mt-2">
                        {bal.kas > 0
                          ? 'Confirmed locked at this address, ready to redeem with the script + your key.'
                          : 'This address holds 0 KAS now - the covenant appears already settled (or not yet funded).'}
                      </div>
                    </div>
                  )}
                  {Array.isArray(bal.utxos) && bal.utxos.length > 0 && (
                    <div className="mt-3 pt-3 border-t border-white/[0.06] light:border-slate-200">
                      <div className="text-[10px] uppercase tracking-wider text-gray-500 light:text-slate-600 mb-1.5">Coins at this address ({bal.utxos.length} UTXO{bal.utxos.length === 1 ? '' : 's'})</div>
                      <div className="space-y-1">
                        {bal.utxos.slice(0, 6).map((u, i) => (
                          <div key={`${u.txid}:${u.index}`} className="flex items-center justify-between gap-2 text-[10.5px]">
                            <span className="font-mono text-gray-400 light:text-slate-500 truncate flex-1 min-w-0">
                              {i === 0 && <span className="text-kaspa-green font-bold not-italic">1st, </span>}
                              {String(u.txid || '').slice(0, 16)}…:{u.index}
                            </span>
                            <span className="shrink-0 tabular-nums text-gray-200 light:text-slate-700">
                              {u.amountSompi == null ? 'amount unreadable' : `${sompiToKas(u.amountSompi).toLocaleString(undefined, { maximumFractionDigits: 4 })} KAS`}
                              {u.daaScore != null ? <span className="text-gray-500">, DAA {u.daaScore.toLocaleString()}</span> : null}
                            </span>
                          </div>
                        ))}
                        {bal.utxos.length > 6 && <div className="text-[10px] text-gray-500">+ {bal.utxos.length - 6} more</div>}
                      </div>
                      {bal.utxos.length > 1 && (
                        <p className="text-[11px] text-[#f7f8fa]/90 mt-2 leading-relaxed">
                          One claim spends ONE coin: the first in this list. The rest stay locked and claimable, so repeat the claim below once per coin.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-2xl border border-white/10 light:border-slate-200 bg-white/[0.02] light:bg-white p-5">
                  <div className="flex items-center gap-2 label-xs text-gray-400 light:text-slate-600 mb-2.5">
                    <Coins size={13} className="text-gray-500 shrink-0" /> Balance check unavailable
                  </div>
                  <p className="max-w-[76ch] text-sm text-gray-300 light:text-slate-600 leading-relaxed">
                    {kit.address
                      ? <>There is no public node this page can read for {networkLabel(kit.network) || 'this kit’s network'}, so it cannot show you the balance or the coins. Nothing is wrong with your covenant: the redeem script above is still exactly what settles it. Check the address on the explorer link above, or use the standalone cold-recovery tool, which reads from whichever node you point it at.</>
                      : 'This kit carries no P2SH address, so there is no address to read a balance for. The redeem script above is still exactly what settles the covenant.'}
                  </p>
                </div>
              )}
            </Step>

            <Step
              n={3}
              title="Claim them"
              hint={CONTINUATION_RECOVERY_CLOSED[kind] || "Built and signed entirely in this browser, then broadcast through the Covex node (or a public node when Covex is down), or exported for you to submit elsewhere. Your key is never transmitted."}
            >
              <ClaimFlow
                kit={kit}
                utxos={bal.utxos}
                utxoStatus={{ loading: bal.loading, error: bal.error, available: bal.available }}
                initialBranch={recoveryBranch}
              />
            </Step>

            {/* What the rule means, for orientation. */}
            <div className="rounded-2xl border border-white/10 light:border-slate-200 bg-white/[0.02] light:bg-white p-5">
              <div className="label-xs text-gray-400 light:text-slate-600 mb-2.5">What this covenant&apos;s rule means</div>
              <p className="max-w-[76ch] text-sm text-gray-300 light:text-slate-600 leading-relaxed"><span className="text-white light:text-slate-900 font-semibold">{kindLabel}:</span> {hint}</p>
              <p className="body-xs max-w-[76ch] text-gray-500 light:text-slate-600 mt-4 pt-4 border-t border-white/[0.06] light:border-slate-200">
                {CONTINUATION_RECOVERY_CLOSED[kind]
                  ? CONTINUATION_RECOVERY_CLOSED[kind]
                  : <>The claim builder above assembles the spend with kaspa-wasm and signs it in your browser; your key never leaves it. Submitting hands that finished transaction to Covex&apos;s node first, and to a public Kaspa node when Covex cannot take it, so the claim still works when Covex is down. Nothing here needs Covex to agree: the covenant rule is enforced by the chain, and Sign &amp; export gives you the same signed transaction to submit anywhere. For a fully air-gapped flow, use the <a href="/tools/cold-recovery/" target="_blank" rel="noreferrer" className="text-kaspa-green hover:underline">standalone cold-recovery tool</a>.</>}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
