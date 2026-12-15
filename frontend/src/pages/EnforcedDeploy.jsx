/* eslint-disable react-refresh/only-export-components -- this module intentionally co-exports its component(s) with related constants/hooks/helpers (e.g. a Provider plus its useX hook). That only affects dev Fast Refresh granularity, never the production build or tests; splitting these into separate files is not warranted here. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams, Link, useNavigate } from 'react-router-dom';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { verifyAndSignSpend, canonicalKindBase } from '../lib/redeemer/covenantRedeemer';
import { spendPlanSighashHex } from '../lib/redeemer/spendSighash';
import { parseMultisigRedeem, collectQuorum } from '../lib/multiparty/multisigSpend';
import { signingRequestFromSpendPlan, encodeSigningRequest, normalizeCosigEntries } from '../lib/multiparty/signingRequest';
import { isAccepted, requireAcceptance } from '../lib/legalGate';
import MultisigCosignPanel from '../components/MultisigCosignPanel';
import { ShieldCheck, Lock, KeyRound, Clock, Users, Loader2, ExternalLink, Copy, Check, Download, ArrowLeftRight, Network, HeartPulse, Timer, Hourglass, Scale, Gavel, Palette, Share2, AlertTriangle, Plus, X } from '../lib/routeIcons.js';
import { useWallet, getCurrentNetwork } from '../components/WalletContext';
import { buildDeploySignatures } from '../lib/deploySignatures';
// covexbot 2026-11-23: the signer loads on demand (like WalletContext), so the entry never
// modulepreloads walletSigner (overlay gate: 'walletSigner' must not be in index.html).
import { intendedDeployRedeemHex, fundingKeyXonly } from '../lib/redeemer/intendedDeployRedeem';
// Re-exported for the never-leaks-the-key pin test (EnforcedDeploy.test.jsx imports it
// from this page module); the implementation lives in lib/deploySignatures.js.
export { buildDeploySignatures };
import DeployDisclosure from '../components/DeployDisclosure';
import ShareEmbedModal from '../components/ShareEmbedModal';
import Badge from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { toast } from '../components/ToastContext';
import { enforcementSummary, redeemRefusalCopy } from '../lib/enforcement-copy';
import { localRecordUnsaved, unsavedRecordMessage } from '../lib/ledger/broadcastRecord';
import { isMainnet as isMainnetNetwork } from '../lib/network';
import { MAINNET_CAPABLE_KINDS, DEV_WALLET_KINDS, NONCUSTODIAL_TESTNET_KINDS } from '../lib/multiparty/deployGating';
import { validateMultisigConfig, clampRequired, MIN_MEMBERS, MAX_MEMBERS } from '../lib/multiparty/multisigMembers';
import { validateDeadmanConfig, buildDeadmanRedeemSpec, deadmanScheduleSummary } from '../lib/multiparty/deadman';
import { isNoncustodialSpendKind, EXTERNAL_BRANCH_OPTIONS } from '../lib/multiparty/noncustodialSpend';
import { commitmentHex, outputBindingClosed, preparedKindClosed } from '../lib/deployLocks.js';
import { apiUrl } from '../lib/apiBase';
import { pacedFetch } from '../lib/edgeReadPace.js';
import { spendStep } from '../lib/spendStep.js';
import ClaimSite from '../components/ClaimSite.jsx';
import { ChainId } from '../components/ChainId.jsx';

// The on-chain-enforced covenant primitives (covenant_builder), plus the parimutuel
// conditional-outcome covenant, which is itself settled on-chain by conjoined oracle covenants.
const KINDS = [
  { id: 'singlesig', label: 'Single-key', icon: KeyRound, blurb: 'Funds lock to a script hash, spendable only by your key. The minimal real covenant.' },
  { id: 'hashlock', label: 'Hashlock', icon: Lock, blurb: 'Release requires revealing a secret preimage plus a signature. The HTLC building block.' },
  { id: 'timelock', label: 'Timelock', icon: Clock, blurb: 'Funds are spendable only once the DAA score reaches the unlock point. Vesting, dispute windows.' },
  { id: 'multisig', label: 'Multisig (m-of-n)', icon: Users, blurb: 'Release requires m of n member keys, enforced on-chain. DAO treasuries, 2-of-3 escrow.' },
  { id: 'htlc', label: 'HTLC (atomic swap)', icon: ArrowLeftRight, blurb: 'Receiver claims by revealing a secret; sender refunds after a timelock. The cross-party / cross-chain swap building block.' },
  { id: 'channel', label: 'State channel', icon: Network, blurb: 'A 2-of-2 cooperative-close balance with a funder refund after a timelock. The DAG pays the agreed recipient, no oracle.' },
  { id: 'deadman', label: "Dead-man's switch", icon: HeartPulse, blurb: 'The owner spends or refreshes any time; the heir can claim only after the timelock, so funds pass on if the owner goes silent.' },
  { id: 'relative_timelock', label: 'Relative timelock (CSV)', icon: Timer, blurb: 'Spendable only after the funds have aged a relative number of blocks (OpCheckSequenceVerify, BIP68). Node-enforced: an early spend is rejected.' },
  { id: 'timedecay', label: 'Time-decaying multisig', icon: Hourglass, blurb: '2 of 2 named keys spend now. 1 of 2 spends after the deadline. Fund it on Build. Spend it on Recover.' },
  { id: 'oracle_enforced', label: 'Resolver-enforced', icon: Scale, blurb: 'A 2-of-2 of a configured outcome key and winner. The DAG requires both signatures. Confirm who controls the outcome key, their relationship, and how they decide what to sign.' },
  { id: 'oracle_enforced_refundable', label: 'Resolver-enforced + timeout refund', icon: Scale, blurb: 'Like Resolver-enforced, with a relative-timelock refund branch so the funder can reclaim after the configured delay if the outcome-key signer does not act.' },
  { id: 'oracle_escrow', label: 'Resolver escrow (2-player)', icon: Gavel, blurb: 'A 2-player amount released only on the branch signed by both the configured outcome key and the winning player. Confirm the key controller and relationship before funding.' },
  { id: 'oracle_escrow_refundable', label: 'Resolver escrow + timeout refund', icon: Gavel, blurb: 'Like Resolver escrow, with a relative-timelock refund branch so the funder can reclaim after the configured delay if the outcome-key signer does not act.' },
  { id: 'binary_oracle_select', label: 'Conditional outcome', icon: Scale, blurb: 'Two pools: bind a resolver\'s YES and NO hashes at deploy. After the event the resolver reveals one secret; that side\'s key claims. A silent resolver refunds after a relative delay. The coin stays in the script. The fact is attested off the chain. Anyone can fund the lock; settlement uses the winning side key.' },
  { id: 'conditional_pool', label: 'Conditional pool', icon: Scale, blurb: 'Two-ticket pool: one YES ticket and one NO ticket settle together. The winning owner receives both amounts minus a baked fee, bound on-chain. Bind a resolver\'s two hashes; it reveals one. A silent resolver refunds after a delay. v1 is exactly two tickets per settlement.' },
];

// MAINNET_CAPABLE_KINDS moved to lib/multiparty/deployGating.js (single source of
// truth, unit-tested testnet-first tripwire). The tile disable, the kind-snap
// effect, and the deploy() refusal below all key off that one list.

// Catalog kinds the backend gates behind a feature flag and refuses to deploy until their
// on-chain e2e is proven (KIP-10 output-binding: COVEX_KIP10_BOUND_ENABLED). They are NOT in
// the KINDS picker today, so no tile here
// fails; this set + isGatedKind() exist so that if any of them is ever surfaced as a deploy tile
// it is shown disabled with a "Gated" badge rather than as a deployable tile that
// errors. TODO: when /api/covenant/catalog exposes a per-entry `available`/`gated` flag, drive
// this off that flag instead of hardcoded kind names (the source of truth is the backend gate).
// Exported for tests so the gate the deploy() guard and the tile-disable both depend on is
// unit-checkable; the values are not secret and the predicate has no side effects.
export const GATED_KINDS = [];
export const isGatedKind = (id) => GATED_KINDS.includes(String(id || '').split(':')[0]);

// The covenant kinds whose OUTCOME is decided by a resolver signature. Covex holds no oracle
// signing key, so every one of these MUST name an external resolver by pubkey at deploy: the
// backend rejects them with "an explicit external resolver oracle_pubkey_hex is required; Covex
// holds no oracle key". Exported so the required-field gate is unit-checkable.
export const ORACLE_KINDS = [
  'oracle_enforced',
  'oracle_enforced_refundable',
  'oracle_escrow',
  'oracle_escrow_refundable',
];

function randomSecretHex() {
  const b = new Uint8Array(24);
  (window.crypto || window.msCrypto).getRandomValues(b);
  return Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join('');
}

// buildDeploySignatures moved to lib/deploySignatures.js (still exported for
// tests from there) so this page file only exports components
// (react-refresh/only-export-components).

function CopyBtn({ text }) {
  const [done, setDone] = useState(false);
  async function onCopy() {
    // Only report success on a real clipboard write. navigator.clipboard can be
    // absent (insecure context) or reject (permission denied); awaiting it in a
    // try/catch is what makes the "copied" state honest instead of a false success.
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable in this context.');
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1200);
    } catch {
      toast.error('Could not copy to clipboard. Select the text and copy it manually.', { title: 'Copy failed' });
    }
  }
  return (
    <button
      type="button"
      onClick={onCopy}
      aria-label={done ? 'Copied' : 'Copy'}
      className="inline-flex items-center gap-1 text-[11px] text-gray-400 light:text-slate-500 hover:text-kaspa-green transition-colors"
    >
      {done ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />} {done ? 'copied' : 'copy'}
    </button>
  );
}

// Fee headroom (KAS) left unspent when locking the whole balance, so the funding tx can pay
// its mass-based fee. Generous vs the few-thousand-sompi real fee, but small enough to feel
// like "lock everything"; the backend rejects an underfunded tx rather than overspending.
const MAX_LOCK_FEE_HEADROOM_KAS = 0.001;

// Does this prepared spend actually describe the covenant row the user clicked?
//
// Every downstream check answers a different question. verifyAndSignSpend and
// verifyWalletSignedSpend both prove "the signature covers the transaction this plan describes",
// which is necessary and not sufficient: neither of them has ever seen the row. A plan pointing
// at a DIFFERENT covenant of the same user's passed both, and the user redeemed something they
// did not choose. This is the missing half, and it is pure: the outpoint the plan spends must be
// this row's, and when the row carries its own redeem script the plan's must be that script.
//
// @returns {string|null} a refusal sentence, or null when the plan matches
function spendPlanMatchesRow(plan, row) {
  if (!plan || typeof plan !== 'object' || !plan.input) {
    return 'The prepared spend did not describe a transaction this browser can check. Use the recovery key tool.';
  }
  // A row id is the bare deploy txid; tolerate a '<txid>:<index>' outpoint spelling.
  const wantTx = String((row && row.tx) || '').trim().toLowerCase().split(':')[0];
  const gotTx = String(plan.input.transaction_id || '').trim().toLowerCase();
  if (!wantTx || gotTx !== wantTx) {
    return 'The prepared spend points at a different covenant than the one you selected. Nothing was signed.';
  }
  const rowRedeem = String((row && row.redeem_script_hex) || '').trim().toLowerCase();
  if (rowRedeem) {
    const planRedeem = String(plan.redeem_hex || '').trim().toLowerCase();
    if (planRedeem !== rowRedeem) {
      return 'The prepared spend uses a different redeem script than the covenant you selected. Nothing was signed.';
    }
  }
  return null;
}

/**
 * A ROW EXISTS ONLY FOR A COVENANT THE DAG HAS ACKNOWLEDGED.
 *
 * "Your enforced covenants (this session)" is a wall of on-chain assertions: the ON-CHAIN
 * badge, "Deployed and live on-chain", and enforcementSummary's "Funds are locked in the
 * exact P2SH commitment". A deploy has the standing to say all of that, because the server
 * returned a deploy tx id it had just broadcast. The spend-any-covenant panel had no such
 * standing and said it anyway: interactExternal pushed its row the instant it was clicked, from
 * two fields nothing had checked. Pasting an all-zero funding tx id plus the redeem script
 * `deadbeef` minted a card reading "Deployed and live on-chain / ON-CHAIN /
 * Consensus-enforced on Kaspa" for an outpoint that cannot exist, while the site's own
 * /api/covenants lookup, the card's own "View public page" link, and /recover all answered
 * "not found" for that same id. The card also outlived every refusal underneath it,
 * including the mainnet non-custodial guard, so the page contradicted itself on screen.
 *
 * So an external covenant gets its row HERE, from a spend that landed, and not one moment
 * earlier: a node accepting the spend is the only evidence this browser ever gets that the
 * outpoint exists AND that the pasted redeem script really hashes to its P2SH. Session
 * deploys already have their row, so they are patched in place, never duplicated.
 */
export function withSpendRecorded(rows, c, patch) {
  return rows.some((x) => x.tx === c.tx)
    ? rows.map((x) => (x.tx === c.tx ? { ...x, ...patch } : x))
    : [{ ...c, ...patch }, ...rows];
}

/**
 * THE ONE PLACE THIS PAGE REPORTS A FAILURE.
 *
 * It used to be a bare {error && <p>} tucked inside the parameter panel, which
 * is wrapped in {!claimOnly && (...)}. /claim mounts this page WITH claimOnly
 * (and it is the only route that mounts it at all), so that paragraph never
 * rendered on the live app: every setError on the claim path was set and shown
 * to nobody. Clicking "Review the spend in your wallet" with an empty field
 * changed not one byte of the document, and the mainnet non-custodial refusal -
 * the message whose whole job is to explain why nothing happened, plus the
 * cold-recovery link that is the way out of it - was equally invisible.
 *
 * So it is a component, rendered exactly ONCE, outside every mode gate, and it
 * takes the recovery hint with it because the two are one message: the refusal
 * and what to do about it. It scrolls itself into view because the control that
 * produced it can be a full page below the deploy panel.
 */
export function DeployFailureNotice({ error = null, recoverTx = null }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!error) return;
    ref.current?.scrollIntoView?.({ block: 'center' });
  }, [error]);
  if (!error && !recoverTx) return null;
  return (
    <div ref={ref} role="alert" aria-live="assertive" className="relative z-10 space-y-1">
      {error ? <p className="text-sm text-red-400">{error}</p> : null}
      {recoverTx ? (
        <p className="text-xs text-gray-400 light:text-slate-500">
          Cannot sign here? Open the{' '}
          <Link to={`/recover?id=${encodeURIComponent(recoverTx)}`} className="text-kaspa-green hover:underline font-semibold">cold-recovery tool</Link>{' '}
          for this covenant to claim with your branch key or the offline tool.
        </p>
      ) : null}
    </div>
  );
}

const CLAIM_KIND_ALIAS = Object.freeze({ rcsv: 'relative_timelock' });
const CLAIM_BRANCH_ALIAS = Object.freeze({
  cooperative_close: 'close',
  reveala: 'reveal_a',
  revealb: 'reveal_b',
});

// Every RedeemKind the builder can construct. Kaspa accepts the redeem script,
// not this menu. A closed row is a named lock this page cannot spend.
const CLAIM_RESOLVER_CLOSED = 'This lock needs a resolver signature. Covex holds no resolver key, so this page cannot spend it.';
const CLAIM_TYPE_CHOICES = Object.freeze([
  { id: 'singlesig', label: 'Your key' },
  { id: 'hashlock', label: 'Hashlock' },
  { id: 'timelock', label: 'Time lock' },
  { id: 'relative_timelock', label: 'Output age' },
  { id: 'htlc', label: 'Secret or refund' },
  { id: 'channel', label: 'Both keys' },
  { id: 'deadman', label: 'Owner or heir' },
  { id: 'multisig', label: 'Several keys' },
  { id: 'binary_oracle_select', label: 'Conditional outcome' },
  { id: 'parimutuel_bid', label: 'Ticket refund' },
  { id: 'winner_bound', label: 'Pay one key', closed: outputBindingClosed('winner_bound') },
  { id: 'escrow_bound', label: 'Two-key escrow', closed: outputBindingClosed('escrow_bound') },
  { id: 'whitelist', label: 'Pay list', closed: preparedKindClosed('whitelist') },
  { id: 'keep', label: 'Refreshing lock', closed: preparedKindClosed('keep') },
  { id: 'timedecay', label: 'Time decay' },
  { id: 'oracle_enforced', label: 'Resolver and winner', closed: CLAIM_RESOLVER_CLOSED },
  { id: 'oracle_escrow', label: 'Resolver escrow', closed: CLAIM_RESOLVER_CLOSED },
  { id: 'oracle_enforced_refundable', label: 'Resolver payout or refund', closed: 'This lock needs a resolver signature. A refund, when the script has one, is on Recover.' },
  { id: 'oracle_escrow_refundable', label: 'Resolver escrow or refund', closed: 'This lock needs a resolver signature. A refund, when the script has one, is on Recover.' },
  { id: 'conditional_pool', label: 'Two-ticket pool', closed: 'This page does not spend both tickets together. A single ticket refund is on Recover.' },
  { id: 'zk_chess_event', label: 'Chess proof', closed: 'Covex does not accept a proof, so this page cannot spend a chess lock.' },
  { id: 'zk_market_escrow', label: 'Proof escrow', closed: 'Covex does not accept a proof, so this page cannot spend a proof lock.' },
]);

function claimKindClosed(kind) {
  const base = String(kind || '').trim().toLowerCase().split(':')[0];
  const id = base === 'rcsv' ? 'relative_timelock' : base;
  const row = CLAIM_TYPE_CHOICES.find((choice) => choice.id === id);
  return row && row.closed ? row.closed : '';
}

// The chip id is the Build lock id. prepare-spend on the live API names the same
// lock rcsv, and it reads the age from the rcsv:N suffix.
function claimApiKind(kind) {
  const trimmed = String(kind || '').trim() || 'singlesig';
  const colon = trimmed.indexOf(':');
  const base = (colon === -1 ? trimmed : trimmed.slice(0, colon)).toLowerCase();
  const rest = colon === -1 ? '' : trimmed.slice(colon);
  const canon = base === 'relative_timelock' ? 'rcsv' : base;
  return `${canon}${rest}`;
}

// Recover and the action registry say revealA, revealB, and deadman "refund".
// prepare-spend says reveal_a, reveal_b, and heir. An unmapped refund on a
// dead-man lock would be sent as the owner path.
function claimCanonicalBranch(kind, branch) {
  const base = String(kind || '').trim().toLowerCase().split(':')[0];
  const asked = String(branch || '').trim().toLowerCase();
  const aliased = CLAIM_BRANCH_ALIAS[asked] || asked;
  const mapped = base === 'deadman' && aliased === 'refund' ? 'heir' : aliased;
  const opts = EXTERNAL_BRANCH_OPTIONS[base] || [];
  return mapped && opts.includes(mapped) ? mapped : '';
}

// An empty branch looks selected on the first chip. For a ticket that first chip
// is the refund, and the API does not treat an omitted branch as a refund.
function claimApiBranch(kind, branch) {
  const picked = claimCanonicalBranch(kind, branch);
  if (picked) return picked;
  const base = String(kind || '').trim().toLowerCase().split(':')[0];
  const opts = EXTERNAL_BRANCH_OPTIONS[base] || [];
  return opts[0] || null;
}

const CLAIM_BRANCH_FACE = Object.freeze({
  claim: 'Claim with the secret',
  refund: 'Return after the lock',
  close: 'Close with both keys',
  owner: 'Owner',
  heir: 'Heir after the lock',
  reveal_a: 'YES',
  reveal_b: 'NO',
  now: 'Anytime quorum',
  after: 'After the lock',
});

function fundingTxError(value) {
  const v = String(value || '').trim();
  if (!v) return '';
  if (!/^[0-9a-fA-F]{64}$/.test(v)) return 'Use a 64-character transaction id.';
  return '';
}

function claimTypeSelected(kind, id) {
  const base = String(kind || '').trim().toLowerCase().split(':')[0];
  return base === id || (id === 'relative_timelock' && base === 'rcsv');
}

function redeemFieldsFrom(initialRedeem) {
  if (!initialRedeem || typeof initialRedeem !== 'object') return null;
  const hex = String(initialRedeem.redeem_script_hex || '').trim();
  if (!hex) return null;
  const lock = Number(initialRedeem.lock_daa);
  return {
    redeem_script_hex: hex,
    tx: String(initialRedeem.tx || ''),
    outpoint: String(initialRedeem.outpoint ?? '0'),
    kind: String(initialRedeem.kind || 'singlesig'),
    dest: '',
    preimage: typeof initialRedeem.preimage === 'string' ? initialRedeem.preimage : '',
    branch: String(initialRedeem.branch || ''),
    cosigs: '',
    lock_daa: Number.isSafeInteger(lock) && lock > 0 ? lock : null,
  };
}

function claimExtFromQuery(searchParams, claimOnly) {
  const blank = {
    redeem_script_hex: '', tx: '', outpoint: '0', kind: 'singlesig',
    dest: '', preimage: '', branch: '', cosigs: '', lock_daa: null,
  };
  if (!claimOnly || !searchParams) return blank;
  const raw = String(searchParams.get('kind') || '').trim().toLowerCase().split(':')[0];
  if (!/^[a-z0-9_]{1,64}$/.test(raw)) return blank;
  const kind = CLAIM_KIND_ALIAS[raw] || raw;
  const choice = CLAIM_TYPE_CHOICES.find((row) => row.id === kind);
  if (!choice || choice.closed) return blank;
  const branch = claimCanonicalBranch(kind, searchParams.get('branch') || '');
  return { ...blank, kind, branch };
}

export default function EnforcedDeploy({ embedded = false, onDeployed = null, initialKind: initialKindProp = null, claimOnly = false, initialRedeem = null }) {
  const {
    address, isDevMode, devMode,
    canSignCovenant, covenantSignReason, signCovenantSpend, signCovenantDeploy,
    activeWalletId, walletMeta, prepareWalletWindow,
  } = useWallet();
  const net = getCurrentNetwork();
  const isMainnet = isMainnetNetwork(net);
  // True when a raw in-browser key is available (dev path). The wallet-extension path
  // (canSignCovenant) is a SEPARATE capability; canSign below is the OR of the two so the
  // form unlocks for a connected sign-capable wallet too.
  const hasDevKey = isDevMode && devMode?.privateKeyHex;
  // The deploy/redeem CTA is enabled when EITHER a dev key is connected OR a sign-capable
  // wallet extension is connected (KasWare / OKX / Kastle). The wallet path is the primary
  // money path; the dev key is the recovery / testnet fallback.
  const canSign = hasDevKey || canSignCovenant;
  // missing: the header connect is the next step. ready: a sign-capable wallet or
  // the in-browser key is already here. unable: a wallet is connected and it cannot sign.
  const claimWallet = (canSignCovenant || hasDevKey) ? 'ready' : (address ? 'unable' : 'missing');
  // The external-spend handoff is a full-page UX (wallet non-custody invariant: the redeem
  // path must not be wrapped or constrained inside a host UI). If the handoff is queued,
  // force standalone behavior even when the caller requested embedded.
  const hasRedeemHandoff = (() => {
    try { return typeof sessionStorage !== 'undefined' && !!sessionStorage.getItem('redeem_covenant'); }
    catch { return false; }
  })();
  const effectiveEmbedded = embedded && !hasRedeemHandoff;

  const [catalog, setCatalog] = useState([]);
  const [searchParams] = useSearchParams();
  // Preselect a primitive. An explicit initialKind prop (passed by the embedded Sandbox
  // handoff, which knows the real EnforcedDeploy kind id for the picked kind) wins over
  // the ?kind= URL param used by template "Use Template" links. Falls back to singlesig.
  const initialKind = (() => {
    const fromProp = (initialKindProp || '').toLowerCase();
    if (KINDS.some((x) => x.id === fromProp)) return fromProp;
    const k = (searchParams.get('kind') || '').toLowerCase();
    const mapped = (k === 'market') ? 'binary_oracle_select' : k;
    return KINDS.some((x) => x.id === mapped) ? mapped : 'singlesig';
  })();
  // Read-only provenance: when arriving from a template's "Use Template", show which one.
  const templateName = (searchParams.get('name') || '').trim().slice(0, 80);
  const [kind, setKind] = useState(initialKind);
  const [stake, setStake] = useState('1.0');
  // Deployer's spendable balance (KAS), for the "Max" convenience + the available-balance hint.
  // null = not yet read / unavailable; reading is best-effort and never blocks manual entry.
  const [availKas, setAvailKas] = useState(null);
  const [balLoading, setBalLoading] = useState(false);
  const [lockBlocks, setLockBlocks] = useState('100');
  const [tipDaa, setTipDaa] = useState(null);
  // Extra params for the advanced primitives.
  const [relSeq, setRelSeq] = useState('10');   // relative_timelock min_sequence (BIP68 relative blocks)
  const [reqNow, setReqNow] = useState('2');     // timedecay quorum now
  const [reqAfter, setReqAfter] = useState('1'); // timedecay quorum after the deadline
  // External resolver for oracle kinds: the x-only pubkey the deployed covenant locks to.
  // REQUIRED on every oracle kind. Covex holds NO oracle signing key, so there is no default
  // resolver to fall back to: the backend rejects an oracle covenant with no oracle_pubkey_hex
  // ("an explicit external resolver oracle_pubkey_hex is required; Covex holds no oracle key").
  // The backend embeds THIS key in the redeem. Prefillable via ?resolver=<64-hex> so an external
  // oracle provider can hand the user a ready-to-deploy link (provider-agnostic: any resolver key).
  const initialResolver = (() => {
    const r = (searchParams.get('resolver') || '').trim().toLowerCase();
    return /^[0-9a-f]{64}$/.test(r) ? r : '';
  })();
  const [resolverKey, setResolverKey] = useState(initialResolver);
  // Real-member multisig (multi-party plan I1): lock to YOUR OWN member keys instead
  // of the dev-wallet demo. Members are contributed as plain Kaspa addresses (the
  // schnorr PubKey-version address IS the x-only pubkey, decoded locally in
  // lib/multiparty/kaspaAddress.js) or raw 64-hex x-only keys. Deep-linkable via
  // ?kind=multisig&members=<addr,addr,...>&required=<m> (same precedent as
  // ?resolver=), so a coordinator can hand members a ready-to-deploy link.
  const initialMsMembers = (() => {
    const raw = (searchParams.get('members') || '').trim();
    if (!raw) return null;
    const list = raw.split(',').map((s) => s.trim()).filter(Boolean).slice(0, MAX_MEMBERS);
    return list.length ? list : null;
  })();
  const [msMode, setMsMode] = useState(initialKind === 'multisig' && (initialMsMembers || isMainnet) ? 'real' : 'demo');
  const [msMembers, setMsMembers] = useState(initialMsMembers || ['', '']);
  const [msRequired, setMsRequired] = useState(() => {
    const n = (initialMsMembers || ['', '']).length;
    const r = searchParams.get('required');
    return String(clampRequired(r, n));
  });
  // Real-owner dead-man's switch (multi-party plan I6): the OWNER is the CONNECTED
  // key - the backend's prepare-deploy derives the owner branch from deployer_addr,
  // never a dev wallet - and the heir key comes from a locally decoded address.
  // Deep-linkable via ?kind=deadman&heir=<addr-or-64hex> (same precedent as
  // ?members=/?resolver=), so an heir can hand the owner a ready-to-deploy link.
  const initialDmHeir = (searchParams.get('heir') || '').trim() || null;
  const [dmMode, setDmMode] = useState(initialKind === 'deadman' && (initialDmHeir || isMainnet) ? 'real' : 'demo');
  const [dmHeir, setDmHeir] = useState(initialDmHeir || '');
  // Refund key for the *_refundable oracle kinds: the x-only pubkey that can reclaim the stake via
  // the CSV refund branch if the resolver goes silent. Blank = the backend defaults the refund to
  // the deployer key (resolve_oracle_xonly falls back to xonly), so a funder always has a fallback.
  const [refundKey, setRefundKey] = useState('');
  const [hashA, setHashA] = useState('');
  const [hashB, setHashB] = useState('');
  const [winnerA, setWinnerA] = useState('');
  const [winnerB, setWinnerB] = useState('');
  const [poolSide, setPoolSide] = useState('0');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // When a wallet cannot sign a spend/redeem, we surface a link to the named cold-recovery
  // tool (/recover) pre-targeted at the covenant that failed, so the fallback is reachable.
  const [recoverTx, setRecoverTx] = useState(null);
  const [mine, setMine] = useState([]); // deploys this session: {tx, p2sh, kind, kas, preimage, dev, lock_daa, spent}
  // The just-deployed tx id, so its row in "Your enforced covenants" gets a one-shot
  // arrival flourish (motion-safe). Cleared after the entrance finishes; purely visual.
  const navigate = useNavigate();
  const [justDeployedTx, setJustDeployedTx] = useState(null);
  // External-covenant interaction: spend ANY single-signer P2SH covenant (even ones not
  // created on Covex) with only your key + its redeem script. Kept subtle at the bottom.
  // Deep-linkable open state (?panel=external, plan I6): lets an heir/co-signer land
  // straight on the spend-any-covenant panel (and makes the panel SSR-testable).
  const [extOpen, setExtOpen] = useState(() => claimOnly || searchParams.get('panel') === 'external');
  const [ext, setExt] = useState(() => redeemFieldsFrom(initialRedeem) || claimExtFromQuery(searchParams, claimOnly));
  const [txTouched, setTxTouched] = useState(false);
  const txIdError = txTouched ? fundingTxError(ext.tx) : '';
  // Tracks which deployed covenant id ("<tx>:0") is currently being shared.
  // null = modal closed; opening preselects the covenant whose row was clicked.
  const [shareForId, setShareForId] = useState(null);
  // Multisig m-of-n signature collection (multi-party plan I2). Set when a multisig
  // redeem attempt needs more member signatures: holds everything the co-sign panel
  // shows (the locally recomputed sighash + the exact spend parameters) plus the
  // local seat's signature so re-validation as the user pastes stays purely local.
  // Signatures only - no key material is ever held here.
  const [cosign, setCosign] = useState(null);
  const [cosignText, setCosignText] = useState('');

  // Live client-side validation of the pasted co-signatures against the locally
  // recomputed sighash (pure; recomputed as the user types). Drives the panel's
  // per-seat status and enables Submit only at quorum. I8: the paste accepts
  // signed-response JSON lines (from the co-signer verify-then-sign surface)
  // alongside plain <xonly>:<sig> lines; a response bound to a different
  // sighash/request becomes an error entry that poisons the quorum.
  const cosignLive = useMemo(() => {
    if (!cosign) return null;
    try {
      return collectQuorum({
        redeemHex: cosign.redeemHex,
        sighashHex: cosign.sighashHex,
        entries: normalizeCosigEntries(cosignText, {
          sighashHex: cosign.sighashHex,
          requestHash: cosign.requestHash || undefined,
        }),
        local: cosign.localSeat || undefined,
      });
    } catch {
      return null; // cosign state is only ever set from a successfully parsed redeem
    }
  }, [cosign, cosignText]);

  useEffect(() => {
    fetch(apiUrl('/covenant/catalog')).then((r) => r.json()).then((j) => setCatalog(j.catalog || [])).catch(() => {});
    fetch(apiUrl('/status')).then((r) => r.json()).then((j) => {
      const n = j.node_sync && j.node_sync[net];
      if (n && n.tip_daa) setTipDaa(n.tip_daa);
    }).catch(() => {});
  }, [net]);

  // Prefill from a published-site sheet, or from the /claim sessionStorage hand-off.
  useEffect(() => {
    const seeded = redeemFieldsFrom(initialRedeem);
    if (seeded) {
      setExt((prev) => ({ ...prev, ...seeded }));
      setExtOpen(true);
      return;
    }
    try {
      const raw = sessionStorage.getItem('redeem_covenant');
      if (!raw) return;
      sessionStorage.removeItem('redeem_covenant');
      const r = JSON.parse(raw);
      if (!r?.redeem_script_hex) return;
      const lock = Number(r.lock_daa);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
      setExt((prev) => ({
        ...prev,
        redeem_script_hex: r.redeem_script_hex || '',
        tx: r.tx || '',
        outpoint: String(r.outpoint ?? '0'),
        kind: r.kind || 'singlesig',
        lock_daa: Number.isSafeInteger(lock) && lock > 0 ? lock : null,
        preimage: typeof r.preimage === 'string' ? r.preimage : prev.preimage,
      }));
      setExtOpen(true);
    } catch { /* ignore malformed hand-off */ }
  }, [initialRedeem]);

  // The empty-field refusal stays until the next click. Once both fields are
  // filled, that sentence is false, and the ready line must not sit under it.
  useEffect(() => {
    if (!claimOnly) return;
    if (ext.redeem_script_hex.trim() && ext.tx.trim() && error === 'Supply the redeem script hex and the funding tx id.') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (dependency-change reset); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
      setError(null);
    }
  }, [claimOnly, ext.redeem_script_hex, ext.tx, error]);

  // Clear the just-deployed arrival highlight once its entrance has played out, so the row
  // settles into its resting state. Purely visual; no effect on the covenant itself.
  useEffect(() => {
    if (!justDeployedTx) return;
    const t = setTimeout(() => setJustDeployedTx(null), 1600);
    return () => clearTimeout(t);
  }, [justDeployedTx]);

  // Read the deployer address's spendable balance from the backend (sums its UTXOs at the
  // node) for the available-balance hint + the "Max" convenience. Best-effort: on any failure
  // it leaves availKas unchanged and never blocks manual stake entry. Returns the KAS number
  // (or null) so the Max handler can act on a fresh read instead of polled state.
  // useCallback([address, net]) so its identity changes exactly when the refresh
  // effect below refires anyway - listing it as a dep adds no extra refires.
  const fetchDeployerBalanceKas = useCallback(async () => {
    if (!address) return null;
    setBalLoading(true);
    try {
      const r = await pacedFetch(apiUrl(`/balance/${encodeURIComponent(address)}?network=${encodeURIComponent(net)}`), {}, { timeoutMs: 12000 });
      if (!r.ok) return null;
      const d = await r.json();
      const sompi = (d && typeof d.balance === 'number') ? d.balance
        : (d && typeof d.balance_sompi === 'number') ? d.balance_sompi : null;
      if (sompi == null) return null;
      const kas = sompi / 100_000_000;
      setAvailKas(kas);
      return kas;
    } catch {
      return null; // node briefly unreachable; keep the last known value, allow manual entry
    } finally {
      setBalLoading(false);
    }
  }, [address, net]);

  // Refresh the available-balance hint whenever the connected address or network changes.
  // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
  useEffect(() => { setAvailKas(null); if (address) fetchDeployerBalanceKas(); }, [address, net, fetchDeployerBalanceKas]);

  // MAINNET DEAD-END GUARD: if the selected kind cannot deploy on mainnet (any non
  // single-signer kind), snap the selection back to a
  // mainnet-capable primitive so the form never sits on a tile whose deploy errors. Testnets
  // keep every kind. Mirrors the per-tile `mainnetUnavailable` gate below.
  useEffect(() => {
    const serverOnly = DEV_WALLET_KINDS.includes(kind) && kind !== 'multisig' && kind !== 'deadman';
    if (isMainnet && (!MAINNET_CAPABLE_KINDS.includes(kind) || serverOnly)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
      setKind('singlesig');
    }
  }, [isMainnet, kind]);

  // "Lock max balance": read the freshest balance, then set the stake to (balance - fee headroom)
  // so the user can one-tap lock everything. If the read fails or the balance is below the
  // headroom, leave the field unchanged (and surface why), never zeroing a manual entry.
  async function setStakeToMax() {
    const kas = await fetchDeployerBalanceKas();
    if (kas == null) { setError('Could not read your balance to compute Max. Enter an amount manually.'); return; }
    const max = kas - MAX_LOCK_FEE_HEADROOM_KAS;
    if (!(max > 0)) { setError('Balance is too low to lock after leaving fee headroom.'); return; }
    setError(null);
    // Trim to 8 decimals (sompi precision) and drop trailing zeros for a clean field value.
    setStake(String(Number(max.toFixed(8))));
  }

  const onchainEntries = useMemo(() => catalog.filter((e) => e.enforcement_reality === 'on-chain'), [catalog]);
  // FE-7: derive the gated set from the catalog's per-entry `available` flag (the SAME runtime
  // gate the backend deploy path checks), normalizing the catalog's `p2sh_`-prefixed ids to the
  // bare KINDS ids. This makes any backend gate flip (KIP-10 / KIP-16) propagate to the UI with no
  // code change. The hardcoded GATED_KINDS list stays a FAIL-CLOSED FALLBACK ONLY: kindGated() is
  // the UNION of the served flag and isGatedKind(), so a missing/failed catalog fetch can only ever
  // keep a kind gated, never loosen it.
  const catalogGatedKinds = useMemo(() => {
    const s = new Set();
    for (const e of catalog) {
      if (e && e.available === false) s.add(String(e.id || '').replace(/^p2sh_/, ''));
    }
    return s;
  }, [catalog]);
  const kindGated = (id) => {
    const bare = String(id || '').split(':')[0].replace(/^p2sh_/, '');
    return catalogGatedKinds.has(bare) || isGatedKind(id);
  };
  // Multi-party / oracle primitives deploy via server-assisted dev wallets,
  // exactly like the multisig demo. Single-signer kinds stay fully non-custodial.
  // EXCEPTION (plan I1): multisig in "real members" mode deploys through the same
  // non-custodial prepare-deploy/submit-deploy path as the single-signer kinds -
  // the member keys come from the user, the funding signature is made in this
  // browser, and use_dev_mode is never sent.
  // DEV_WALLET_KINDS now lives in lib/multiparty/deployGating.js beside MAINNET_CAPABLE_KINDS,
  // because the template cards have to describe this same routing at the point a user clicks
  // "Use Template", and a second hand-written copy of the list is how the card and the tile
  // start telling different stories.
  const msReal = kind === 'multisig' && msMode === 'real';
  // Real-owner deadman (plan I6): like msReal, this mode routes through the same
  // non-custodial prepare-deploy/submit-deploy path - use_dev_mode is never sent.
  const dmReal = kind === 'deadman' && dmMode === 'real';
  const usesDevWallets = DEV_WALLET_KINDS.includes(kind) && !msReal && !dmReal;
  // Kinds whose redeem needs an ABSOLUTE unlock DAA (tip + lockBlocks).
  const ABS_LOCK_KINDS = ['timelock', 'htlc', 'channel', 'deadman', 'timedecay'];
  const kindLabel = KINDS.find((k) => k.id === kind)?.label || kind;

  async function deploy() {
    setError(null);
    // Action-triggered legal gate (lib/legalGate.js): starting a deploy is a
    // transactional act. A first-time acceptance happens in a modal, after the
    // original click activation has already been spent. Never continue from that
    // modal into wallet signing: mobile browsers would block the approval window.
    // The second press is a fresh user activation and reaches the synchronous path
    // below because isAccepted() is now true.
    if (!isAccepted()) {
      if (!(await requireAcceptance())) {
        setError('Deploying needs the one-time acknowledgment of how Covex works.');
        return;
      }
      toast.info('Acknowledgment saved. Press Send again to open your wallet and approve the covenant.', { title: 'Ready to send' });
      return;
    }
    // Backend-gated kinds are refused server-side until their on-chain e2e is proven; refuse here
    // too so a programmatic deploy can never hit that gate error. The tiles are already disabled.
    if (kindGated(kind)) {
      setError('This covenant kind is gated behind a backend feature flag until its on-chain end-to-end is proven (KIP-10 output-binding). It is not deployable yet.');
      return;
    }
    // MAINNET DEAD-END GUARD: only the MAINNET_CAPABLE_KINDS may deploy on the live network.
    // This is keyed off the kind itself (NOT off usesDevWallets) on purpose: the
    // real-member multisig path (plan I1) does not use dev wallets, so the backend's
    // "dev mode is disabled on mainnet" rejection would no longer backstop it - this
    // check is the operative block and must stay at least as strict as before
    // (testnet-first; widening MAINNET_CAPABLE_KINDS is a human-gated act, see
    // lib/multiparty/deployGating.js). The tiles are already disabled on the live network,
    // this is defense in depth.
    if (isMainnet && (!MAINNET_CAPABLE_KINDS.includes(kind) || usesDevWallets)) {
      setError('This older form does not fund that lock on Kaspa. Fund it from Build, where your own keys sign.');
      return;
    }
    const stakeKas = parseFloat(stake);
    if (!(stakeKas > 0)) { setError('Enter an amount greater than 0.'); return; }
    if (!usesDevWallets && !canSign) { setError('Connect the key that holds the funds below - it signs the deploy in your browser (non-custodial).'); return; }

    const redeem = { kind };
    let preimage = null;
    // Real-member multisig (plan I1): embed the USER'S member keys and the true
    // m-of-n quorum in the redeem spec. The backend contract is
    // pubkeys_hex[] + required with any 1 <= required <= n (build_redeem_from_spec);
    // the old UI's 2-of-2 dev demo never exposed either. Validation is pure and
    // loud (lib/multiparty/multisigMembers.js): a bad member or quorum refuses the
    // deploy with the reason, nothing is silently fixed on a money action.
    let msCfg = null;
    if (msReal) {
      const cfg = validateMultisigConfig(msMembers, msRequired, net);
      if (!cfg.ok) { setError(cfg.error); return; }
      redeem.pubkeys_hex = cfg.pubkeys_hex;
      redeem.required = cfg.required;
      msCfg = cfg;
    }
    // Real-owner deadman (plan I6): validate the heir up front, loudly. The owner
    // is the connected key itself (derived here only to refuse heir === owner: a
    // switch that "inherits" to the key that already holds the funds is a no-op
    // dressed as inheritance). The spec never carries an owner field - the backend
    // binds the owner branch to deployer_addr on the prepare-deploy path.
    let dmCfg = null;
    if (dmReal) {
      let ownerXonly;
      try {
        // Raw-key mode may derive directly from its local key. Extension and
        // hosted wallets do not expose one, so derive the same x-only key from
        // the connected schnorr address instead of touching devMode.
        ownerXonly = hasDevKey
          ? bytesToHex(schnorr.getPublicKey(devMode.privateKeyHex))
          : fundingKeyXonly(address);
      } catch (e) {
        setError(e && e.message ? e.message : String(e));
        return;
      }
      const cfg = validateDeadmanConfig(dmHeir, net, { ownerXonly });
      if (!cfg.ok) { setError(cfg.error); return; }
      dmCfg = cfg;
    }
    const absLock = () => tipDaa + Math.max(1, parseInt(lockBlocks || '100', 10));
    if (ABS_LOCK_KINDS.includes(kind) && !tipDaa) {
      setError('Could not read the current chain DAA score. Try again in a moment.');
      return;
    }
    if (kind === 'hashlock') {
      preimage = randomSecretHex();
      redeem.hash_hex = commitmentHex(preimage);
    } else if (kind === 'htlc') {
      // Receiver claims with this secret; sender (dev wallet 1) refunds after the timelock.
      // The prepare request carries the hash. The secret stays in this session for the spend.
      preimage = randomSecretHex();
      redeem.hash_hex = commitmentHex(preimage);
      redeem.lock_daa = absLock();
    } else if (kind === 'timelock') {
      redeem.lock_daa = absLock();
    } else if (kind === 'channel') {
      // Dev-wallet demo supplies the party keys; we only set the refund timelock.
      redeem.lock_daa = absLock();
    } else if (kind === 'deadman') {
      if (dmCfg) {
        // Real-owner mode (plan I6): the unit-tested builder emits the exact wire
        // shape { kind, pubkeys_hex: [heir], lock_daa } - owner NEVER travels.
        const spec = buildDeadmanRedeemSpec({ heirXonly: dmCfg.heir_xonly, lockDaa: absLock() });
        redeem.pubkeys_hex = spec.pubkeys_hex;
        redeem.lock_daa = spec.lock_daa;
      } else {
        // Dev-wallet demo supplies both keys; we only set the heir timelock.
        redeem.lock_daa = absLock();
      }
    } else if (kind === 'relative_timelock') {
      // lock_daa is reused by the backend as the BIP68 relative min_sequence.
      redeem.lock_daa = Math.max(1, parseInt(relSeq || '10', 10));
    } else if (kind === 'timedecay') {
      redeem.lock_daa = absLock();
      redeem.required = Math.max(1, parseInt(reqNow || '2', 10));   // quorum now
      redeem.req_after = Math.max(1, parseInt(reqAfter || '1', 10)); // quorum after the deadline
    } else if (kind === 'oracle_enforced_refundable' || kind === 'oracle_escrow_refundable') {
      // The refundable oracle kinds wrap the oracle 2-of-2 / escrow in a CSV refund tail. The
      // backend reads lock_daa AS the relative (BIP68) refund min_sequence, so the funder reclaims
      // after the stake has aged this many blocks if the resolver never co-signs. Clamp to the
      // 16-bit sequence field (|| 1 guards NaN) so a typo cannot brick the only fallback path.
      redeem.lock_daa = Math.min(65535, Math.max(1, parseInt(relSeq || '10', 10) || 1));
      // Optional refund key: who can reclaim via the CSV branch. Blank -> backend defaults to the
      // deployer key, so a funder always keeps a fallback. Validate as 32-byte x-only hex if set.
      const rfk = refundKey.trim().toLowerCase();
      if (rfk) {
        if (!/^[0-9a-f]{64}$/.test(rfk)) {
          setError('Refund key must be a 32-byte x-only public key (64 hex chars). Leave blank to default the refund to your deployer key.');
          return;
        }
        redeem.refund_pubkey_hex = rfk;
      }
    } else if (kind === 'binary_oracle_select') {
      const ha = hashA.trim().toLowerCase().replace(/^0x/, '');
      const hb = hashB.trim().toLowerCase().replace(/^0x/, '');
      if (!/^[0-9a-f]{64}$/.test(ha) || !/^[0-9a-f]{64}$/.test(hb)) {
        setError('Paste both resolver hashes (64 hex characters each). The oracle publishes these at event open. Covex will not invent them, and mainnet refuses deployer-held secrets.');
        return;
      }
      const wa = winnerA.trim().toLowerCase().replace(/^0x/, '');
      const wb = winnerB.trim().toLowerCase().replace(/^0x/, '');
      if (!/^[0-9a-f]{64}$/.test(wa) || !/^[0-9a-f]{64}$/.test(wb)) {
        setError('YES and NO side keys must be 32-byte x-only public keys (64 hex characters).');
        return;
      }
      redeem.hash_a_hex = ha;
      redeem.hash_b_hex = hb;
      redeem.pubkeys_hex = [wa, wb];
      redeem.lock_daa = Math.max(1, parseInt(relSeq || '864000', 10) || 864000);
      const rfk = refundKey.trim().toLowerCase();
      if (rfk) {
        if (!/^[0-9a-f]{64}$/.test(rfk)) {
          setError('Refund key must be a 32-byte x-only public key (64 hex chars). Leave blank to default the refund to your deployer key.');
          return;
        }
        redeem.refund_pubkey_hex = rfk;
      }
    } else if (kind === 'conditional_pool') {
      const ha = hashA.trim().toLowerCase().replace(/^0x/, '');
      const hb = hashB.trim().toLowerCase().replace(/^0x/, '');
      if (!/^[0-9a-f]{64}$/.test(ha) || !/^[0-9a-f]{64}$/.test(hb)) {
        setError('Paste both resolver hashes (64 hex characters each). Kaspa refuses deployer-held secrets.');
        return;
      }
      const side = parseInt(poolSide, 10);
      if (side !== 0 && side !== 1) {
        setError('Side must be 0 (YES) or 1 (NO).');
        return;
      }
      redeem.hash_a_hex = ha;
      redeem.hash_b_hex = hb;
      redeem.side = side;
      redeem.lock_daa = Math.max(1, parseInt(relSeq || '864000', 10) || 864000);
      redeem.fee_sompi = 600000;
    }
    // EXTERNAL RESOLVER IS MANDATORY on every oracle kind. Covex holds no oracle signing key, so
    // there is no default resolver: the backend rejects an oracle covenant with no oracle_pubkey_hex.
    // Block here client-side with a clear message rather than letting the user deploy into a
    // guaranteed server error. Validated as 32-byte x-only hex so a bad key fails pre-lock; the
    // backend's resolve_oracle_xonly then embeds THIS key into the redeem, so the covenant requires
    // its co-signature on-chain.
    if (ORACLE_KINDS.includes(kind)) {
      const rk = resolverKey.trim().toLowerCase();
      if (!rk) {
        setError('This covenant requires a configured outcome public key (64 hex characters). The server has no default private key and cannot infer who should control it. Confirm the provider identity and relationship before deploying.');
        return;
      }
      if (!/^[0-9a-f]{64}$/.test(rk)) {
        setError('Outcome key must be a 32-byte x-only public key (exactly 64 hex characters).');
        return;
      }
      redeem.oracle_pubkey_hex = rk;
    }

    // Finish every local validation and compile the exact intended lock before
    // opening an approval window. This keeps malformed inputs from summoning a
    // wallet and ensures the first await after an already-accepted click happens
    // only after the hosted/mobile wallet window has been prepared.
    let stakeSompi = null;
    let intendedRedeemHex = null;
    if (!usesDevWallets && canSign) {
      stakeSompi = Math.round(stakeKas * 1e8);
      try {
        intendedRedeemHex = intendedDeployRedeemHex(redeem, fundingKeyXonly(address));
      } catch (e) {
        setError(e && e.message ? e.message : String(e));
        return;
      }
    }

    // Hosted-wallet approval uses a separate browser window. It must be opened
    // directly from this Lock click, before fetch or wallet signing consumes the
    // transient user activation. Raw-key mode signs locally and needs no window.
    if (!usesDevWallets && canSign && !hasDevKey) {
      if (typeof prepareWalletWindow !== 'function' || !prepareWalletWindow()) {
        setError('Your browser blocked the wallet window. Allow pop-ups for covex.studio, then press Send again.');
        return;
      }
    }
    setBusy(true);
    try {
      // NON-CUSTODIAL DEPLOY (the non-custodial path, works on mainnet too): for a single-signer
      // covenant whose key we hold in this browser, fund it by signing the funding tx's
      // sighash HERE - the private key never leaves the device. prepare-deploy builds the
      // unsigned funding tx and returns the sighash; we sign it; submit-deploy broadcasts.
      if (!usesDevWallets && canSign) {
        // THE LOCK, COMPILED HERE, BEFORE THE REQUEST GOES OUT. Every check that follows compares
        // the funding transaction to THESE bytes. Deriving the expected lock from the response's
        // own redeem_hex (which is what used to happen) proves nothing: a plan that locks the
        // stake under a stranger's key agrees with itself in the payload, in output 0 and in every
        // digest, and the user never sees the script before the broadcast. If a kind ever reaches
        // here that this browser cannot compile, the deploy is refused by name rather than signed
        // on trust - the four kinds it does compile are exactly MAINNET_CAPABLE_KINDS, which is
        // everything the mainnet guard above lets through.
        const prep = await fetch(apiUrl('/covenant/p2sh/prepare-deploy'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ network: net, deployer_addr: address, stake_kas: stakeKas, redeem }),
        }).then((r) => r.json());
        if (!prep.success) { setError(prep.error || 'Could not prepare the deploy.'); return; }
        let submitBody;
        if (hasDevKey) {
          // DEV-KEY STRATEGY: the in-browser key signs each funding input's sighash with @noble
          // schnorr. The private key never leaves the device.
          const myKey = devMode.privateKeyHex;
          const myXonly = bytesToHex(schnorr.getPublicKey(myKey));
          if (prep.signer_xonly && prep.signer_xonly !== myXonly) {
            setError('The connected key does not match the funding address. Reconnect the wallet that owns the funds.');
            return;
          }
          // VERIFY, THEN SIGN, AND ALWAYS. Two things used to be wrong here, and they compounded.
          // The key signed prep.inputs[i].sighash - raw bytes of the server's choosing - and only
          // afterwards rebuilt the transaction; and that rebuild was itself wrapped in a condition
          // on the deploy plan being present, so a response that simply omitted the plan skipped
          // the entire bind. The old note justified that by pointing at a re-verification inside
          // the submit endpoint. No such re-verification exists: that handler assembles the
          // signature scripts and broadcasts, and checks no signature at all. A response omitting
          // the plan could therefore walk away with a valid signature by this key over a
          // transaction it wrote itself, and broadcast that instead.
          //
          // Now the digests are rebuilt first, from the locally compiled lock, this address and
          // this amount; the key signs those; and a prepare with no rebuildable plan is refused
          // rather than trusted. A "lock any amount" deploy may pull together N of the deployer's
          // UTXOs, and the SAME key signs them all because every funding UTXO is the deployer's.
          const verifyOpts = {
            signerXonly: myXonly,
            intendedRedeemHex,
            deployerAddress: address,
            stakeSompi,
          };
          try {
            const { verifyDeployBeforeSubmit, deployLocalSighashes } = await import('../lib/redeemer/walletSigner.js');
            const localSighashes = deployLocalSighashes(prep, verifyOpts);
            const signatures = buildDeploySignatures(
              localSighashes.map((sighash, index) => ({ index, sighash })),
              (sh) => schnorr.sign(sh, myKey),
            );
            await verifyDeployBeforeSubmit(prep.deploy_plan, signatures, {
              ...verifyOpts,
              serverSighashes: prep.inputs,
            });
            submitBody = { session_id: prep.session_id, signatures };
          } catch (e) {
            setError(e && e.message ? e.message : String(e));
            return;
          }
        } else {
          // WALLET STRATEGY: a connected sign-capable wallet (KasWare / OKX / Kastle) funds the
          // deploy via a popup. signCovenantDeploy returns { signatures:[{index, signature_hex}] }
          // and FAILS CLOSED (it throws an honest error if the wallet cannot sign the funding tx),
          // so we never blind-submit. Surface that reason and stop rather than risk a doomed tx.
          try {
            // Same three facts the key path above uses. signDeployWithWallet refuses without
            // them, because "a key the response named signed something" is not the same claim as
            // "your address locked your amount into your covenant".
            const walletRes = await signCovenantDeploy(prep, {
              signerXonly: prep.signer_xonly,
              intendedRedeemHex,
              deployerAddress: address,
              stakeSompi,
            });
            submitBody = { session_id: prep.session_id, signatures: walletRes.signatures };
          } catch (e) {
            setError(`Wallet could not sign this deploy: ${e && e.message ? e.message : e}`);
            return;
          }
        }
        const sub = await fetch(apiUrl('/covenant/p2sh/submit-deploy'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(submitBody),
        }).then((r) => r.json());
        if (!sub.success) { setError(sub.error || 'Deploy broadcast failed.'); return; }
        if (localRecordUnsaved(sub)) {
          setError(unsavedRecordMessage(sub.deploy_tx_id));
          return;
        }
        setMine((m) => [{
          tx: sub.deploy_tx_id, p2sh: sub.p2sh_address, kind: sub.redeem_kind, kas: sub.locked_kas,
          redeem_script_hex: sub.redeem_script_hex || prep.redeem_script_hex || null,
          preimage, dev: false, nonCustodialDeploy: true, lock_daa: redeem.lock_daa || null, spent: null,
          reality: isHybridKind ? 'hybrid' : 'on-chain',
          // Real-member multisig: keep the quorum on the row so its honest
          // spend-boundary note can say exactly what this covenant can do today.
          ...(msCfg ? { msReal: true, msRequired: msCfg.required, msMembers: msCfg.pubkeys_hex.length } : {}),
          // Real-owner deadman: keep the heir on the row so the honest
          // who-can-do-what-when note (and the bundle-handover reminder) render.
          ...(dmCfg ? { dmReal: true, dmHeir: dmCfg.heir_xonly } : {}),
        }, ...m]);
        setJustDeployedTx(sub.deploy_tx_id);
        if (onDeployed && sub.deploy_tx_id) onDeployed(`${sub.deploy_tx_id}:0`);
        if (sub.deploy_tx_id && !claimOnly) {
          try { sessionStorage.setItem('covex.lastCovenant', sub.deploy_tx_id); } catch { /* ignore */ }
          navigate(`/covenant/${encodeURIComponent(`${sub.deploy_tx_id}:0`)}/studio`);
        }
        return;
      }

      // Server-assisted fallback: the multisig demo locks to the two dev wallets, so it is
      // funded + signed server-side with use_dev_mode (server-assisted demo only).
      const body = { network: net, deployer_addr: address || '', use_dev_mode: true, stake_kas: stakeKas, redeem };
      const res = await fetch(apiUrl('/covenant/p2sh/deploy'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const j = await res.json();
      if (!j.success) { setError(j.error || 'Deploy failed.'); return; }
      setMine((m) => [{
        tx: j.deploy_tx_id, p2sh: j.p2sh_address, kind: j.redeem_kind, kas: j.locked_kas,
        redeem_script_hex: j.redeem_script_hex || null,
        preimage, dev: usesDevWallets, lock_daa: redeem.lock_daa || null, spent: null,
        reality: isHybridKind ? 'hybrid' : 'on-chain',
      }, ...m]);
      setJustDeployedTx(j.deploy_tx_id);
      if (onDeployed && j.deploy_tx_id) onDeployed(`${j.deploy_tx_id}:0`);
      if (j.deploy_tx_id && !claimOnly) {
        try { sessionStorage.setItem('covex.lastCovenant', j.deploy_tx_id); } catch { /* ignore */ }
        navigate(`/covenant/${encodeURIComponent(`${j.deploy_tx_id}:0`)}/studio`);
      }
    } catch (e) {
      setError('Network error: ' + e.message);
    } finally {
      setBusy(false);
    }
  }

  // Every spend-success site goes through here, so a covenant with no row yet (an external
  // one, per withSpendRecorded above) gains one from the landed spend instead of vanishing.
  const recordSpend = (c, patch) => setMine((m) => withSpendRecorded(m, c, patch));

  async function redeem(c) {
    setError(null);
    setRecoverTx(null);
    // SUMMON THE WALLET WINDOW FROM THE CLICK, before the first await. The hosted Covex Wallet
    // approves in a separate window, and a browser only permits window.open/focus while the
    // user's activation is live; every await risks spending it, after which the approval card is
    // created in a window nobody can see and this surface hangs on a spinner. A no-op returning
    // true for extensions and dev mode, so only the hosted wallet is affected.
    if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
      setError('Your browser blocked the wallet window. Allow pop-ups for covex.studio, then press Redeem again.');
      return;
    }
    setBusy(true);
    try {
      const myKey = devMode?.privateKeyHex;
      const dest = (c.destOverride && c.destOverride.trim()) || (c.dev ? (address || '') : address);
      // canonicalKindBase folds the wizard alias relative_timelock -> rcsv: a relative-timelock
      // deploy is stored/returned by the backend as redeem_kind 'rcsv:<min_sequence>', so c.kind is
      // already 'rcsv:N' here; the alias also covers a record that carries the raw wizard string.
      const kindBase = canonicalKindBase(c.kind || 'singlesig');
      // Every DETERMINISTIC primitive is now non-custodially redeemable in the browser:
      // the single-signer kinds AND the multi-party kinds (multisig, HTLC, channel,
      // and - plan I6 - deadman, whose exclusion was frontend-only: the backend
      // prepare-spend allowed it all along; rcsv redeems like the absolute timelock,
      // GAP 7). The DAG enforces them and Covex only relays the signed tx.
      // oracle_* still co-sign server-side (the oracle key is consensus-required by
      // design). The list lives in lib/multiparty/noncustodialSpend.js behind an
      // exact-set test - widening it must go red there.
      // External (non-Covex) covenants carry their own redeem script + outpoint so the
      // server can build the spend with no stored record.
      const external = c.redeem_script_hex
        ? { redeem_script_hex: c.redeem_script_hex, outpoint_index: c.outpoint_index || 0, redeem_kind: c.kind }
        : {};
      // NON-CUSTODIAL redeem (the non-custodial path): fetch the unsigned sighash, sign it HERE
      // with a BIP340 Schnorr signature for every required signer whose key we hold (and
      // graft in any pasted co-signer signatures), then send ONLY the 64-byte signatures
      // (plus a preimage for hashlock / HTLC claim). No private key ever leaves the device,
      // so funds are spendable even if Covex is fully removed (reproducible with the
      // published redeem + recover-covenant.mjs).
      // WALLET STRATEGY (the primary money path): no in-browser key, but a sign-capable wallet
      // (KasWare / OKX / Kastle) is connected. Prepare the spend, then have the wallet popup sign
      // input 0; signCovenantSpend rebuilds the exact tx, hands it to the wallet, EXTRACTS the
      // 64-byte BIP340 signature, and FAIL-CLOSED verifies it against the local output-checked tx
      // before returning. We submit ONLY the verified signature, never a blind wallet blob. This
      // covers the single-signer non-custodial kinds (singlesig / hashlock / timelock / rcsv);
      // multi-party kinds keep the local-key co-sign path below.
      const SINGLE_SIGNER = ['singlesig', 'hashlock', 'timelock', 'rcsv', 'deadman', 'binary_oracle_select', 'parimutuel_bid'];
      if (!myKey && canSignCovenant && SINGLE_SIGNER.includes(kindBase)) {
        const prep = await fetch(apiUrl('/covenant/p2sh/prepare-spend'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ network: net, deploy_tx_id: c.tx, destination_addr: dest, branch: c.branch || undefined, ...external }),
        }).then((r) => r.json());
        if (!prep.success) { setError(prep.error || 'Could not prepare the spend.'); return; }
        const signerXonly = (prep.signer_xonly || (prep.required_signers && prep.required_signers[0] && prep.required_signers[0].xonly) || '').toLowerCase();
        if (!signerXonly) { setError('The spend plan did not name a signer key. Use the recovery key tool.'); return; }
        // Bind the prepared spend to the covenant the user actually clicked. Nothing else does:
        // the recomputed digest proves the signature covers the transaction described, but not
        // that the transaction described is the one that was asked for, so a plan pointing at a
        // different outpoint (or a different redeem script) verified perfectly happily.
        const planErr = spendPlanMatchesRow(prep.spend_plan, c);
        if (planErr) { setError(planErr); setRecoverTx(c.tx); return; }
        let walletRes;
        try {
          // signCovenantSpend rebuilds the tx, asserts output == input - fee paying `dest`,
          // signs input 0 via the wallet popup, and verifies the signature fail-closed. It throws
          // an honest error (steering to the recovery key tool) if the wallet cannot sign this
          // covenant input, so we never submit an unverified signature.
          walletRes = await signCovenantSpend(prep.spend_plan, { intendedDest: dest, signerXonly });
        } catch (e) {
          setError(`Wallet could not sign this covenant spend: ${e && e.message ? e.message : e}`);
          setRecoverTx(c.tx);
          return;
        }
        const subBody = { session_id: prep.session_id, signature_hex: walletRes.signatures[0].signature_hex };
        if (prep.needs_preimage) subBody.preimage_hex = c.preimage;
        const sub = await fetch(apiUrl('/covenant/p2sh/submit-signed'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(subBody),
        }).then((r) => r.json());
        if (!sub.success) { setError(sub.error || 'Submit failed.'); return; }
        if (localRecordUnsaved(sub)) {
          setError(unsavedRecordMessage(sub.spend_tx_id));
          setRecoverTx(c.tx);
          return;
        }
        recordSpend(c, { spent: sub.spend_tx_id, nonCustodial: true });
        return;
      }
      if (isNoncustodialSpendKind(kindBase) && myKey) {
        const prep = await fetch(apiUrl('/covenant/p2sh/prepare-spend'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ network: net, deploy_tx_id: c.tx, destination_addr: dest, branch: c.branch || undefined, ...external }),
        }).then((r) => r.json());
        if (!prep.success) { setError(prep.error || 'Could not prepare the spend.'); return; }
        // Same bind as the wallet branch: verifyAndSignSpend proves the signature covers the
        // transaction the plan describes, but nothing there proves the plan describes the
        // covenant the user clicked.
        const planErr = spendPlanMatchesRow(prep.spend_plan, c);
        if (planErr) { setError(planErr); return; }
        const myXonly = bytesToHex(schnorr.getPublicKey(myKey)).toLowerCase();
        // Required signers (multi-party) or the single signer (single-signer kinds).
        const required = (prep.required_signers && prep.required_signers.length)
          ? prep.required_signers
          : (prep.signer_xonly ? [{ role: 'signer', xonly: prep.signer_xonly }] : []);
        // Collect signatures: our in-browser key signs the sighash for any required signer
        // it matches; pasted co-signer signatures cover the rest.
        const sigMap = {};
        (c.cosigs || []).forEach((cs) => { if (cs.xonly && cs.sig) sigMap[cs.xonly.toLowerCase().replace(/^0x/, '')] = cs.sig; });
        // Trust-audit item #1: do NOT blind-sign the server's digest. Rebuild the spend tx from
        // the server's spend_plan CLIENT-SIDE, assert it pays OUR destination (the UI value `dest`)
        // exactly input - fee and nothing else, then sign the LOCAL tx. Fail-closed: refuse to sign
        // on any mismatch (the safe direction). The sig is valid only for the verified tx, so the
        // server cannot have stored a tx that redirects funds.
        let mySig;
        try {
          // Normalize the kit network id to what buildUnsignedSpend accepts (same as Recover.jsx):
          // getCurrentNetwork() can return 'mainnet-1', which the strict prefix map would reject.
          const netId = net === 'mainnet-1' ? 'mainnet' : net;
          const verified = await verifyAndSignSpend(prep.spend_plan, myKey, { intendedDest: dest, networkId: netId });
          mySig = verified.signatureHex; // 64-byte BIP340 over the locally rebuilt + output-verified tx
        } catch (e) {
          setError(`Local verification failed, refusing to sign: ${e && e.message ? e.message : e}. Do not proceed; report this.`);
          return;
        }
        // TRUE M-OF-N MULTISIG SPEND + client-side co-signature validation (multi-party
        // plan I2). The on-chain redeem script is the quorum source of truth: any m of
        // the n member signatures spend it (the backend satisfier has always accepted an
        // m-subset; the over-requirement was frontend-only). Every pasted co-signature is
        // verified HERE, against the locally recomputed sighash, before anything is
        // submitted - a bad co-sig is caught in this browser, not by a node rejection.
        // The dev-wallet demo (c.dev) keeps its server-assisted path below, unchanged.
        if (kindBase === 'multisig' && !c.dev) {
          const plan = prep.spend_plan;
          let ms;
          try {
            ms = parseMultisigRedeem(plan.redeem_hex);
          } catch (e) {
            setError(`This multisig redeem script could not be parsed: ${e && e.message ? e.message : e}`);
            return;
          }
          // The plan's redeem must BE this covenant's redeem (when we know it).
          if (c.redeem_script_hex && plan.redeem_hex
              && String(plan.redeem_hex).toLowerCase() !== String(c.redeem_script_hex).trim().replace(/^0x/i, '').toLowerCase()) {
            setError('The server returned a different redeem script than this covenant\'s. Refusing.');
            return;
          }
          // Recompute the sighash LOCALLY from the verified plan + OUR destination
          // (spendPlanSighashHex re-checks output = input - fee and the sig-op count).
          let localSighash;
          try {
            localSighash = spendPlanSighashHex(plan, { intendedDest: dest });
          } catch (e) {
            setError(`Could not recompute the spend sighash locally: ${e && e.message ? e.message : e}. Refusing to collect signatures against an unverified digest.`);
            return;
          }
          // Tripwire 1: our own signature - produced by the verified redeemer over the
          // locally rebuilt tx - must verify over the recomputed sighash. Binds the hash
          // the co-signers sign to the tx we just verified pays OUR destination.
          if (!schnorr.verify(mySig, localSighash, myXonly)) {
            setError('Local sighash recomputation does not match the signature the verified redeemer produced. Refusing - report this.');
            return;
          }
          // Tripwire 2: the sighash the server advertised to co-signers must equal ours,
          // or the seats would be signing different parameters.
          //
          // KNOWN FAIL-CLOSED (docs/SIGHASH_PARITY.md "Alignment attempt REFUTED"): today
          // this refuses EVERY honest multisig spend. localSighash is the EMPTY-payload
          // digest (spendPlanSighashHex above passes no payloadHex; and mySig from the
          // pre-Toccata wasm is also ZERO_HASH-based, so Tripwire 1 passes), while
          // prep.sighash is the backend's NON-empty (b"covex-p2sh-spend") Toccata digest -
          // the two never match. No funds are at risk; the spend is just blocked. The fix
          // is to recompute localSighash WITH the marker (payloadHex: plan.payload_hex) so
          // it equals prep.sighash, and to sign that digest with a raw schnorr.sign (the
          // TN12-proven games/pot pattern) instead of the wasm signInput inside
          // verifyAndSignSpend. That is a fund-path change gated on a real TN12 m-of-n e2e.
          if (prep.sighash && String(prep.sighash).toLowerCase() !== localSighash) {
            setError('The server advertised a different sighash than the locally recomputed one - co-signers could be signing different parameters. Refusing.');
            return;
          }
          const q = collectQuorum({
            redeemHex: plan.redeem_hex,
            sighashHex: localSighash,
            entries: c.cosigs || [],
            local: { xonly: myXonly, sigHex: mySig },
          });
          if (!q.ok) {
            // Not submittable yet: open the collection panel with the EXACT parameters
            // every co-signer must sign, and say precisely what is wrong/missing.
            // I8: generate the portable signing request from the verified plan + OUR
            // destination, and bind it to the locally recomputed sighash. Fail-closed:
            // if the container cannot be built or disagrees with the local sighash,
            // no request is shown (plain-line collection still works) rather than an
            // unverified one.
            let requestJson = null;
            let requestHash = null;
            try {
              const sreq = signingRequestFromSpendPlan(plan, { network: net, destination: dest });
              if (sreq.sighash_hex === localSighash) {
                requestJson = encodeSigningRequest(sreq);
                requestHash = sreq.content_hash;
              }
            } catch { /* fail-closed: no portable request */ }
            setCosign({
              covenant: c,
              redeemHex: String(plan.redeem_hex).toLowerCase(),
              localSeat: { xonly: myXonly, sigHex: mySig },
              required: q.required,
              total: q.total,
              members: ms.members,
              sighashHex: localSighash,
              lockTime: plan.lock_time ?? 0,
              sequence: plan.sequence ?? 0,
              destination: dest,
              feeSompi: plan.fee_sompi,
              requestJson,
              requestHash,
            });
            setError(q.errors.length
              ? q.errors.join(' ')
              : `This is a ${q.required}-of-${q.total} multisig: ${q.signedCount} valid signature(s) so far, ${q.required - q.signedCount} more needed. Collect them in the co-signature panel below - each member signs the exact sighash shown there.`);
            return;
          }
          // Exactly m validated signatures, in script order (the backend maps by xonly
          // and assembles the m-subset satisfier; the node enforces exactly m).
          const sub = await fetch(apiUrl('/covenant/p2sh/submit-signed'), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: prep.session_id, signatures: q.signatures }),
          }).then((r) => r.json());
          if (!sub.success) { setError(sub.error || 'Submit failed.'); return; }
          if (localRecordUnsaved(sub)) {
            setError(unsavedRecordMessage(sub.spend_tx_id));
            setRecoverTx(c.tx);
            return;
          }
          setCosign(null);
          setCosignText('');
          recordSpend(c, { spent: sub.spend_tx_id, nonCustodial: true });
          return;
        }
        let signedAny = false;
        required.forEach((r) => {
          const x = (r.xonly || '').toLowerCase().replace(/^0x/, '');
          if (x && x === myXonly) { sigMap[x] = mySig; signedAny = true; }
        });
        const missing = required.filter((r) => !sigMap[(r.xonly || '').toLowerCase().replace(/^0x/, '')]);
        if (required.length > 0 && (signedAny || (c.cosigs || []).length)) {
          if (missing.length) {
            setError(`Need signature(s) from: ${missing.map((m) => m.role || m.xonly.slice(0, 10)).join(', ')}. Paste each co-signer's signature in the co-signer field.`);
            return;
          }
          const subBody = { session_id: prep.session_id };
          if (required.length <= 1) {
            subBody.signature_hex = sigMap[(required[0].xonly || '').toLowerCase().replace(/^0x/, '')] || mySig;
          } else {
            subBody.signatures = required.map((r) => ({ signer_xonly: r.xonly, signature_hex: sigMap[(r.xonly || '').toLowerCase().replace(/^0x/, '')] }));
          }
          if (prep.needs_preimage) subBody.preimage_hex = c.preimage;
          const sub = await fetch(apiUrl('/covenant/p2sh/submit-signed'), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(subBody),
          }).then((r) => r.json());
          if (!sub.success) { setError(sub.error || 'Submit failed.'); return; }
          if (localRecordUnsaved(sub)) {
            setError(unsavedRecordMessage(sub.spend_tx_id));
            setRecoverTx(c.tx);
            return;
          }
          recordSpend(c, { spent: sub.spend_tx_id, nonCustodial: true });
          return;
        }
        // Our in-browser key matches no required signer and no co-signer sigs were
        // supplied; fall through to the server-assisted path rather than signing nothing.
      }
      // TRUSTLESS GUARANTEE: the server-assisted fallback below would post private_key_hex.
      // On the live network a generated/imported wallet's key must NEVER leave the device, so the
      // fallback is refused here (only the non-custodial local-signing and wallet-strategy paths
      // above are allowed). The guard copy lives in lib/enforcement-copy.js: it points at the
      // recovery-bundle + offline-tool path and the sign-capable wallet path, the ones that
      // actually exist. Pinned by mainnetRedeemGuardCopy.test.js.
      //
      // WHICH refusal, though, has to match what actually stopped the spend. This is the last
      // branch of redeem(), so it also caught the case where the kind was fine and the page had
      // no signer at all: on /claim with no wallet attached a singlesig covenant got the
      // covenant-type text, which lists single-key covenants as redeemable one clause later,
      // and nothing said that nothing here could sign. redeemRefusalCopy splits those two.
      if (isMainnetNetwork(net) && !c.dev) {
        setError(redeemRefusalCopy({
          hasSigner: Boolean(myKey) || Boolean(canSignCovenant),
          kindWalletSignable: SINGLE_SIGNER.includes(kindBase),
        }));
        setRecoverTx(c.tx);
        return;
      }
      // Server-assisted fallback (HTLC/multisig/channel kinds, dev-wallet covenants, or a
      // key we do not hold). The non-custodial path above is preferred wherever it applies.
      const body = { network: net, deploy_tx_id: c.tx, destination_addr: dest, ...external };
      if (c.dev) body.use_dev_mode = true;
      else { body.use_dev_mode = false; body.private_key_hex = myKey; }
      if (kindBase === 'hashlock') body.preimage_hex = c.preimage;
      const res = await fetch(apiUrl('/covenant/p2sh/spend'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const j = await res.json();
      if (!j.success) { setError(j.error || 'Redeem failed (a timelock may not have elapsed yet).'); return; }
      recordSpend(c, { spent: j.spend_tx_id });
    } catch (e) {
      setError('Network error: ' + e.message);
    } finally {
      setBusy(false);
    }
  }

  // Interact with an EXTERNAL covenant (not in our records): build a synthetic entry from
  // the supplied redeem script + outpoint and run the same non-custodial redeem.
  function interactExternal() {
    setError(null);
    const closed = claimKindClosed(ext.kind);
    if (closed) {
      setError(closed);
      return;
    }
    if (!ext.redeem_script_hex.trim() || !ext.tx.trim()) {
      setError('Supply the redeem script hex and the funding tx id.');
      return;
    }
    const spendKind = claimApiKind(ext.kind);
    const spendBranch = claimApiBranch(ext.kind, ext.branch);
    const step = spendStep({
      kind: spendKind,
      lock_daa: ext.lock_daa,
      tip_daa: tipDaa,
      tx: ext.tx,
      branch: spendBranch || '',
    });
    if (step.needsPreimage && !ext.preimage.trim()) {
      setError(step.missingPreimage);
      return;
    }
    // Parse pasted co-signer signatures: plain "xonly:signature" lines OR I8
    // signed-response JSON lines. No sighash binding is known before the first
    // prepare attempt; entries flow into collectQuorum, which verifies every
    // signature against the locally recomputed sighash (malformed lines become
    // error entries there and poison the multisig quorum instead of vanishing).
    const cosigs = normalizeCosigEntries(ext.cosigs, {});
    const c = {
      tx: ext.tx.trim(),
      kind: spendKind,
      dev: false,
      preimage: ext.preimage.trim() || null,
      branch: spendBranch,
      cosigs,
      outpoint_index: Number(ext.outpoint) || 0,
      redeem_script_hex: ext.redeem_script_hex.trim(),
      destOverride: ext.dest.trim() || null,
      p2sh: 'external',
      kas: '',
      external: true,
      spent: null,
    };
    // NOT listed yet. Both fields above are whatever the user typed, so listing the covenant
    // here asserted "Deployed and live on-chain" for a tx id nothing had looked up: see
    // withSpendRecorded, which now owns the only way an external covenant reaches that list.
    redeem(c);
  }

  // Hand the user EVERYTHING needed to spend this covenant if Covex disappears: the redeem
  // script + outpoint + secret, plus instructions to broadcast through ANY Kaspa node. The
  // literal acid test of trustlessness, downloaded at deploy time so it survives a closed tab.
  function downloadRecoveryBundle(c) {
    const bundle = {
      _README: [
        'Covex self-recovery bundle. This is everything required to SPEND this covenant',
        'WITHOUT Covex. The redeem script is not a secret; it is required to spend and is',
        'safe to keep. To recover: reconstruct + sign the spend with your own key using',
        'tools/recover-covenant.mjs (or any Kaspa script tooling) and broadcast it to ANY',
        'Kaspa node (your own kaspad or any public node). You do not need Covex.',
        c.preimage ? 'KEEP the preimage safe: a hashlock cannot be spent without it.' : null,
      ].filter(Boolean),
      network: net,
      deploy_tx_id: String(c.tx || '').split(':')[0],
      outpoint_index: c.outpoint_index || 0,
      p2sh_address: c.p2sh,
      redeem_kind: c.kind,
      redeem_script_hex: c.redeem_script_hex,
      signer_xonly: c.signer_xonly || null,
      lock_daa: c.lock_daa || null,
      preimage_hex: c.preimage || null,
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `covex-recovery-${bundle.deploy_tx_id.slice(0, 12)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const KindIcon = KINDS.find((k) => k.id === kind)?.icon || ShieldCheck;
  // The oracle covenants are hybrid: custody/payout settle on-chain, but the
  // deployer-bound resolver decides the outcome. Only the pure P2SH primitives are on-chain-only.
  const isHybridKind = ['oracle_enforced', 'oracle_enforced_refundable', 'oracle_escrow', 'oracle_escrow_refundable'].includes(kind);
  // Covex holds NO oracle signing key, so EVERY oracle kind must name an external resolver: the
  // key field is required, not optional, and there is no default to gate it off in favour of.
  // The refundable kinds additionally carry a CSV refund branch, so the funder can reclaim if the
  // named resolver never acts; the non-refundable ones cannot, which the UI states plainly.
  const kindNeedsExternalResolver = ORACLE_KINDS.includes(kind);
  const kindHasRefundBranch = /_refundable$/.test(kind);

  return (
    <div className={claimOnly && !effectiveEmbedded
      ? 'relative w-full max-w-3xl mx-auto px-4 pt-14 pb-16 space-y-6'
      : effectiveEmbedded
        ? 'relative w-full space-y-6'
        : 'relative w-full max-w-5xl mx-auto px-4 py-10 space-y-8'}>
      {/* Ambient aurora behind the deploy hero. Claim is a form, so it does not paint one. */}
      {!effectiveEmbedded && !claimOnly && (
        <div
          className="covex-aurora"
          aria-hidden="true"
          style={{ top: 0, left: 0, right: 0, marginLeft: 'auto', marginRight: 'auto', width: 620, height: 280, maxWidth: '92vw' }}
        />
      )}

      {claimOnly && !effectiveEmbedded && (
        <header className="relative isolate z-10 max-w-3xl">
          <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">Claim</p>
          <h1 className="relative z-10 h-display text-white light:text-slate-900">Claim a <span className="text-kaspa-green light:text-teal-700">covenant</span></h1>
          <p className="lede relative z-10 mt-5 max-w-2xl">
            Paste the redeem script. The page builder under the spend opens from that redeem. A funding outpoint is only for the spend. This browser signs the spend. The key is never sent.
          </p>
        </header>
      )}

      {!effectiveEmbedded && !claimOnly && (
      <header className="relative z-10 max-w-3xl">
        <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">Deploy</p>
        <h1 className="h-display text-white light:text-slate-900">Deploy an enforced <span className="text-kaspa-green light:text-teal-700">covenant</span></h1>
        <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-2">
          {isHybridKind ? (
            <Badge variant="hybrid" dot className="shrink-0 text-[10px] font-bold uppercase tracking-wider" aria-label="Hybrid: script-locked custody with a configured off-chain outcome input">
              Hybrid
            </Badge>
          ) : (
            <Badge variant="on-chain" dot className="shrink-0 text-[10px] font-bold uppercase tracking-wider" aria-label="On-chain: trustless, script-enforced by Kaspa consensus">
              On-chain
            </Badge>
          )}
          {templateName && (
            <span className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border border-white/15 bg-white/[0.04] text-gray-300 light:border-slate-200 light:bg-slate-100 light:text-slate-700 text-[10px] font-medium tracking-wide max-w-full">
              <Palette size={11} className="shrink-0 text-kaspa-green" aria-hidden="true" />
              <span className="truncate">Design: {templateName}</span>
            </span>
          )}
        </div>
        <p className="lede mt-5 max-w-2xl">
          {isHybridKind ? (
            <>Custody is script-locked on Kaspa, while the winning branch also needs the configured outcome input. Depending on the selected kind, that input is a committed secret reveal or a signature from the configured public key. Confirm the provider identity, operator relationship, decision method, and timeout path. The outcome input is not trustless.</>
          ) : (
            <>These covenants are enforced by Kaspa consensus itself. Funds lock to a script hash and can only move by satisfying
            the script, no resolver, no trust. Every spend was proven against the real Kaspa script engine before this shipped.</>
          )}
        </p>
      </header>
      )}

      {!effectiveEmbedded && !claimOnly && isMainnet && (
        <div className="relative z-10 glass-panel p-4 border-emerald-500/30 bg-emerald-500/[0.05]">
          <p className="text-sm text-emerald-200">
            Your wallet signs the funding transaction in this browser. The key is never sent.
            Deploys still require the owner to have enabled the covenant check.
          </p>
          <p className="mt-2 text-[12px] text-emerald-200/80 leading-snug">
            M-of-N multisig deploys with the keys you list, signed in this browser.{' '}
            {dmReal
              ? "The connected key signs this dead-man's switch in the browser."
              : "Owner or heir funds from Build. This older form does not fund it."}{' '}
            Secret or refund, both keys, several keys, and a time-decaying lock fund from Build. A conditional outcome stays closed. Time decay spends on Claim after it is funded. Resolver locks stay closed on the live API.
            Conditional-outcome covenants deploy when you bind a resolver&apos;s published YES/NO hashes: anyone can fund the lock, the resolver reveals one secret after the event, and that side&apos;s key claims. A silent resolver refunds after the relative delay. Proportional N-winner splits are still built as a settlement transaction the winning key signs; KIP-10 output binding is not on yet, so label that settlement honestly.
          </p>
        </div>
      )}

      {/* Kind picker - premium selectable tiles (hover-lift + selected ring).
          Hidden in claim mode: deploying now lives on the Build page. */}
      {!claimOnly && (
      <div className="relative z-10 grid grid-cols-2 md:grid-cols-4 gap-3">
        {KINDS.map((k) => {
          const Icon = k.icon;
          const active = kind === k.id;
          // Honest deploy-reality chip: DEV_WALLET_KINDS deploy via server-assisted
          // dev wallets (not a non-custodial deploy), so flag them so a user
          // is not led into a dead-end. The single-signer primitives are non-custodial and
          // mainnet-capable.
          const isDevWalletKind = DEV_WALLET_KINDS.includes(k.id);
          const isMainnetCapable = MAINNET_CAPABLE_KINDS.includes(k.id);
          // Backend-gated kinds (KIP-10 output-binding) are refused by the backend until their
          // e2e is proven, so never offer them as a deployable tile.
          const gated = kindGated(k.id);
          // LIVE-NETWORK DEAD-END GUARD: on the live network, only the non-custodial single-signer
          // kinds can actually deploy. The dev-wallet kinds (multisig/htlc/channel/deadman/timedecay/
          // oracle_*) route through use_dev_mode, which the backend rejects on the live network
          // ("dev mode is disabled"). So rather than render an advertised tile that errors on
          // deploy, disable it with an honest note. Gated kinds are disabled on every network.
          // A protocol-capable kind may still be server-assisted on this page. Mainnet refuses
          // that path, so only the two kinds with an explicit real-key mode remain selectable.
          const serverOnlyHere = isDevWalletKind && k.id !== 'multisig' && k.id !== 'deadman';
          const mainnetUnavailable = (isMainnet && (!isMainnetCapable || serverOnlyHere)) || gated;
          const devPathReason = 'This older form does not fund this lock. Fund it from Build, where your own keys sign.';
          const disabledReason = gated
            ? 'Gated behind a backend feature flag until its on-chain end-to-end is proven (KIP-10 output-binding). Not deployable yet.'
            // Plan I1/I6: multisig and dead-man sign non-custodially with the user's own
            // keys (no dev wallets), so the shared reason would be inaccurate for them.
            : (isMainnet && (k.id === 'multisig' || k.id === 'deadman'))
            ? 'The non-custodial signing flow is on Build. This older form does not fund this lock.'
            : devPathReason;
          return (
            <button
              key={k.id}
              type="button"
              onClick={() => { if (!mainnetUnavailable) setKind(k.id); }}
              aria-pressed={active}
              aria-label={mainnetUnavailable ? `${k.label}. ${disabledReason}` : k.label}
              disabled={mainnetUnavailable}
              title={mainnetUnavailable ? disabledReason : undefined}
              className={`hover-lift group relative overflow-hidden text-left p-4 rounded-2xl border transition-all ${
                mainnetUnavailable
                  ? 'border-white/[0.06] bg-white/[0.01] opacity-55 cursor-not-allowed light:border-slate-200 light:bg-slate-50'
                  : active
                  ? 'border-kaspa-green/60 bg-kaspa-green/[0.07] ring-1 ring-kaspa-green/50'
                  : 'glass-panel'
              }`}
            >
              {active && !mainnetUnavailable && (
                <span
                  aria-hidden="true"
                  className="absolute top-0 inset-x-0 h-[3px]"
                  style={{ background: 'linear-gradient(90deg, transparent, #49EACB, transparent)' }}
                />
              )}
              <div className="flex items-start justify-between gap-2">
                <span
                  className={`grid place-items-center h-9 w-9 rounded-xl border transition-colors shrink-0 ${
                    active && !mainnetUnavailable ? 'border-kaspa-green/40 bg-kaspa-green/10' : 'border-white/10 bg-white/[0.03] group-hover:border-white/20 light:border-slate-200 light:bg-slate-100 light:group-hover:border-slate-300'
                  }`}
                >
                  <Icon size={18} className={active && !mainnetUnavailable ? 'text-kaspa-green' : 'text-gray-300 light:text-slate-700'} />
                </span>
                {gated ? (
                  <span
                    title="Gated behind a backend feature flag until its on-chain end-to-end is proven (KIP-10 output-binding). Not deployable yet."
                    className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border border-slate-500/40 bg-slate-500/15 text-slate-300 text-[10px] font-bold uppercase tracking-wider light:border-slate-300 light:bg-slate-200 light:text-slate-600"
                  >
                    Gated
                  </span>
                ) : mainnetUnavailable ? (
                  <span
                    title={disabledReason}
                    className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border border-slate-500/40 bg-slate-500/15 text-slate-300 text-[10px] font-bold uppercase tracking-wider light:border-slate-300 light:bg-slate-200 light:text-slate-600"
                  >
                    Not open
                  </span>
                ) : !isMainnetCapable && NONCUSTODIAL_TESTNET_KINDS.includes(k.id) ? (
                  // Multisig (plan I1) / deadman (plan I6): the non-custodial signing flow
                  // is real (user keys, browser signature), but the kind stays gated on the
                  // live network - a third, honest state between "gated" and "ready".
                  <span
                    title={k.id === 'multisig'
                      ? 'Several keys fund from Build. This older form does not fund this lock.'
                      : 'Owner or heir funds from Build. This older form does not fund this lock.'}
                    className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 text-[10px] font-bold uppercase tracking-wider"
                  >
                    Built, gated
                  </span>
                ) : isDevWalletKind ? (
                  <span
                    title="Deploys via server-assisted dev wallets, not a non-custodial deploy. Honest demo of the primitive."
                    className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border border-amber-500/40 bg-amber-500/15 text-amber-300 text-[10px] font-bold uppercase tracking-wider"
                  >
                    Server-assisted demo
                  </span>
                ) : null}
              </div>
              <div className="mt-2.5 text-sm font-semibold text-white light:text-slate-900">{k.label}</div>
              <div className="mt-1 text-[11px] text-gray-400 light:text-slate-600 leading-snug">{k.blurb}</div>
            </button>
          );
        })}
      </div>
      )}

      {/* Param form. Hidden in claim mode with the picker above. */}
      {!claimOnly && (
      <div className="relative z-10 glass-panel p-6 space-y-4">
        <div className="flex items-center gap-2 text-white light:text-slate-900 font-semibold"><KindIcon size={16} className="text-kaspa-green" /> Parameters</div>
        {usesDevWallets && (
          <p className="text-[11px] text-amber-300 light:text-amber-600 leading-snug border border-amber-500/30 bg-amber-500/[0.06] rounded-xl px-3 py-2">
            This server-assisted demo does not deploy on Kaspa. Fund this lock from Build, where your own keys sign.
          </p>
        )}
        <label className="block">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-gray-300 light:text-slate-700">Deposit to lock (KAS)</span>
              {/* Lock-any-amount: the funding tx can pull together as many of your UTXOs as it
                  needs, so the lockable amount is bounded only by your total balance, not by a
                  single UTXO. "Max" leaves a tiny fee headroom. Only for your-own-funds kinds. */}
              {!usesDevWallets && address && (
                <span className="flex items-center gap-2">
                  {availKas != null && (
                    <span className="text-[11px] text-gray-400 light:text-slate-600 font-mono">
                      avail {Number(availKas.toFixed(4))} KAS
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={setStakeToMax}
                    disabled={balLoading}
                    title="Send your whole balance (less a tiny fee headroom). The funding tx combines as many of your UTXOs as needed."
                    className="inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-semibold px-2 py-0.5 rounded border border-kaspa-green/40 bg-kaspa-green/10 text-kaspa-green hover:bg-kaspa-green/20 transition-colors disabled:opacity-60 light:border-emerald-500/40 light:bg-emerald-500/10 light:text-emerald-600"
                  >
                    {balLoading ? <Loader2 size={11} className="animate-spin" /> : null} Max
                  </button>
                </span>
              )}
            </div>
            <input value={stake} onChange={(e) => setStake(e.target.value)} inputMode="decimal"
              className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900" />
            {!usesDevWallets && (
              <span className="mt-1 block text-[11px] text-gray-500 light:text-slate-500">
                Lockable up to your total balance: the funding transaction combines multiple UTXOs as needed. Any amount is allowed with no maximum, on any tier including free. All building is free. Paid tiers add Explorer placement.
              </span>
            )}
        </label>
        {ABS_LOCK_KINDS.includes(kind) && (
          <label className="block">
            <span className="text-xs text-gray-300 light:text-slate-700">
              {kind === 'timelock' ? 'Lock for (DAA blocks from now)'
                : kind === 'timedecay' ? 'Lower quorum unlocks after (DAA blocks from now)'
                : 'Refund / claim timelock (DAA blocks from now)'}
              {tipDaa ? ` - at DAA ${tipDaa + Math.max(1, parseInt(lockBlocks || '100', 10))}` : ''}
            </span>
            <input value={lockBlocks} onChange={(e) => setLockBlocks(e.target.value)} inputMode="numeric"
              className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900" />
            <span className="mt-1 block text-[11px] text-gray-500 light:text-slate-500 leading-snug">
              Funds are frozen and cannot move until then. Kaspa runs about 10 blocks per second, so {Math.max(1, parseInt(lockBlocks || '0', 10) || 0)} blocks is roughly {Math.round((parseInt(lockBlocks || '0', 10) || 0) / 10)} seconds (a test value; use a larger number for a real lock).
            </span>
          </label>
        )}
        {kind === 'binary_oracle_select' && (
          <div className="space-y-3">
            <p className="text-[11px] text-gray-400 light:text-slate-600 leading-snug">
              Bind a named resolver by pasting the two hashes it publishes when the event opens. After the event it reveals exactly one secret. The coin stays in the script. Covex does not attest the outcome.
            </p>
            <label className="block">
              <span className="text-xs text-gray-300 light:text-slate-700">YES hash (resolver)</span>
              <input value={hashA} onChange={(e) => setHashA(e.target.value)} spellCheck={false} autoComplete="off"
                placeholder="64 hex characters"
                className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900" />
            </label>
            <label className="block">
              <span className="text-xs text-gray-300 light:text-slate-700">NO hash (resolver)</span>
              <input value={hashB} onChange={(e) => setHashB(e.target.value)} spellCheck={false} autoComplete="off"
                placeholder="64 hex characters"
                className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900" />
            </label>
            <label className="block">
              <span className="text-xs text-gray-300 light:text-slate-700">YES side key</span>
              <input value={winnerA} onChange={(e) => setWinnerA(e.target.value)} spellCheck={false} autoComplete="off"
                placeholder="32-byte x-only pubkey, 64 hex"
                className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900" />
            </label>
            <label className="block">
              <span className="text-xs text-gray-300 light:text-slate-700">NO side key</span>
              <input value={winnerB} onChange={(e) => setWinnerB(e.target.value)} spellCheck={false} autoComplete="off"
                placeholder="32-byte x-only pubkey, 64 hex"
                className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900" />
            </label>
            <label className="block">
              <span className="text-xs text-gray-300 light:text-slate-700">Silent-resolver refund (blocks)</span>
              <input value={relSeq} onChange={(e) => setRelSeq(e.target.value)} inputMode="numeric"
                className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900" />
              <span className="mt-1 block text-[11px] text-gray-500 light:text-slate-500 leading-snug">
                If the resolver never reveals, the refund key (your deployer key unless you set one below) can reclaim after this many blocks. About 10 blocks per second.
              </span>
            </label>
            <label className="block">
              <span className="text-xs text-gray-300 light:text-slate-700">Refund key (optional)</span>
              <input value={refundKey} onChange={(e) => setRefundKey(e.target.value)} spellCheck={false} autoComplete="off"
                placeholder="blank = your deployer key"
                className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900" />
            </label>
          </div>
        )}
        {kind === 'conditional_pool' && (
          <div className="space-y-3">
            <p className="text-[11px] text-gray-400 light:text-slate-600 leading-snug">
              Two-ticket pool. Deploy one ticket for YES and one for NO with the same hashes. They settle together: the winning owner receives both deposits minus a baked fee. The coin stays in the script. Covex does not attest the outcome.
            </p>
            <label className="block">
              <span className="text-xs text-gray-300 light:text-slate-700">YES hash (resolver)</span>
              <input value={hashA} onChange={(e) => setHashA(e.target.value)} spellCheck={false} autoComplete="off"
                placeholder="64 hex characters"
                className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900" />
            </label>
            <label className="block">
              <span className="text-xs text-gray-300 light:text-slate-700">NO hash (resolver)</span>
              <input value={hashB} onChange={(e) => setHashB(e.target.value)} spellCheck={false} autoComplete="off"
                placeholder="64 hex characters"
                className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900" />
            </label>
            <label className="block">
              <span className="text-xs text-gray-300 light:text-slate-700">This ticket (0 = YES, 1 = NO)</span>
              <input value={poolSide} onChange={(e) => setPoolSide(e.target.value)} inputMode="numeric"
                className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900" />
            </label>
            <label className="block">
              <span className="text-xs text-gray-300 light:text-slate-700">Silent-resolver refund (blocks)</span>
              <input value={relSeq} onChange={(e) => setRelSeq(e.target.value)} inputMode="numeric"
                className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900" />
            </label>
          </div>
        )}
        {kind === 'relative_timelock' && (
          <label className="block">
            <span className="text-xs text-gray-300 light:text-slate-700">Relative age before spend (blocks, BIP68 / OpCheckSequenceVerify)</span>
            <input value={relSeq} onChange={(e) => setRelSeq(e.target.value)} inputMode="numeric"
              className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900" />
            <span className="mt-1 block text-[11px] text-gray-500 light:text-slate-500 leading-snug">
              Counts from when the funds were received, not from now. The output must age this many blocks (about {Math.round((parseInt(relSeq || '0', 10) || 0) / 10)} seconds) before any spend is valid; the node rejects an earlier spend.
            </span>
          </label>
        )}
        {kind === 'timedecay' && (
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-xs text-gray-300 light:text-slate-700">Quorum now (of 2)</span>
              <input value={reqNow} onChange={(e) => setReqNow(e.target.value)} inputMode="numeric"
                className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900" />
            </label>
            <label className="block">
              <span className="text-xs text-gray-300 light:text-slate-700">Quorum after deadline (of 2)</span>
              <input value={reqAfter} onChange={(e) => setReqAfter(e.target.value)} inputMode="numeric"
                className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900" />
            </label>
            <p className="col-span-2 text-[11px] text-gray-500 light:text-slate-500 leading-snug">
              Before the deadline this many of 2 keys must sign; after it the lower quorum unlocks (a recovery path if a key is lost). Set 'after' below 'now' for the decay to mean anything.
            </p>
            {(parseInt(reqAfter || '0', 10) || 0) > (parseInt(reqNow || '0', 10) || 0) && (
              <p className="col-span-2 text-[11px] text-amber-300 light:text-amber-600 leading-snug">
                After-deadline quorum is higher than now, so the deadline makes the funds harder to spend, not easier. Set 'after' below 'now' for a recovery path.
              </p>
            )}
          </div>
        )}
        {kind === 'hashlock' && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2">
            <AlertTriangle size={14} className="text-amber-400 shrink-0 mt-0.5" />
            <p className="text-[11px] text-amber-200 light:text-amber-700 leading-snug">A random secret is generated at deploy. Save it: it is required to redeem and is never stored on the server. Lose it and you lose the funds.</p>
          </div>
        )}
        {kind === 'multisig' && (
          <div className="space-y-2.5">
            {/* Additive mode toggle (plan I1): the dev-wallet demo stays available and
                stays labeled a demo; "Real members" is the new non-custodial deploy.
                Same button pattern as the htlc/channel branch picker below. */}
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-gray-400 light:text-slate-600">
              <span>members:</span>
              {[['real', 'Real members (non-custodial)'], ['demo', 'Dev-wallet demo (2-of-2)']].map(([m, lbl]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMsMode(m)}
                  aria-pressed={msMode === m}
                  className={`px-2.5 py-1 rounded border transition-colors ${msMode === m ? 'border-kaspa-green/50 bg-kaspa-green/[0.08] text-kaspa-green' : 'border-white/10 text-gray-300 hover:border-white/25 light:border-slate-300 light:text-slate-700'}`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            {msMode === 'demo' ? (
              <p className="text-[11px] text-gray-400 light:text-slate-600">
                This demo locks to a 2-of-2 of the server-assisted dev wallets and redeems with both. Switch to
                Real members above to lock to your own member keys instead: a non-custodial deploy where the
                server never holds a spend branch.
              </p>
            ) : (
              <div className="space-y-2.5">
                <p className="text-[11px] text-gray-400 light:text-slate-600 leading-snug">
                  Lock to real member keys. Paste each member's Kaspa address (schnorr / PubKey version: the
                  address itself encodes the member's x-only public key and is decoded locally in this browser,
                  nothing is sent anywhere) or their 64-hex x-only public key directly. ECDSA-version and P2SH
                  addresses carry no usable schnorr key and are rejected with the reason.
                </p>
                {msMembers.map((mv, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Input
                      value={mv}
                      onChange={(e) => setMsMembers((arr) => arr.map((x, j) => (j === i ? e.target.value : x)))}
                      placeholder={`Member ${i + 1}: kaspa address or x-only pubkey (64 hex)`}
                      aria-label={`Member ${i + 1} address or x-only pubkey`}
                      className="h-9 rounded-xl font-mono text-xs bg-black/30 border-white/10 light:bg-white light:border-slate-200 light:text-slate-900"
                    />
                    {msMembers.length > MIN_MEMBERS && (
                      <button
                        type="button"
                        aria-label={`Remove member ${i + 1}`}
                        onClick={() => {
                          const next = msMembers.filter((_, j) => j !== i);
                          setMsMembers(next);
                          setMsRequired((r) => String(clampRequired(r, next.length)));
                        }}
                        className="shrink-0 grid place-items-center h-9 w-9 rounded-xl border border-white/10 text-gray-400 hover:text-red-400 hover:border-red-400/40 transition-colors light:border-slate-300 light:text-slate-500"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                ))}
                {msMembers.length < MAX_MEMBERS && (
                  <button
                    type="button"
                    onClick={() => setMsMembers((arr) => [...arr, ''])}
                    className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1.5 rounded border border-white/10 bg-white/[0.04] text-gray-300 hover:border-kaspa-green/40 hover:text-kaspa-green transition-colors light:border-slate-300 light:bg-slate-100 light:text-slate-700"
                  >
                    <Plus size={12} /> Add member
                  </button>
                )}
                <label className="block">
                  <span className="text-xs text-gray-300 light:text-slate-700">Required signatures (m of n)</span>
                  <select
                    value={msRequired}
                    onChange={(e) => setMsRequired(e.target.value)}
                    className="mt-1 w-full bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-sm text-white font-mono light:bg-white light:border-slate-200 light:text-slate-900"
                  >
                    {msMembers.map((_, i) => (
                      <option key={i + 1} value={String(i + 1)}>{i + 1} of {msMembers.length}</option>
                    ))}
                  </select>
                  <span className="mt-1 block text-[11px] text-gray-500 light:text-slate-500 leading-snug">
                    Any {msRequired} of the {msMembers.length} member keys can spend: true m-of-n, enforced by the
                    on-chain script (OpCheckMultiSig), not by Covex.
                  </span>
                </label>
                <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2">
                  <AlertTriangle size={14} className="text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="text-[11px] text-amber-200 light:text-amber-700 leading-snug">
                      Deploy is non-custodial: your connected wallet signs the funding transaction locally
                      and the member keys above are embedded in the on-chain redeem script. The server never holds
                      a key or a spend branch.
                    </p>
                    <p className="text-[11px] text-amber-200 light:text-amber-700 leading-snug">
                      Spending no longer needs every member: any {msRequired} of the {msMembers.length} member keys
                      satisfy the on-chain quorum, and each pasted co-signature is verified in this browser against
                      the exact spend parameters (sighash, locktime, sequence) before anything is submitted - a bad
                      signature is caught locally, never by a node rejection. Members sign in the cold-recovery
                      tool: no browser wallet extension can sign a covenant spend yet, and this page does not
                      take a private key. Co-signatures travel by hand-paste for now;
                      the next iteration of this flow ships a portable signing-request container so co-signers verify
                      the full transaction, not a bare digest. The DAG enforces {msRequired}-of-{msMembers.length} from
                      day one, so any {msRequired} members can always recover the funds without Covex using the
                      recovery bundle + tools/recover-covenant.mjs.
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
        {kind === 'htlc' && (
          <p className="text-[11px] text-gray-400 light:text-slate-600">Demo HTLC: the dev-wallet receiver claims by revealing a secret generated at deploy; the dev-wallet sender refunds after the timelock above. The cross-chain atomic-swap building block.</p>
        )}
        {kind === 'channel' && (
          <p className="text-[11px] text-gray-400 light:text-slate-600">Demo 2-of-2 state-channel pool of the dev wallets: cooperative close pays the agreed winner, or the funder reclaims after the timelock above. No resolver, Covex is never in the payout path.</p>
        )}
        {kind === 'deadman' && (
          <div className="space-y-2.5">
            {/* Additive mode toggle (plan I6, same pattern as multisig I1): the
                dev-wallet demo stays available and stays labeled a demo; "Real heir"
                is the new non-custodial deploy where the OWNER is the connected key. */}
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-gray-400 light:text-slate-600">
              <span>keys:</span>
              {[['real', 'Real heir (non-custodial)'], ['demo', 'Dev-wallet demo']].map(([m, lbl]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setDmMode(m)}
                  aria-pressed={dmMode === m}
                  className={`px-2.5 py-1 rounded border transition-colors ${dmMode === m ? 'border-kaspa-green/50 bg-kaspa-green/[0.08] text-kaspa-green' : 'border-white/10 text-gray-300 hover:border-white/25 light:border-slate-300 light:text-slate-700'}`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            {dmMode === 'demo' ? (
              <p className="text-[11px] text-gray-400 light:text-slate-600">
                Demo dead-man's switch: the owner (dev wallet 1) can spend any time; the heir (dev wallet 2)
                can claim only after the timelock above, so funds pass on if the owner goes silent. Switch to
                Real heir above to make YOUR key the owner and a key you choose the heir: a non-custodial
                deploy where the server never holds a spend branch.
              </p>
            ) : (
              <div className="space-y-2.5">
                <label className="block">
                  <span className="text-xs text-gray-300 light:text-slate-700">Heir address (schnorr / PubKey version) or 64-hex x-only public key</span>
                  <Input
                    value={dmHeir}
                    onChange={(e) => setDmHeir(e.target.value)}
                    placeholder="kaspa:... address or x-only pubkey (64 hex)"
                    aria-label="Heir address or x-only pubkey"
                    className="mt-1 h-9 rounded-xl font-mono text-xs bg-black/30 border-white/10 light:bg-white light:border-slate-200 light:text-slate-900"
                  />
                  <span className="mt-1 block text-[11px] text-gray-500 light:text-slate-500 leading-snug">
                    The address is decoded locally in this browser (a schnorr PubKey-version address IS the
                    heir's x-only public key; nothing is sent anywhere). ECDSA-version and P2SH addresses
                    carry no usable schnorr key and are rejected with the reason. The heir must be a
                    different key than yours.
                  </span>
                </label>
                <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2">
                  <AlertTriangle size={14} className="text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="text-[11px] text-amber-200 light:text-amber-700 leading-snug">
                      Non-custodial: the owner is your connected key. It signs the funding transaction locally
                      in this browser, and the backend binds the on-chain owner branch to your address - never
                      to a dev wallet. The heir key above is embedded in the redeem script. The server never
                      holds a key or a spend branch.
                    </p>
                    <p className="text-[11px] text-amber-200 light:text-amber-700 leading-snug">
                      Who can do what, when: you (the owner) can spend or re-lock at any time, before or after
                      the deadline. The heir can claim only after the DAA score reaches the deadline
                      committed at deploy (the timelock above) - enforced by OpCheckLockTimeVerify on the heir
                      branch, not by Covex. The deadline is a chain clock (~10 blocks/sec), not a calendar
                      date, and it is fixed at deploy: to push it out, redeem the funds and redeploy a fresh
                      switch before it passes.
                    </p>
                    <p className="text-[11px] text-amber-200 light:text-amber-700 leading-snug">
                      Give the heir the recovery bundle after deploying (Download it from the covenant row):
                      claiming requires the redeem script, and without it the heir cannot spend even after the
                      deadline. The heir claims from their own browser - the covenant panel at the bottom of
                      this page (kind deadman:&lt;deadline DAA&gt;, branch heir), the Recover page, or
                      tools/recover-covenant.mjs, all without Covex. No browser wallet extension can sign a
                      covenant spend yet, and this page does not take a private key. Owner and heir sign
                      in the cold-recovery tool.
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
        {kind === 'oracle_enforced' && (
          <p className="text-[11px] text-gray-400 light:text-slate-600">A 2-of-2 of the configured outcome key and winner. You must supply the public key below; the server has no default private key. This kind has NO refund branch, so if that key holder does not co-sign, the funds stay locked. Confirm who controls the key and their relationship, and prefer the refundable variant.</p>
        )}
        {kind === 'oracle_escrow' && (
          <p className="text-[11px] text-gray-400 light:text-slate-600">A 2-player deposit released only on the branch signed by both the configured outcome key and the winning player. You must supply the public key below; the server has no default private key. This kind has NO refund branch, so if that key holder does not co-sign, the pool stays locked. Confirm the key controller and relationship, and prefer the refundable variant.</p>
        )}
        {/* Refundable oracle kinds: the SAFER form. The CSV refund branch lets the funder reclaim
            if the resolver goes silent, which matters because the external resolver named below is
            now MANDATORY on every oracle kind (Covex holds no oracle key). Surfaces the refund
            delay + an optional refund key on top of the external-resolver field below. */}
        {(kind === 'oracle_enforced_refundable' || kind === 'oracle_escrow_refundable') && (
          <div className="space-y-3">
            <p className="text-[11px] text-gray-400 light:text-slate-600 leading-snug">
              {kind === 'oracle_enforced_refundable'
                ? 'A 2-of-2 of the configured outcome key and winner, with a relative-timelock refund branch. If the key holder does not act, the funder can reclaim after the delay below. The server has no default private key; confirm the provider identity and relationship for the key you supply.'
                : 'A 2-player deposit released on the branch signed by the configured outcome key and winning player, with a relative-timelock refund branch. If the key holder does not act, the funder can reclaim after the delay below. Confirm the provider identity and relationship for the key you supply.'}
            </p>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-gray-300 light:text-slate-700">Refund age (relative blocks)</label>
              <input
                type="number"
                min={1}
                max={65535}
                value={relSeq}
                onChange={(e) => setRelSeq(e.target.value)}
                className="w-full rounded-xl bg-black/30 light:bg-white border border-white/10 light:border-slate-300 px-3 py-2 text-xs font-mono text-gray-200 light:text-slate-800 focus:outline-none focus:border-kaspa-green/50"
              />
              <p className="text-[10px] text-gray-500 light:text-slate-500 leading-snug">The locked amount must age this many blocks (about {Math.round((parseInt(relSeq || '0', 10) || 0) / 10)} seconds) after being received before the refund branch is spendable; until then only the resolver-co-signed payout can release it.</p>
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-gray-300 light:text-slate-700">Refund key (optional, x-only hex)</label>
              <input
                type="text"
                value={refundKey}
                onChange={(e) => setRefundKey(e.target.value)}
                placeholder="blank = refund to your deployer key. Paste a 64-hex x-only key to send the refund elsewhere."
                className="w-full rounded-xl bg-black/30 light:bg-white border border-white/10 light:border-slate-300 px-3 py-2 text-xs font-mono text-gray-200 light:text-slate-800 placeholder:text-gray-600 light:placeholder:text-slate-500 focus:outline-none focus:border-kaspa-green/50"
              />
              <p className="text-[10px] text-gray-500 light:text-slate-500">Who can reclaim via the CSV refund branch if the resolver goes silent. Blank defaults to the deployer key.</p>
            </div>
          </div>
        )}
        {kindNeedsExternalResolver && (
          <div className="space-y-1.5">
            <label className="text-[11px] font-medium text-gray-300 light:text-slate-700">
              Outcome key (x-only hex) <span className="text-amber-300 light:text-amber-700">- required</span>
            </label>
            <input
              type="text"
              value={resolverKey}
              onChange={(e) => setResolverKey(e.target.value)}
              aria-required="true"
              aria-invalid={resolverKey.trim() === '' ? 'true' : 'false'}
              placeholder="64-hex x-only public key of the resolver you choose"
              className={`w-full rounded-xl bg-black/30 light:bg-white border px-3 py-2 text-xs font-mono text-gray-200 light:text-slate-800 placeholder:text-gray-600 light:placeholder:text-slate-500 focus:outline-none focus:border-kaspa-green/50 ${
                resolverKey.trim() === '' ? 'border-amber-500/50 light:border-amber-400' : 'border-white/10 light:border-slate-300'
              }`}
            />
            {resolverKey.trim() === '' && (
              <p className="text-[11px] text-amber-300 light:text-amber-700 leading-snug">
                Required. The server has no default private key and cannot infer the provider. Paste the
                configured provider&apos;s 64-hex public key; the deployed covenant embeds it and requires its
                co-signature to release. Confirm the provider identity and operator relationship first.
              </p>
            )}
            <p className="text-[10px] text-gray-500 light:text-slate-500 leading-snug">
              The deployed covenant embeds THIS key and requires its co-signature to release. The key
              does not prove who controls it or their relationship to the operator. Verify both through
              an independent channel before locking funds; a wrong key can make the payout branch unusable.
            </p>
            {!kindHasRefundBranch && (
              <p className="text-[11px] text-amber-300 light:text-amber-700 leading-snug">
                This kind has NO refund branch: if the named resolver never co-signs, the funds stay
                locked. Choose a refundable kind if you want the funder to be able to reclaim after a
                timeout.
              </p>
            )}
          </div>
        )}

        <DeployDisclosure reality={isHybridKind ? 'hybrid' : 'on-chain'} />

        {!usesDevWallets && !canSign ? (
          <div className="rounded-xl border border-white/10 bg-black/20 p-4 light:border-slate-200 light:bg-slate-50/60 space-y-3">
            <p className="text-sm text-gray-300 light:text-slate-700">
              Connect Covex Wallet to sign the deploy. The funding transaction is signed in the Covex Wallet window, and your key never leaves it. New here? Creating one takes about a minute.
            </p>
            {covenantSignReason && activeWalletId && activeWalletId !== '__dev_mode__' && (
              <p className="text-[11px] text-amber-300 light:text-amber-700 leading-snug border border-amber-500/30 bg-amber-500/[0.06] rounded-xl px-3 py-2">
                {walletMeta?.name || 'This wallet'} is connected but cannot sign this covenant here: {covenantSignReason}
              </p>
            )}
            <p className="text-[11px] text-gray-500 light:text-slate-500 leading-snug">
              This page does not take a private key. Connect the hosted wallet to sign. If Covex is down, the cold-recovery tool signs from the recovery kit.
            </p>
          </div>
        ) : (
          <Button onClick={deploy} disabled={busy}>
            {busy ? <Loader2 size={16} className="animate-spin" /> : <Lock size={16} />} Send {stake} KAS into a {msReal ? `${msRequired}-of-${msMembers.length} multisig` : kindLabel} covenant{!usesDevWallets ? ' (non-custodial)' : ''}
          </Button>
        )}
      </div>

      )}

      {/* Claim fields sit here, after the deploy gates render nothing, so the form is
          the first block under the title. The notice stays the single error site. */}
      {claimOnly && (
        <div className="relative z-10 space-y-4 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-5 sm:p-6" data-claim-form="1" data-claim-kind={ext.kind} data-claim-branch={ext.branch}>
          <label className="block">
            <span className="text-xs text-[#f7f8fa]">Redeem script hex</span>
            <textarea
              value={ext.redeem_script_hex}
              onChange={(e) => setExt((x) => ({ ...x, redeem_script_hex: e.target.value }))}
              spellCheck={false}
              autoComplete="off"
              aria-label="Redeem script hex"
              placeholder="redeem script hex"
              className="mt-1 w-full h-16 font-mono text-[13px] bg-[#10131a] border border-white/15 rounded-xl px-3 py-2 text-[#f7f8fa] resize-y"
            />
          </label>
          <label className="block">
            <span className="text-xs text-[#f7f8fa]">Funding tx id</span>
            <Input
              value={ext.tx}
              onChange={(e) => setExt((x) => ({ ...x, tx: e.target.value }))}
              onBlur={() => setTxTouched(true)}
              spellCheck={false}
              autoComplete="off"
              aria-label="Funding tx id"
              aria-invalid={txIdError ? 'true' : undefined}
              aria-describedby={txIdError ? 'funding-tx-error' : undefined}
              placeholder="funding tx id"
              className="mt-1 bg-[#10131a] font-mono text-[13px]"
            />
            {txIdError ? (
              <p id="funding-tx-error" role="alert" className="mt-1 text-[12px] text-amber-200 light:text-amber-800">
                {txIdError}
              </p>
            ) : null}
          </label>
          <label className="block">
            <span className="text-xs text-[#f7f8fa]">Output index</span>
            <Input
              value={ext.outpoint}
              onChange={(e) => setExt((x) => ({ ...x, outpoint: e.target.value }))}
              inputMode="numeric"
              aria-label="Output index"
              placeholder="0"
              className="mt-1 bg-[#10131a] font-mono text-[13px]"
            />
          </label>
          <label className="block">
            <span className="text-xs text-[#f7f8fa]">Destination address</span>
            <Input
              value={ext.dest}
              onChange={(e) => setExt((x) => ({ ...x, dest: e.target.value }))}
              spellCheck={false}
              autoComplete="off"
              aria-label="Destination address"
              placeholder="default: this wallet"
              className="mt-1 bg-[#10131a] font-mono text-[13px]"
            />
          </label>
          <div className="min-w-0">
            <span className="text-xs text-[#f7f8fa]" data-claim-selected={CLAIM_TYPE_CHOICES.find((row) => claimTypeSelected(ext.kind, row.id))?.label || 'Named lock'}>
              {CLAIM_TYPE_CHOICES.find((row) => claimTypeSelected(ext.kind, row.id))?.label || 'Named lock'}
            </span>
            {effectiveEmbedded ? null : (() => {
              const openChoices = CLAIM_TYPE_CHOICES.filter((row) => !row.closed);
              const selectedOpen = openChoices.find((row) => claimTypeSelected(ext.kind, row.id));
              const shownOpen = selectedOpen ? [selectedOpen] : openChoices;
              const hiddenOpen = selectedOpen ? openChoices.filter((row) => row !== selectedOpen) : [];
              const pick = (row) => {
                setExt((x) => (
                  claimTypeSelected(x.kind, row.id) ? x : { ...x, kind: row.id, branch: '' }
                ));
              };
              const chip = (row, pressed) => (
                <button
                  key={row.id}
                  type="button"
                  data-claim-type={row.id}
                  aria-pressed={pressed}
                  onClick={() => pick(row)}
                  className={`min-h-11 rounded-full px-3 text-[13px] font-semibold ${pressed ? 'bg-[#49eacb] font-bold text-black' : 'border border-white/10 bg-black/30 text-[#f7f8fa]'}`}
                >{row.label}</button>
              );
              return (
                <>
            <div className="mt-1 flex min-w-0 flex-wrap gap-1.5" role="group" aria-label="Choose a lock">
              {shownOpen.map((row) => chip(row, claimTypeSelected(ext.kind, row.id)))}
            </div>
            {hiddenOpen.length ? (
              <details className="mt-2 rounded-2xl border border-white/10 bg-transparent">
                <summary className="flex min-h-11 cursor-pointer list-none items-center px-3 text-[13px] font-semibold text-[#f7f8fa] outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50 [&::-webkit-details-marker]:hidden">
                  Choose a different lock
                </summary>
                <div className="flex min-w-0 flex-wrap gap-1.5 px-3 pb-3">
                  {hiddenOpen.map((row) => chip(row, false))}
                </div>
              </details>
            ) : null}
            <p className="mt-2 text-[12px] leading-snug text-[#f7f8fa]" data-claim-types="open">
              Kaspa accepts a redeem script, not a fixed menu. The box under the chips is the chain id, such as singlesig or rcsv:30.
            </p>
            <label className="block">
              <span className="sr-only">Chain id</span>
              <Input
                value={ext.kind}
                onChange={(e) => setExt((x) => ({ ...x, kind: e.target.value }))}
                spellCheck={false}
                autoComplete="off"
                aria-label="Chain id"
                placeholder="singlesig, rcsv:30, binary_oracle_select:120, or parimutuel_bid:40"
                className="mt-2 bg-[#10131a] font-mono text-[13px]"
              />
            </label>
                </>
              );
            })()}
          </div>
          {(() => {
            const base = ext.kind.trim().split(':')[0];
            const branch = ext.branch || (EXTERNAL_BRANCH_OPTIONS[base] || [])[0] || '';
            return base === 'hashlock'
              || (base === 'htlc' && branch !== 'refund')
              || (base === 'binary_oracle_select' && branch !== 'refund');
          })() && (
            <label className="block text-[11px] text-[#f7f8fa]">
              Preimage
              <Input
                value={ext.preimage}
                onChange={(e) => setExt((x) => ({ ...x, preimage: e.target.value }))}
                aria-label="Preimage"
                placeholder="The secret whose hash the script commits to"
                className="mt-1 bg-[#10131a] font-mono text-[13px]"
              />
            </label>
          )}
          {(() => {
            const opts = EXTERNAL_BRANCH_OPTIONS[ext.kind.trim().split(':')[0]];
            if (!opts) return null;
            return (
              <div className="flex min-w-0 flex-wrap gap-1.5" role="group" aria-label="Spend path">
                {opts.map((b) => {
                  const pressed = ext.branch === b || (!ext.branch && b === opts[0]);
                  return (
                    <button
                      key={b}
                      type="button"
                      data-branch={b}
                      aria-pressed={pressed}
                      onClick={() => setExt((x) => ({ ...x, branch: b }))}
                      className={`min-h-11 rounded-full px-3 text-[13px] font-semibold ${pressed ? 'bg-[#49eacb] font-bold text-black' : 'border border-white/10 bg-black/30 text-[#f7f8fa]'}`}
                    >{CLAIM_BRANCH_FACE[b] || b}</button>
                  );
                })}
              </div>
            );
          })()}
          {(ext.kind.trim().startsWith('multisig') || (ext.kind.trim().startsWith('channel') && ext.branch !== 'refund')) && (
            <textarea
              value={ext.cosigs}
              onChange={(e) => setExt((x) => ({ ...x, cosigs: e.target.value }))}
              aria-label="Co-signer signatures"
              placeholder="co-signer signatures, one per line"
              className="w-full h-16 font-mono text-[13px] bg-black/40 border border-white/15 rounded-xl px-3 py-2 text-[#f7f8fa] resize-y"
            />
          )}
        </div>
      )}

      {/* Rendered here, at the top level, and nowhere else: inside the panel above it
          was invisible on /claim, which is the only route that mounts this page. */}
      <DeployFailureNotice error={error} recoverTx={recoverTx} />

      {claimOnly && (
        <div className="relative z-10">
          <p className="mb-3 text-sm leading-relaxed text-[#f7f8fa]" data-claim-step="detail" data-claim-wallet={claimWallet}>
            {spendStep({ kind: ext.kind, lock_daa: ext.lock_daa, tip_daa: tipDaa, tx: ext.tx, branch: ext.branch, surface: 'claim', wallet: claimWallet, address }).detail}
          </p>
          {ext.redeem_script_hex.trim() && ext.tx.trim() ? (
            <p className="mb-3 text-sm leading-relaxed text-white light:text-slate-900" data-claim-step="ready">
              {spendStep({ kind: ext.kind, lock_daa: ext.lock_daa, tip_daa: tipDaa, tx: ext.tx, branch: ext.branch, surface: 'claim', wallet: claimWallet, address }).ready}
            </p>
          ) : null}
          <Button type="button" onClick={interactExternal} disabled={busy}>
            {busy ? 'Working...' : 'Review the spend in your wallet'}
          </Button>
          <p className="mt-3 text-sm text-[#f7f8fa]">
            Offline or air-gapped signing is on <Link to="/recover" className="text-[#49eacb] underline">Recover</Link>.
          </p>
        </div>
      )}

      {claimOnly && (
        <ClaimSite tx={ext.tx} redeemHex={ext.redeem_script_hex} />
      )}

      {/* This session's enforced covenants. Hidden in embedded mode: the host owns the
          post-deploy navigation (via onDeployed) and renders its own follow-up UI. */}
      {!effectiveEmbedded && mine.length > 0 && (
        <div className="relative z-10 glass-panel overflow-hidden">
          <div className="px-6 py-4 border-b border-white/5 light:border-slate-200">
            <div className="text-white light:text-slate-900 font-semibold">Your enforced covenants (this session)</div>
            <div className="text-xs text-gray-400 light:text-slate-600 mt-0.5">Deployed and live on-chain.</div>
          </div>
          <div className="divide-y divide-white/[0.04] light:divide-slate-200">
            {mine.map((c) => (
              <div
                key={c.tx}
                className={`px-6 py-4 space-y-2 transition-colors ${c.tx === justDeployedTx ? 'motion-safe:animate-[deploy-arrive_0.7s_cubic-bezier(0.16,1,0.3,1)] bg-kaspa-green/[0.06] ring-1 ring-inset ring-kaspa-green/30' : ''}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <Badge variant="on-chain" dot className="text-[10px] font-bold uppercase" aria-label="On-chain: trustless, script-enforced by Kaspa consensus">on-chain</Badge>
                    {c.nonCustodialDeploy && <span className="px-2 py-0.5 rounded border border-kaspa-green/30 bg-kaspa-green/10 text-kaspa-green light:text-[#0d9488] text-[10px] font-bold uppercase" title="Funded by a signature made in your browser; the key never reached the server">non-custodial</span>}
                    <span className="text-sm font-semibold text-white light:text-slate-900">{c.kind}</span>
                    <span className="text-xs text-gray-400 light:text-slate-600">{c.kas} KAS locked</span>
                  </div>
                  {c.spent
                    ? <span className="text-xs text-emerald-400 font-mono break-words">redeemed {String(c.spent).slice(0, 12)}...{c.nonCustodial ? ' (non-custodial: signed in your browser, key never sent)' : ''}</span>
                    : <button onClick={() => redeem(c)} disabled={busy}
                        className="shrink-0 text-xs px-3 py-1.5 rounded-xl bg-white/[0.06] border border-white/10 text-white hover:bg-white/[0.1] disabled:opacity-60 light:bg-slate-100 light:border-slate-300 light:text-slate-800 light:hover:bg-slate-200">Redeem</button>}
                </div>
                <div className="text-[11px] text-gray-400 light:text-slate-600 min-w-0">
                  P2SH: <ChainId value={c.p2sh} kind="address" />
                </div>
                <div className="text-[11px] text-gray-500 light:text-slate-500 min-w-0">
                  deploy tx: <ChainId value={c.tx} kind="txid" />
                </div>
                {/* Real-member multisig: honest spend boundary (plan I2: true m-of-n live).
                    Redeem opens the co-signature panel when more member signatures are
                    needed; every pasted signature is validated locally before submit. */}
                {c.msReal && !c.spent && (
                  <div className="text-[11px] text-amber-300/90 light:text-amber-700 leading-snug">
                    {c.msRequired}-of-{c.msMembers} members, enforced on-chain. Redeem collects any {c.msRequired} member
                    signatures: the cold-recovery tool signs your seat, and the other members' signatures are pasted into
                    the co-signature panel and verified locally (against the exact sighash and parameters) before
                    submit. Members sign in the cold-recovery tool. Browser extensions cannot
                    sign covenant spends yet.
                  </div>
                )}
                {/* Real-owner deadman (plan I6): the honest who-can-do-what-when for THIS
                    covenant (exact DAA deadline), plus the heir hand-off that makes the
                    inheritance branch real: the bundle IS the heir's claim path. */}
                {c.dmReal && !c.spent && Number.isSafeInteger(c.lock_daa) && c.lock_daa > 0 && (
                  <div className="text-[11px] text-amber-300/90 light:text-amber-700 leading-snug">
                    {deadmanScheduleSummary({ lockDaa: c.lock_daa, tipDaa: tipDaa || null })} Redeem here spends
                    the owner branch with your connected key, any time. The heir claims from their own browser:
                    give them the recovery bundle now - it carries the redeem script their claim requires - and
                    they spend via the covenant panel below (kind deadman:{c.lock_daa}, branch heir), the Recover
                    page, or the offline tool. Browser extensions cannot sign covenant spends yet.
                  </div>
                )}
                {/* Build -> design -> publish handoff: a 3-button rail led by the Studio
                    (the next step), with share and the live public page right beside it.
                    Above the rail, the enforcement summary tells the truth about WHAT the
                    chain actually does with this covenant (consensus vs resolver co-sign). */}
                {(() => {
                  const sum = enforcementSummary(c.reality || 'on-chain');
                  const cid = `${c.tx}:0`;
                  return (
                    <div className="pt-2 space-y-2">
                      <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3 light:border-slate-200 light:bg-slate-50/60">
                        <div className="text-[12px] font-semibold text-white light:text-slate-900">{sum.headline}</div>
                        <div className="text-[11px] text-gray-400 light:text-slate-600 leading-snug mt-0.5">{sum.body}</div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button asChild shimmer size="sm" className="gap-1.5">
                          <a href={`/covenant/${encodeURIComponent(cid)}/studio`}><Palette size={12} /> Open in Studio</a>
                        </Button>
                        <button onClick={() => setShareForId(cid)} className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-xl bg-white/[0.06] border border-white/10 text-white hover:bg-white/[0.1] transition-colors light:bg-slate-100 light:border-slate-300 light:text-slate-800 light:hover:bg-slate-200"><Share2 size={12} /> Share link</button>
                        <a href={`/covenant/${encodeURIComponent(cid)}`} className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-xl bg-white/[0.06] border border-white/10 text-white hover:bg-white/[0.1] transition-colors light:bg-slate-100 light:border-slate-300 light:text-slate-800 light:hover:bg-slate-200"><ExternalLink size={12} /> View public page</a>
                      </div>
                    </div>
                  );
                })()}
                {c.redeem_script_hex && !c.spent && (
                  <div className="text-[11px] text-amber-300 light:text-amber-800 font-mono break-all border border-amber-400/30 light:border-amber-500/40 bg-amber-400/[0.04] light:bg-amber-50 rounded-xl p-2 mt-1">
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span className="font-sans font-semibold not-italic">Save your redeem script</span>
                      <button onClick={() => downloadRecoveryBundle(c)} className="font-sans inline-flex items-center gap-1 text-[10px] px-2 py-1 rounded border border-amber-400/40 light:border-amber-300 bg-amber-400/10 light:bg-amber-100 text-amber-200 light:text-amber-800 hover:bg-amber-400/20 light:hover:bg-amber-200 shrink-0">
                        <Download size={11} /> recovery bundle
                      </button>
                    </div>
                    It is REQUIRED to spend this covenant and is what makes it recoverable without trusting Covex. The downloadable bundle has everything to spend through ANY Kaspa node (also re-servable from the covenant page):
                    <div className="mt-1">{c.redeem_script_hex} <CopyBtn text={c.redeem_script_hex} /></div>
                  </div>
                )}
                {c.preimage && !c.spent && (
                  <div className="text-[11px] text-amber-300 light:text-amber-800 font-mono break-all">secret (save to redeem): {c.preimage} <CopyBtn text={c.preimage} /></div>
                )}
                {c.lock_daa && !c.spent && (
                  <div className="text-[11px] text-gray-400 light:text-slate-600">unlocks at DAA {c.lock_daa}{tipDaa ? (tipDaa >= c.lock_daa ? ' (elapsed - redeemable now)' : ` (~${c.lock_daa - tipDaa} blocks to go)`) : ''}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Multisig m-of-n signature collection (multi-party plan I2). Opens when a
          multisig redeem needs more member signatures: shows the EXACT parameters
          (sighash / lockTime / sequence / destination / fee) every co-signer must
          sign, validates each pasted signature locally as it is typed, and submits
          exactly m validated signatures. */}
      {!effectiveEmbedded && cosign && (
        <div className="relative z-10">
          <MultisigCosignPanel
            required={cosign.required}
            total={cosign.total}
            members={cosign.members}
            signedXonlys={(cosignLive && cosignLive.signedXonlys) || []}
            sighashHex={cosign.sighashHex}
            lockTime={cosign.lockTime}
            sequence={cosign.sequence}
            destination={cosign.destination}
            feeSompi={cosign.feeSompi}
            cosigText={cosignText}
            onCosigText={setCosignText}
            onSubmit={() => redeem({
              ...cosign.covenant,
              cosigs: normalizeCosigEntries(cosignText, {
                sighashHex: cosign.sighashHex,
                requestHash: cosign.requestHash || undefined,
              }),
            })}
            busy={busy}
            errors={(cosignLive && cosignLive.errors) || []}
            context="session"
            signingRequestJson={cosign.requestJson || null}
          />
        </div>
      )}

      {/* Honest catalog (deploy vocabulary; hidden in claim mode) */}
      {!effectiveEmbedded && !claimOnly && onchainEntries.length > 0 && (
        <div className="relative z-10 glass-panel p-6">
          <div className="text-white light:text-slate-900 font-semibold mb-3">What "on-chain enforced" means here</div>
          <p className="text-sm text-gray-300 light:text-slate-700 mb-4">
            Unlike resolver-attested or metadata covenants, these resolve purely by Kaspa script. The platform labels every
            covenant honestly - on-chain, resolver-attested, or metadata only - so trust is shown, never implied.
          </p>
          <div className="grid sm:grid-cols-2 gap-3">
            {onchainEntries.map((e) => (
              <div key={e.id} className="rounded-xl border border-white/10 bg-black/20 p-3 light:border-slate-200 light:bg-white">
                <div className="text-sm font-semibold text-white light:text-slate-900">{e.label}</div>
                <div className="text-[11px] text-gray-400 light:text-slate-600 mt-1">{e.summary}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Interact with ANY covenant, including ones not created on Covex. Intentionally
          subtle and at the bottom, but fully functional: any deterministic Kaspa P2SH
          covenant is spendable by its key-holder with only the redeem script.
          Hidden in embedded mode (and the redeem handoff forces standalone anyway).
          Claim mode renders the same fields above, so this copy stays off that route.
          opacity-70 is a dark-mode de-emphasis and stays one. In light mode it
          multiplied straight through the text: the two labels below measured
          3.50:1 and 3.12:1 on --lm-surface, the only hard AA failures on this page.
          light:opacity-100 keeps the section visually secondary through its muted
          ink alone, which is what carries the hierarchy on a light canvas anyway. */}
      {!effectiveEmbedded && !claimOnly && (
      <div className="relative z-10 glass-panel p-5 opacity-70 light:opacity-100 hover:opacity-100 transition-opacity">
        <button onClick={() => setExtOpen((o) => !o)} className="w-full flex items-center justify-between text-left">
          <span className="text-xs font-medium text-gray-400 light:text-slate-700">Interact with any covenant (including ones not created on Covex)</span>
          <span className="text-gray-500 light:text-slate-500 text-[11px]">{extOpen ? 'hide' : 'open'}</span>
        </button>
        {extOpen && (
          <div className="mt-4 space-y-2.5">
            <p className="text-[11px] text-gray-500 light:text-slate-600">
              This page does not take a private key. {spendStep({ kind: ext.kind, lock_daa: ext.lock_daa, tip_daa: tipDaa, tx: ext.tx, branch: ext.branch }).detail} If Covex is down, use the cold-recovery tool.
            </p>
            {ext.tx.trim() && (
              <p className="text-[12px] text-white light:text-slate-900">
                {spendStep({ kind: ext.kind, lock_daa: ext.lock_daa, tip_daa: tipDaa, tx: ext.tx, branch: ext.branch }).ready}
              </p>
            )}
            <textarea
              value={ext.redeem_script_hex}
              onChange={(e) => setExt((x) => ({ ...x, redeem_script_hex: e.target.value }))}
              placeholder="redeem script hex (the script that hashes to the on-chain P2SH)"
              className="w-full h-16 font-mono text-[11px] bg-black/40 border border-white/10 rounded-xl p-2 text-white resize-y light:bg-white light:border-slate-200 light:text-slate-900"
            />
            <div className="grid sm:grid-cols-2 gap-2">
              <input
                value={ext.tx}
                onChange={(e) => setExt((x) => ({ ...x, tx: e.target.value }))}
                onBlur={() => setTxTouched(true)}
                aria-label="Funding tx id"
                aria-invalid={txIdError ? 'true' : undefined}
                aria-describedby={txIdError ? 'funding-tx-error' : undefined}
                placeholder="funding tx id"
                className="font-mono text-[11px] bg-black/40 border border-white/10 rounded-xl p-2 text-white light:bg-white light:border-slate-200 light:text-slate-900"
              />
              <input value={ext.outpoint} onChange={(e) => setExt((x) => ({ ...x, outpoint: e.target.value }))} placeholder="outpoint index (0)" className="font-mono text-[11px] bg-black/40 border border-white/10 rounded-xl p-2 text-white light:bg-white light:border-slate-200 light:text-slate-900" />
              <input value={ext.kind} onChange={(e) => setExt((x) => ({ ...x, kind: e.target.value }))} placeholder="kind: singlesig | hashlock | timelock:DAA | multisig:N | htlc:DAA | channel:DAA | deadman:DAA" className="font-mono text-[11px] bg-black/40 border border-white/10 rounded-xl p-2 text-white light:bg-white light:border-slate-200 light:text-slate-900" />
              <input value={ext.dest} onChange={(e) => setExt((x) => ({ ...x, dest: e.target.value }))} placeholder="default: this wallet" className="font-mono text-[11px] bg-black/40 border border-white/10 rounded-xl p-2 text-white light:bg-white light:border-slate-200 light:text-slate-900" />
            </div>
            {(ext.kind.trim().startsWith('hashlock') || (ext.kind.trim().startsWith('htlc') && ext.branch !== 'refund')) && (
              <label className="block text-[11px] text-gray-400 light:text-slate-600">
                Preimage
                <input value={ext.preimage} onChange={(e) => setExt((x) => ({ ...x, preimage: e.target.value }))} aria-label="Preimage" placeholder="The secret whose hash the script commits to" className="mt-1 w-full font-mono text-[11px] bg-black/40 border border-white/10 rounded-xl p-2 text-white light:bg-white light:border-slate-200 light:text-slate-900" />
              </label>
            )}
            {/* Branch picker for the multi-branch kinds. The options live in
                lib/multiparty/noncustodialSpend.js (EXTERNAL_BRANCH_OPTIONS, default
                first) so the honest labels - incl. deadman's owner/heir (plan I6),
                which the backend accepts verbatim - are pinned by a unit test. */}
            {(() => {
              const opts = EXTERNAL_BRANCH_OPTIONS[ext.kind.trim().split(':')[0]];
              if (!opts) return null;
              return (
                <div className="flex items-center gap-2 text-[11px] text-gray-400 light:text-slate-600">
                  <span>branch:</span>
                  {opts.map((b) => (
                    <button key={b} onClick={() => setExt((x) => ({ ...x, branch: b }))} className={`px-2.5 py-1 rounded border ${ext.branch === b || (!ext.branch && b === opts[0]) ? 'border-kaspa-green/50 bg-kaspa-green/[0.08] text-kaspa-green' : 'border-white/10 text-gray-300 light:border-slate-300 light:text-slate-700'}`}>{b}</button>
                  ))}
                </div>
              );
            })()}
            {(ext.kind.trim().startsWith('multisig') || (ext.kind.trim().startsWith('channel') && ext.branch !== 'refund')) && (
              <textarea
                value={ext.cosigs}
                onChange={(e) => setExt((x) => ({ ...x, cosigs: e.target.value }))}
                placeholder={'co-signer signatures (one per line: <signer_xonly>:<signature_hex>, or a signed-response JSON line from the co-sign tool). The connected wallet signs its own seat; paste the OTHER members\' signatures here. Each line is verified in this browser before anything is submitted.'}
                className="w-full h-16 font-mono text-[11px] bg-black/40 border border-white/10 rounded-xl p-2 text-white resize-y light:bg-white light:border-slate-200 light:text-slate-900"
              />
            )}
            <button onClick={interactExternal} disabled={busy} className="text-xs px-4 py-2 rounded-xl bg-white/[0.06] border border-white/10 text-white hover:bg-white/[0.1] disabled:opacity-60 light:bg-slate-100 light:border-slate-300 light:text-slate-800 light:hover:bg-slate-200">
              {busy ? 'Working...' : 'Review the spend in your wallet'}
            </button>
          </div>
        )}
      </div>
      )}

      {/* Share + embed modal for any deployed covenant in this session. Opens when the
          per-row "Share link" button sets shareForId; reality is preselected from the
          covenant entry so the OG preview never overclaims. */}
      {shareForId && (() => {
        const c = mine.find((x) => `${x.tx}:0` === shareForId);
        return (
          <ShareEmbedModal
            open={!!shareForId}
            onClose={() => setShareForId(null)}
            id={shareForId}
            network={net}
            name={c ? `${c.kind} covenant` : 'Covenant'}
            reality={(c && c.reality) || 'on-chain'}
          />
        );
      })()}
    </div>
  );
}
