import useNowDaa from '../components/composer/useNowDaa.js';
import PageLockUpdate from '../components/PageLockUpdate.jsx';
import { useObservedRead } from '../components/useObservedRead.js';
import { useOutpointDaa } from '../components/useLockObservation.js';
import { observedBalance } from '../lib/lockObservation.js';
import { safeUint, uint64 } from '../lib/exactUint.js';
import { usePageCoinReview } from '../components/usePageCoinReview.js';
import PageCoinReview from '../components/PageCoinReview.jsx';
import { boundedPageRead, pagePoint, samePoint, verifiedPageCoins } from '../lib/pageOutpoint.js';
import { confirmedFollow, pageSourceFor, pointOfLock, recheckPageCoin, reviewRenewal } from '../lib/pageOutpointReview.js';
import { pageLockChange } from '../lib/covenantReuse.js';
import { daaReached } from '../lib/composer/nowDaa.js';
import { getCurrentNetwork } from '../components/WalletContext';
import { prepareFunding, requestDeploySignature, submitPreparedDeploy } from '../lib/deploySubmission.js';
import { localRecordUnsaved, unsavedRecordMessage } from '../lib/ledger/broadcastRecord.js';
import { fundingAmount } from '../lib/deployQuote.js';
import CoinNote from '../components/CoinNote.jsx';
/* eslint-disable react-refresh/only-export-components -- this module co-exports its page component with the related redeem-routing constants/helpers (NONCUSTODIAL_REDEEM_KINDS / isLocallySignableRedeem) that tests pin. That only affects dev Fast Refresh granularity, never the production build or tests; the helpers are tiny and live next to the routing they drive. */
import { readFrameCall, readFrameCoin, runFrameCall } from '../lib/claim/frameCall.js'; // covexstudio
import { compileSource as compileFrameSource } from '../lib/claim/claimApi.js';
import { xonlyOfAddress as frameXonlyOf } from '../lib/claim/claimModel.js';
import { useState, useEffect, useMemo, useCallback, useRef, lazy, Suspense } from 'react';
import { useParams, Link, useSearchParams, useNavigate } from 'react-router-dom';
import GreenWord from '../components/GreenWord.jsx';
import { isRecoveryAction, recoveryIntentUrl, recoveryKind } from '../lib/recoveryIntent.js';
import {
  ATH_NO_TX,
  ATH_YES_TX,
  CHESS_EVENT_TX,
  closedChessWebsiteHtml,
  closedMakerSnapshot,
  closedTicketSnapshot,
  FOMC_NO_TX,
  FOMC_YES_TX,
  iframeDeployPaused,
  iframeSpendRecoveryUrl,
  depositClosedNote,
  ticketDepositClosed,
  ZK_DEPOSIT_CLOSED_NOTE,
  websiteActionNotice,
  WEBSITE_LOCK_PAUSE,
  WEBSITE_SPEND_NOTE,
} from '../lib/eventWebsite.js';
import { COVENANT_ACTION_EVENT } from '../lib/studioAction.js';
import { resolveTokens } from '../lib/puckShared.jsx';
import { getPresets, MOODS, presetBackdrop } from '../lib/designPresets.js';
import { trustedCreatorMessage } from '../lib/creatorMessageSource.js';
import { CREATOR_FRAME_SRC, sendCreatorDocument } from '../lib/creatorFrame.js';
import TrustBadge from '../components/TrustBadge';

import CovenantDetailSkeleton from '../components/ui/CovenantDetailSkeleton';
import { motion, useReducedMotion } from 'framer-motion';
import { toast } from '../components/ToastContext';
import { useWallet } from '../components/WalletContext';
import { explorerTxUrl } from '../lib/explorer';
import { fetchAddressBalanceSompi, fetchAddressTransactions, fetchAddressUtxos, fetchTransaction, hasPublicApi } from '../lib/kaspaPublicApi';
import { followLiveP2sh } from '../lib/liveP2shFollow.js';
import { fetchNowDaa } from '../lib/composer/nowDaa.js';
import {
  absoluteProgress,
  csvBlocksFromCovenant,
  csvProgress,
  lockDaaFromCovenant,
  refundAgeBlocks,
} from '../lib/liveTrackers.js';
import LiveTrackersBar from '../components/LiveTrackersBar.jsx';
// CovexTerminal is the 445kB creator-only deploy panel. It only mounts inside the
// activeTab === 'terminal' branch below (gated by isCreator), so we lazy-load its chunk
// to keep the initial covenant page load lean for regular viewers.
const CovexTerminal = lazy(() => import('../components/CovexTerminal'));
import { apiUrl } from '../lib/apiBase';
import { pacedFetch } from '../lib/edgeReadPace.js';
import { spendStep } from '../lib/spendStep.js';
import { fetchChessTable, postChessTable } from '../lib/chessEvent/tableSync';
import { fetchStudioMarketQuote, resolveMarketSymbol } from '../lib/studioMarketFeed.js';
import { isUploadedImg } from '../lib/uploadedImage.js';
import { liveLockFromConfig, liveLockId, liveLockRecord, lockIsEmpty, pageLockAddress, publishLiveLock, reuseFamily } from '../lib/covenantReuse.js';
import { useRaffleObservation } from '../components/useRaffleObservation.js';
import { buyPublishedRaffleTicket, publishedRaffleKit } from '../lib/rafflePageBuy.js';
import { payerFromClick } from '../lib/walletClick.js';
import { readStudioDirectory, readStudioNameSafe, studioPriceTable } from '../lib/studioNames.js';
import { broadcastTransaction } from '../wallet/core/broadcast.js';
import {
  armSwitchFromBoard,
  markSwitchAct,
  readSwitchBoard,
  renewSwitchFromBoard,
  spendSwitchFromBoard,
  xonlyToAddress,
} from '../lib/switchPage.js';

// The @measured/puck runtime + puckConfig (~115KB gz) only render for covenants that published
// creator puck_data (creatorSurface === 'puck'). Lazy-load that chunk so the vast majority of
// covenant views (games, plain metadata, legacy iframe pages) never download it.
const PuckSurface = lazy(() => import('../lib/PuckSurface'));
const ChessHallProvider = lazy(() => import('../components/ChessHall.jsx').then((mod) => ({ default: mod.ChessHallProvider })));
const TttHallProvider = lazy(() => import('../components/TicTacToeHall.jsx').then((mod) => ({ default: mod.TttHallProvider })));

function PuckWithChess({ data, liveData, tableId }) {
  const types = Array.isArray(data?.content) ? data.content.map((block) => block?.type) : [];
  const chess = types.some((type) => ['ChessBoard', 'ChessLobby', 'ChessClaim'].includes(type));
  const grid = types.some((type) => ['TicTacToeBoard', 'TicTacToeLobby', 'TicTacToeClaim'].includes(type));
  const openHall = (data?.content || []).some((block) => block?.props?.openHall === 'yes');
  const surface = <PuckSurface data={data} liveData={liveData} />;
  if (!chess && !grid) return surface;
  let inner = surface;
  if (chess) inner = <ChessHallProvider tableId={openHall ? '' : (tableId || '')}>{inner}</ChessHallProvider>;
  if (grid) inner = <TttHallProvider tableId={tableId || ''}>{inner}</TttHallProvider>;
  return <Suspense fallback={<div className="min-h-[40vh]" aria-hidden="true" />}>{inner}</Suspense>;
}
const LockRoom = lazy(() => import('./LockRoom.jsx'));
const ReuseLock = lazy(() => import('../components/ReuseLock.jsx'));
const NamesBoard = lazy(() => import('../components/NamesBoard.jsx'));
import SiteSpendSheet from '../components/SiteSpendSheet.jsx';
import ScriptWitnessSheet from '../components/ScriptWitnessSheet.jsx';
import SiteTerminal from '../components/SiteTerminal.jsx';
import LinkedCovenants from '../components/LinkedCovenants.jsx';
import MassPlayBar from '../components/MassPlayBar.jsx';

// An imported row can have no recorded creator. Never infer the deployer from
// the covenant's own address; that would attribute a script lock to itself.
function recordedDeployerAddr(c) {
  const raw = (c && c.creator_addr || '').trim();
  const onMainnet = ((c && c.network) || '').startsWith('mainnet');
  if (!raw) return '';
  if (onMainnet && raw.startsWith('kaspatest:')) return '';
  return raw;
}

import { Layers, Terminal, TerminalSquare, Lock, ShieldCheck, ExternalLink, BadgeCheck, LayoutTemplate, Code2, Check, Share2, Clock, RefreshCw } from '../lib/routeIcons.js';
import { useHostedSiteChrome, covenantHasCustomSurface } from '../lib/hostedSiteChrome.js';
import ShareEmbedModal from '../components/ShareEmbedModal';
import { covenantDisplayName, creatorConfig } from '../lib/covenantName.js';
import { covenantProfile, releaseProfileForHolding } from '../lib/covenantProfile.js';
import { opcodeKit } from '../lib/studioOpcodeKit.js';
import { opcodeSpendClick, prepareSpendBranch, spendNeedsPreimage } from '../lib/opcodeSpend.js';
import { opcodeBoardItems } from '../lib/studioLogic.js';
import StudioLogicStage from '../components/StudioLogicStage.jsx';
import { describeMissingP2shUtxo, pageSpendClosedReason, pickSpendOutpoint } from '../lib/pageSpend.js';
import { resolvePageButton } from '../lib/siteButtonContract.js';
import { builtOnCovex, puckHasSpendControls } from '../lib/covenantOrigin.js';
import { auditCovenant, oneKeyPageNote } from '../lib/covenantAudit.js';
import { gradeDisclosure } from '../lib/covenantDisclosure.js';
import { humanizeCovenantType } from '../lib/covenantType.js';
import { formatKasExact } from '../lib/format.js';
import { TIER_MARK, PAID_TIERS, tierKeyFor } from '../lib/tierPalette.js';
import { BADGE_TEXT } from '../lib/enforcement-palette.js';
import { actionLabel } from '../lib/actionLabels.js';

// The page title. It is THE shared resolver and nothing local, because this H1 is
// exactly where the disagreement showed: the page rendered the machine id
// `timelock:112640000` as its headline while the explorer card that linked here and
// the creator's own hero, 500px further down the same screenful, both said
// `Meridian Vesting Vault`. The previous local helper only rejected the OPAQUE_TYPES
// set, so every stem:parameter deploy id sailed through it and became a headline.
// One function now answers this question for every surface; see lib/covenantName.js.
const covenantDisplayTitle = (cov) => covenantDisplayName(cov);
import CopyButton from '../components/CopyButton';
import RecoveryKitModal from '../components/RecoveryKitModal';
import StickyActionRail from '../components/StickyActionRail';
import WalletButton from '../components/WalletButton';
import { LifeBuoy } from '../lib/routeIcons.js';
import DevWalletModal from '../components/DevWalletModal';
import OnChainLockSection from '../components/OnChainLockSection';
import { useWalletReview } from '../components/useWalletReview.js';
import { prepareWalletSpend, reviewWalletSpend, postSubmitSigned, withSignerXonly } from '../lib/p2shSubmit.js';
import HonestLimits from '../components/HonestLimits';
import { Button } from '../components/ui/Button';
import { buttonVariants } from '../components/ui/buttonVariants';
import { Separator } from '../components/ui/Separator';
// Shared funding truth: the fallback when the page's own live balance fetch has not landed is the
// backend's VERIFIED balance, not the deploy-time amount_kaspa. See lib/covenantFunding.js.
import { fundingStateWithLive, displayBalanceWithLive, deployTimeKas, holdingAddressFor, EMPTY } from '../lib/covenantFunding.js';
import { pageLockRows } from '../lib/covenantPage.js';
import { indexedLockOpensHolding, recordLockHash } from '../lib/lockHash.js';
import { buildReviewedEventIndex, eventForCovenant, overlayStatusOnStudioLive, pageStatusForRecord } from '../lib/eventLifecycle.js';
import { adaptLegacyStudioDocument, LIVE_SITE_BOARDS, splitLiveSiteDocument } from '../lib/studioDocument.js';
import { fundingKeyXonly, intendedDeployRedeemHex } from '../lib/redeemer/intendedDeployRedeem';
import { CREATOR_KEY_DEPOSIT_NOTE, creatorKeyDepositBlocked } from '../lib/coinRule.js';
import { depositRefusal, othersMayAdd, whoCanMove } from '../lib/depositSafety.js';

// Tier identity for the artifact header. Read from lib/tierPalette.js so this page
// cannot disagree with Explorer, Pricing and Treasury about what a tier looks like. It
// used to hold its own table, in which BUILDER was sky (the same blue the enforcement
// palette then used for its fifth badge word), PRO was Kaspa gold (the resolver-attested
// amber) and MAX was purple.
//
// It is now the MARK, not the chip: the same word-in-the-tier-hue the explorer card
// renders, so a card and the page it links to draw one covenant's tier the same way.
// EXPLORER is the server's name for an unpaid row and normalises to FREE, which by the
// palette's own rule renders nothing at all.

// The external resolver key a covenant is bound to, read only from the covenant's own record:
// the explicit oracle_pubkey_hex the deployer supplied at deploy, else the first 32-byte data push
// (0x20 + 32 bytes) in its redeem script - which for the resolver-bound kinds IS the resolver key
// the on-chain P2SH hash commits to. Returns '' when the covenant binds no resolver. Covex has no
// key of its own to fall back to, so an unbound covenant honestly resolves to nothing.
function boundResolverKey(covenant) {
  const explicit = String(covenant?.oracle_pubkey_hex || '').toLowerCase();
  if (/^[0-9a-f]{64}$/.test(explicit)) return explicit;
  const kind = String(covenant?.redeem_kind || '').toLowerCase();
  if (!/^oracle/.test(kind)) return '';
  const h = String(covenant?.redeem_script_hex || '').toLowerCase().replace(/[^0-9a-f]/g, '');
  for (let p = 0; p < h.length - 1; p += 2) {
    if (h.slice(p, p + 2) === '20' && p + 2 + 64 <= h.length) return h.slice(p + 2, p + 2 + 64);
  }
  return '';
}

// There is NO payment fallback recipient - the ONLY address funds may target is the
// covenant's own indexed address. This page used to fall back to a hardcoded TESTNET
// treasury literal when a row carried no address, which failed safe only by accident (the
// URI builder rejected the prefix, so the payment UI broke). The Gauntlet critic caught
// the "fix" of pointing it at the live treasury instead: an addressless covenant would
// then route a user's KAS to an address they never chose, and a deposit matching a tier
// price would silently become a tier purchase. FAIL CLOSED: no indexed address, no
// payment affordance. Exported pure so the rule itself is pinned by tests.
export const paymentRecipientFor = (c) => (c && c.address ? c.address : null);
// Visual block buttons post an intent, never a payment command. Keep deposits separate from
// redeem paths so a button labelled "spend" or "refund" cannot lock more KAS.
export function ownLockRoom(kind) {
  const base = String(kind || '').split(':')[0];
  if (base === 'timelock') return '/vault';
  if (base === 'deadman') return '/switch';
  if (base === 'htlc') return '/sealed';
  if (base === 'channel') return '/agree';
  if (base === 'binary_oracle_select' || base === 'conditional_outcome') return '/predict';
  return '';
}

export function ownLockKind(kind) {
  const base = String(kind || '').split(':')[0];
  if (base === 'timelock' || base === 'relative_timelock' || base === 'rcsv') return 'vault';
  if (base === 'deadman') return 'switch';
  if (base === 'htlc') return 'sealed';
  if (base === 'channel') return 'agree';
  return '';
}

export const creatorActionRoute = (action) => {
  // "outcome" was also emitted by older Claim / Refund blocks. It is ambiguous,
  // so older published pages open the native controls instead of sending KAS.
  if (action === 'interact' || action === 'outcome') return 'interact';
  if (action === 'stake' || action === 'deposit') return 'deposit';
  if (action === 'script_witness') return 'script';
  if (isRecoveryAction(action)) return 'recover';
  return 'unsupported';
};
// The Code terminal preview uses the shared token resolver. The public iframe
// must receive the same resolved document or visitors see raw {{tokens}}.
export const creatorHtmlForLive = (html, live) => resolveTokens(html, live);
export { CREATOR_FRAME_SRC, sendCreatorDocument };
export const safeCreatorBackdrop = (theme) => {
  if (!theme || typeof theme !== 'object') return '';
  const preset = getPresets().find((p) => p.id === theme.preset);
  if (preset) return presetBackdrop(preset);
  if (theme.preset === 'custom-code') {
    const hex = /^#[0-9a-fA-F]{6}$/;
    const accent = hex.test(theme.accent) ? theme.accent : '#49EACB';
    const base = hex.test(theme.base) ? theme.base : '#05050A';
    const mood = MOODS.find((m) => m.id === theme.mood) || MOODS[0];
    return presetBackdrop({ palette: { accent, base }, mood });
  }
  // Older saved pages may have the generated CSS but no preset ID. Exact-match
  // known gradients only; never render arbitrary creator CSS or a remote url().
  const known = getPresets().find((p) => presetBackdrop(p) === theme.backdrop_css);
  return known ? presetBackdrop(known) : '';
};
export function creatorTransferReview(to, amountKas, indexedAddress) {
  if (typeof to !== 'string' || !/^kaspa:[a-z0-9]{40,120}$/.test(to)) return null;
  const n = Number(amountKas);
  const sompi = Math.round(n * 1e8);
  if (!Number.isFinite(n) || n <= 0 || !Number.isSafeInteger(sompi) || sompi < 1) return null;
  const relation = to === indexedAddress
    ? "This is the covenant's indexed address."
    : "This is NOT the covenant's indexed address. It is an ordinary wallet transfer to another address.";
  return {
    sompi,
    message: `A creator-authored page requests a KAS transfer.\n\nAmount: ${(sompi / 1e8).toFixed(8)} KAS\nRecipient: ${to}\n\n${relation}\n\nContinue to your wallet for final approval?`,
  };
}
const ARMED_SWITCH_KEY = 'covex-armed-switch';
function readArmedSwitch() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(ARMED_SWITCH_KEY) || 'null');
    if (!saved || !/^[0-9a-f]{64}$/.test(String(saved.txId || '')) || !/^[0-9a-f]+$/.test(String(saved.redeemHex || ''))) return null;
    return saved;
  } catch {
    return null;
  }
}
function writeArmedSwitch(record) {
  try { sessionStorage.setItem(ARMED_SWITCH_KEY, JSON.stringify(record)); } catch { /* private mode */ }
}
export function studioSpendTarget(covenant, requestedTxId, extraAllowedTxIds = []) {
  const pageTx = String(covenant?.tx_id || '').split(':')[0].toLowerCase();
  const liveTx = liveLockId(covenant);
  const requested = String(requestedTxId || liveTx || pageTx).split(':')[0].toLowerCase();
  const extras = (Array.isArray(extraAllowedTxIds) ? extraAllowedTxIds : [])
    .map((id) => String(id || '').split(':')[0].toLowerCase())
    .filter((id) => /^[0-9a-f]{64}$/.test(id));
  const allowed = requested === pageTx || (liveTx && requested === liveTx) || extras.includes(requested);
  const redeem = requested === liveTx
    ? liveLockFromConfig(covenant?.custom_ui_config).lock?.redeem_script_hex
    : covenant?.redeem_script_hex;
  if (!/^[0-9a-f]{64}$/.test(requested) || !allowed || !redeem) return null;
  return requested;
}
const exactKasFromSompi = (value) => {
  const n = uint64(value);
  if (!n) return null;
  return `${n / 100000000n}.${String(n % 100000000n).padStart(8, '0')}`;
};
export function creatorSpendReview(plan, covenant, deployTxId, destination) {
  if (!plan || plan.destination_addr !== destination || !/^kaspa:[a-z0-9]{40,120}$/.test(destination)) return null;
  const source = String(plan.input?.transaction_id || '').toLowerCase();
  const point = pagePoint(deployTxId, covenant?.outpoint_index);
  if (!samePoint(point, pointOfLock(covenant)) || point.txid !== source ||
      point.index !== safeUint(plan.input.index) || (covenant.checkedAmountSompi !== undefined &&
      uint64(plan.input.amount_sompi) !== uint64(covenant.checkedAmountSompi))) return null;
  if (String(plan.redeem_hex || '').toLowerCase() !== String(covenant?.redeem_script_hex || '').toLowerCase()) return null;
  const amount = exactKasFromSompi(plan.output_amount_sompi);
  const input = exactKasFromSompi(plan.input?.amount_sompi);
  const fee = exactKasFromSompi(plan.fee_sompi);
  if (amount && input && fee && BigInt(plan.input.amount_sompi) !== BigInt(plan.output_amount_sompi) + BigInt(plan.fee_sompi)) return null;
  const outputIndex = safeUint(plan.input?.index);
  if (!amount || !input || !fee || !Number.isSafeInteger(outputIndex) || outputIndex < 0) return null;
  const branch = String(plan.branch || 'default');
  if (!/^[a-z0-9_-]{1,32}$/i.test(branch)) return null;
  return `A creator-authored page requests a covenant spend.\n\nSource covenant: ${deployTxId}\nSource outpoint: ${source}:${outputIndex}\nInput: ${input} KAS\nBranch: ${branch}\nAmount to recipient: ${amount} KAS\nTransaction fee: ${fee} KAS\nFull recipient: ${destination}\n\nReview this destination carefully. Continue to your wallet for final approval?`;
}
const TRUNC = (s, n = 6) => (s && s.length > n * 2 + 3 ? `${s.slice(0, n)}...${s.slice(-4)}` : s);

const isVerified = (c) => c?.verified_tier && c.verified_tier !== 'FREE' && c.verified_tier !== 'EXPLORER';

// Kinds the Claim page can spend with the hosted wallet. rcsv is the relative-timelock
// primitive (stored as 'rcsv:<min_sequence>'). Dead-man, conditional outcome, a
// ticket refund, and time decay use that same page. Oracle co-sign kinds, pay list,
// refreshing lock, and output-bound escrow stay on Recover. Routing only.
// Exported for tests: this set is the load-bearing safety gate that routes a spend to
// /claim versus the redeem-script flow on /recover.
export const NONCUSTODIAL_REDEEM_KINDS = [
  'singlesig', 'hashlock', 'timelock', 'rcsv', 'multisig', 'htlc', 'channel',
  'deadman', 'binary_oracle_select', 'parimutuel_bid', 'timedecay',
];

// Metadata labels for an elsewhere-created script. The same locks Build and Claim list,
// plus the two older oracle kinds this form already accepted. Choosing one records a
// classification. It does not fund or spend.
const CLASSIFY_KINDS = [
  ['singlesig', 'Your key'],
  ['hashlock', 'Hashlock'],
  ['timelock', 'Time lock'],
  ['relative_timelock', 'Output age'],
  ['multisig', 'Several keys'],
  ['htlc', 'Secret or refund'],
  ['channel', 'Both keys'],
  ['deadman', 'Owner or heir'],
  ['binary_oracle_select', 'Conditional outcome'],
  ['parimutuel_bid', 'Ticket refund'],
  ['winner_bound', 'Pay one key'],
  ['escrow_bound', 'Two-key escrow'],
  ['whitelist', 'Pay list'],
  ['keep', 'Refreshing lock'],
  ['oracle_escrow', 'Oracle escrow'],
  ['oracle_enforced', 'Oracle enforced'],
];

// Pure routing predicate the redeem section uses: a redeem_kind (possibly suffixed like
// 'rcsv:10' or 'oracle_escrow:abcd') is locally signable iff its BASE kind is in the
// non-custodial set. An oracle/resolver kind is NEVER locally signable, so it must route to the
// /recover flow rather than offer a non-custodial redeem the spender cannot complete. Exported so
// this safety decision is unit-tested independent of the heavy component render.
export const isLocallySignableRedeem = (redeemKind) =>
  NONCUSTODIAL_REDEEM_KINDS.includes(String(redeemKind || '').split(':')[0]);

// Native disclosure surface for the covenant's actual indexed logic. This stays
// outside creator-authored Puck data and sandboxed HTML, so a page design cannot
// replace it. React escapes the summary as text, which keeps indexed content from
// becoming executable markup. Exported for the focused disclosure regression test.
export function CovenantLogicDisclosure({ covenant }) {
  const summary = covenant?.full_logic_summary
    || covenant?.description
    || 'All parameters, fees, resolution method and payout rules are fully disclosed on-chain and in the published view.';
  return (
    <div className="mb-6 rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-5">
      <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#86868b] mb-2">Full Covenant Logic (public by default)</div>
      <div className="text-[13px] text-[#f7f8fa] leading-relaxed">
        {summary}
      </div>
    </div>
  );
}

// The builder step rail (Create / Logic / Deploy / Website / Share) is CREATOR
// chrome that App mounts once, globally, above every route. On this route it
// stacked a third header bar over the artifact, so a stranger arriving from the
// registry met the builder's progress widget before a single fact about the
// covenant. The rail's route table (lib/build-steps.js) belongs to the build
// flow, not to this page, so the visitor view suppresses the chrome for exactly
// as long as it is mounted. No `precedence` prop, deliberately: that is what
// would make React hoist this into <head>, where it would outlive the page and
// blank the rail inside the builder too. Exported so a test can prove the
// selector still matches the rail the build flow actually renders.
export const BUILDER_RAIL_HIDE_CSS =
  '[role="navigation"][aria-label="Covenant build steps"]{display:none!important}';

// Action naming lives in lib/actionLabels.js, which the hero ticker reads too.
// It used to live here as a local map that fell back to rendering the raw
// `action` string, and that fallback is what printed the indexer identifier
// `game_update` into the artifact header on the canonical shot. `actionLabel()`
// is total and never echoes its input, so no lowercase_underscore token can
// reach this card however the events table is filled.

// One-sentence unlock-condition summary derived ONLY from the covenant's own
// record (redeem_kind base, script shape, enforcement_reality). No claim here
// exceeds what the record shows. In particular, binary-oracle selection binds
// committed secret hashes rather than a universal provider co-signature.
export function unlockConditionSummary(covenant) {
  const raw = String(covenant?.redeem_kind || '').split(':')[0].toLowerCase();
  const base = raw === 'relative_timelock' ? 'rcsv' : raw;
  const reality = String(covenant?.enforcement_reality || '').toLowerCase();
  const KNOWN = {
    singlesig: "The holder's signature satisfies the redeem script.",
    hashlock: 'Revealing the committed hash preimage satisfies the redeem script.',
    timelock: 'Spendable once the absolute timelock expires.',
    rcsv: 'Spendable once the relative timelock matures.',
    multisig: 'The required set of co-signatures satisfies the redeem script.',
    htlc: 'Preimage plus signature before the timeout; the refund path opens after it.',
    channel: 'Co-signed channel paths satisfy the redeem script.',
    deadman: 'The owner key spends at any time. The heir key spends after the time lock in the script.',
    parimutuel_bid: 'The owner can return this ticket after it ages. Covex does not settle a roster.',
  };
  // Metadata-only wins over the kind map: a decorative record can still carry a
  // redeem_kind, and printing "the holder's signature satisfies the redeem
  // script" there would imply the chain enforces terms it does not enforce.
  if (reality === 'decorative') {
    return 'Metadata only: no on-chain unlock condition is enforced.';
  }
  if (KNOWN[base]) return KNOWN[base];
  if (base === 'binary_oracle_select') {
    return 'A revealed preimage matching one of the committed outcome hashes selects the spend branch. The matching key spends that branch. The refund key spends after the delay in the script.';
  }
  if (/^oracle/.test(base)) {
    return 'Release depends on the configured signature condition in the exact redeem script. Covex keeps resolver-dependent spend paths recovery-only; inspect the bound key and timeout before attempting a spend.';
  }
  if (base === 'timedecay') {
    return 'The higher signature count can move the coin now. The lower count can move it only after the DAA score in the script.';
  }
  if (!base && String(covenant?.script_hex || '').startsWith('aa20')) {
    return 'P2SH commitment: only a script matching the on-chain hash can spend. The redeem script is not yet disclosed.';
  }
  return 'Spend paths are defined by the covenant redeem script on-chain.';
}

// One fact tile in the artifact header grid. Tiles carry their own surface so
// the gap-px parent renders hairline grid lines, mempool-style density.
function FactTile({ label, span = '', children }) {
  return (
    <div className={`covenant-fact p-3.5 sm:p-4 bg-[#0A0B10] light:bg-white ${span} min-w-0`}>
      <div className="text-[10px] font-mono uppercase tracking-widest text-gray-400 light:text-slate-500 mb-1">{label}</div>
      <div className="text-sm text-white light:text-slate-900 min-w-0">{children}</div>
    </div>
  );
}

/**
 * VerifiedTierPanel: the paid-tier disclosure note, in the COMMERCIAL treatment.
 *
 * WHAT THIS PANEL USED TO BE, AND WHY IT MOVED.
 * It rendered inside an emerald surface (bg-emerald-500/[0.06], border-emerald-500/25,
 * emerald text) behind a BadgeCheck glyph, sitting in the same slot as the on-chain
 * enforcement banner, which is emerald because Kaspa consensus enforces the covenant. So a
 * PAID placement wore the one colour in this product that means consensus-enforced honesty,
 * and a reader had no way to tell the purchased chip from the trust signal. The rule in
 * lib/enforcement-palette.js and lib/tierPalette.js is explicit: the enforcement palette is
 * load-bearing and never decorative, and on a collision the COMMERCIAL colour moves, never
 * the trust colour. So the commercial side gives up the hue and the glyph and keeps its
 * words, exactly as the tier MARK in the artifact header already does.
 *
 * The surface is deliberately neutral (white/slate), not a third hue: an invented commercial
 * surface colour would only re-open the collision one shade over. The tier itself is a WORD
 * in the tier hue, read from lib/tierPalette.js like every other tier on every other surface.
 *
 * ONE SENTENCE WAS ADDED TO THE WORDING, and the commit that made this change said the wording
 * was untouched, which was wrong. The second paragraph below now ends with "This is a purchased
 * disclosure level, not an enforcement claim: what enforces this covenant is the banner above."
 * It stays: taking the emerald and the glyph off the panel removes the visual signal that this
 * is a commercial placement, so the panel has to say so in words. What remains an owner decision
 * (recorded as D125) is how the REST of the tier sentence should read. The sentence is written
 * once, here, and nowhere else on the page.
 *
 * NOT AN ALTERNATIVE TO THE ENFORCEMENT BANNER ANY MORE, EITHER. This panel used to be the
 * FIRST branch of the trust-banner ternary, so buying a tier REPLACED the banner: a paid
 * metadata-only covenant showed this note instead of the amber "not consensus-enforced"
 * caution, which is the commercial system switching off the trust system. The banner now
 * always renders, on its own enforcement reality, and this note follows it.
 */
export function VerifiedTierPanel({ tier }) {
  const tierKey = tierKeyFor(tier);
  return (
    <div className="mt-3 px-5 py-4 rounded-xl bg-white/[0.03] border border-white/10 light:bg-slate-50 light:border-slate-200">
      <p className="text-sm font-semibold text-white light:text-slate-900">
        {'VERIFIED COVENANT ('}
        <span className={`font-mono uppercase tracking-[0.14em] ${TIER_MARK[tierKey]}`}>{tier}</span>
        {' tier)'}
      </p>
      <p className="text-xs text-gray-400 light:text-slate-600 mt-1">
        All receiving addresses, covenant logic, parameters, and on-chain facts are public by default. This is a purchased disclosure level, not an enforcement claim: what enforces this covenant is the banner above.
      </p>
    </div>
  );
}

/**
 * CovenantFactsHeader: the data-first artifact header that leads EVERY covenant
 * page (creator-designed or not). Above the fold it answers: what is this
 * covenant, what reality enforces it, how much is locked, what state is it in,
 * how many indexed actions, at which address, under what unlock condition, and
 * what happened last. Facts first, at rounded-2xl like every other card (the 24px size
 * was retired from the radius scale by owner decision 2026-09-06).
 * Exported so the fold contract is render-tested without the fetch effects.
 */
export function CovenantFactsHeader({
  covenant,
  actions = [],
  status = 'Unverified',
  lockedKas = null,
  holdingAddress = '',
  lockedHint = null,
  lockedLabel = null,
  isCreator = false,
  showWallet = false,
  detailsToggle = null,
  onShare,
  onRecover,
  onInspect,
  covenantId,
  liveTrackers = null,
}) {
  const tierKey = tierKeyFor(covenant.tier || covenant.verified_tier);
  const lockedIsVerified = lockedKas !== null;
  const lockedValue = lockedIsVerified ? lockedKas : deployTimeKas(covenant);
  // receiving_addresses is a LIST on multi-output covenants (see RecoveryKitModal),
  // so take its first entry rather than stringifying an array into a route.
  const rx = covenant.receiving_addresses;
  const indexedAddr = covenant.address || (Array.isArray(rx) ? rx[0] : rx) || '';
  const holding = String(holdingAddress || '').trim();
  const moved = Boolean(holding && indexedAddr && holding !== indexedAddr);
  const addr = moved ? holding : indexedAddr;
  const deployedLabel = covenant.timestamp
    ? new Date(covenant.timestamp * 1000).toLocaleDateString()
    : (covenant.block_daa_score ? `DAA ${Number(covenant.block_daa_score).toLocaleString()}` : 'Unknown');
  // Newest by timestamp, not by array position: /covenants/:id/actions is not
  // contracted to any order, and "Latest activity" showing the oldest row would
  // be a quiet lie on the one line most visitors actually read.
  const latest = actions.reduce(
    (best, a) => (best == null || Number(a?.timestamp || 0) >= Number(best?.timestamp || 0) ? a : best),
    null
  );
  const latestMeta = latest ? actionLabel(latest.action) : null;
  const statusText = (status === 'Active' || status === 'Open for tickets')
    ? 'text-emerald-300'
    : (status === 'Unverified' || status === 'Status unavailable')
      ? 'text-amber-300'
      : 'text-slate-300';
  return (
    <section
     
      aria-label="Covenant facts"
      className="covenant-facts glass-panel detail-hero-enhanced rounded-2xl p-5 sm:p-6 mb-8 light:bg-white light:border light:border-slate-200 light:shadow-sm"
    >
      {/* Identity row: name, enforcement-reality badge, tier, category, actions. */}
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1 min-w-0">
          <h1 className="h-display break-words text-white light:text-slate-900">
            <GreenWord text={covenantDisplayTitle(covenant)} />
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <TrustBadge covenant={covenant} size="sm" />
            {/* THE SAME TIER RULE AS THE CARD, on the page the card links to. A tier is
                a WORD in the tier hue: no fill, no border, no glyph, so the enforcement
                chip beside it is the only pill in the row and a reader cannot mistake
                which of the two is the honesty signal.
                An UNPAID covenant renders no mark at all. lib/tierPalette.js says it in
                as many words ("no surface renders a FREE tier chip"), and this surface
                was the one still doing it: nine explorer rows in ten are EXPLORER, so
                nine covenant pages in ten opened with a bordered pill reading
                "EXPLORER TIER", which announces the absence of a purchase as though it
                were one. */}
            {PAID_TIERS.includes(tierKey) && (
              <span className={`font-mono text-[10px] font-bold uppercase tracking-[0.14em] ${TIER_MARK[tierKey]}`}>
                {tierKey}
              </span>
            )}
            <span className="text-xs text-gray-400 font-mono light:text-slate-600">{covenant.category || 'General'}</span>
          </div>
        </div>
        {/* Below 640 these are a two-column grid, not a wrap. Every control here now
            carries its word, and four labelled buttons in a wrapping row at 375 land
            as three-then-one, which reads as an accident. A 2x2 of full-width 44px
            targets reads as a decision, and it is the same set in the same order. */}
        <div className="w-full sm:w-auto sm:ml-auto grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center [&>*]:w-full sm:[&>*]:w-auto">
          {isCreator && (
            <Link
              to={`/covenant/${encodeURIComponent(covenantId || covenant.tx_id || '')}/studio`}
              className={`${buttonVariants({ variant: 'kaspa', size: 'sm' })} btn-shimmer whitespace-nowrap`}
            >
              <Layers size={14} /> Build an interface
            </Link>
          )}
          {/* fullLabel: below 640 this control now occupies a full grid cell beside
              three labelled ones, and a lone glyph centred in a wide cell reads as an
              empty button. Its word fits, so it shows it. */}
          {showWallet && <WalletButton fullLabel />}
          {typeof onInspect === 'function' ? (
            <Button variant="glass" size="sm" onClick={onInspect} className="whitespace-nowrap">
              <TerminalSquare size={14} className="text-kaspa-green light:text-emerald-700" /> Details
            </Button>
          ) : null}
          <Button variant="glass" size="sm" onClick={onShare} className="whitespace-nowrap">
            <Share2 size={14} className="text-kaspa-green light:text-emerald-700" /> Share
          </Button>
          {/* A ring buoy is not the word "recover". This was the last unlabelled glyph
              button in the action row, sitting between two labelled ones, and nothing
              about the shape says what pressing it does. It carries its word now. */}
          <Button
            variant="glass"
            size="sm"
            onClick={onRecover}
            title="Recover this covenant without Covex (self-custody)"
            className="whitespace-nowrap"
          >
            <LifeBuoy size={14} className="text-kaspa-green light:text-emerald-700" /> Recover
          </Button>
          {detailsToggle}
        </div>
      </div>

      {/* Fact grid: the first fact sits directly under the identity row. */}
      <div className="covenant-facts-grid mt-5 grid grid-cols-2 md:grid-cols-4 gap-px rounded-xl overflow-hidden border border-white/[0.07] light:border-slate-200 bg-white/[0.07] light:bg-slate-200">
        <FactTile label={lockedLabel || (lockedIsVerified ? 'Locked now' : 'Value at deploy')}>
          {/* Same formatter as the explorer card, so the two surfaces cannot print two
              different numbers for one covenant (12.5K here against 12,500 there). */}
          <span className="font-mono tabular-nums font-bold text-base sm:text-lg">
            {formatKasExact(lockedValue)} <span className="text-[11px] font-bold text-gray-400 light:text-slate-500">KAS</span>
          </span>
          {lockedHint ? (
            <div className="text-[10px] text-gray-500 light:text-slate-500 mt-0.5">{lockedHint}</div>
          ) : !lockedIsVerified ? (
            <div className="text-[10px] text-gray-500 light:text-slate-500 mt-0.5">balance not verified</div>
          ) : null}
        </FactTile>
        <FactTile label="Status">
          <span className={`inline-flex items-center font-bold ${statusText}`}>
            {status}
          </span>
        </FactTile>
        <FactTile label="Indexed actions">
          <span className="font-mono tabular-nums font-bold text-base sm:text-lg">{actions.length.toLocaleString()}</span>
        </FactTile>
        <FactTile label="Deployed">
          <span className="font-mono tabular-nums text-xs sm:text-sm">{deployedLabel}</span>
        </FactTile>
        <FactTile label={moved ? 'Lock address' : 'Covenant address'} span="col-span-2">
          {addr ? (
            <span className="flex items-start justify-between gap-2 min-w-0" data-testid={moved ? 'record-holding-address' : undefined}>
              <Link
                to={`/address/${encodeURIComponent(addr)}`}
                className="font-mono text-xs break-all text-white light:text-slate-900 hover:text-kaspa-green light:hover:text-emerald-700 transition-colors min-w-0"
              >
                {addr}
              </Link>
              <CopyButton value={addr} label={moved ? 'Copy lock address' : 'Copy covenant address'} size={12} stopPropagation={false} />
            </span>
          ) : (
            <span className="font-mono text-xs text-gray-500 light:text-slate-500">Not indexed</span>
          )}
        </FactTile>
        {moved ? (
          <FactTile label="Indexed address" span="col-span-2">
            <span className="flex items-start justify-between gap-2 min-w-0" data-testid="record-first-output">
              <Link
                to={`/address/${encodeURIComponent(indexedAddr)}`}
                className="font-mono text-xs break-all text-white light:text-slate-900 hover:text-kaspa-green light:hover:text-emerald-700 transition-colors min-w-0"
              >
                {indexedAddr}
              </Link>
              <CopyButton value={indexedAddr} label="Copy indexed address" size={12} stopPropagation={false} />
            </span>
          </FactTile>
        ) : null}
        <FactTile label="Unlock condition" span="col-span-2">
          <span className="text-xs leading-relaxed text-gray-200 light:text-slate-700">{unlockConditionSummary(covenant)}</span>
        </FactTile>
      </div>
      {liveTrackers ? (
        <div data-live-trackers="1">
          <LiveTrackersBar {...liveTrackers} />
        </div>
      ) : null}

      {/* Latest activity: the most recent indexed on-chain action, one row. */}
      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono min-w-0">
        <span className="text-[10px] font-bold uppercase tracking-widest text-gray-400 light:text-slate-500">Latest activity</span>
        {latest ? (
          <>
            <span className={`font-bold ${latestMeta.c}`}>{latestMeta.t}</span>
            {latest.detail && <span className="text-gray-500 light:text-slate-500 truncate max-w-full sm:max-w-[46ch]">{latest.detail}</span>}
            {latest.amount_kaspa > 0 && <span className="text-white light:text-slate-900 tabular-nums">{latest.amount_kaspa.toLocaleString()} KAS</span>}
            {latest.timestamp && <span className="text-gray-600 light:text-slate-500">{new Date(latest.timestamp * 1000).toLocaleString()}</span>}
          </>
        ) : (
          <span className="text-gray-500 light:text-slate-500">No on-chain actions indexed yet.</span>
        )}
      </div>
    </section>
  );
}

/**
 * The two ways this page can end up with no covenant to show, told apart.
 *
 * They were one state and one screen: every rejection, a 404 and a dead socket
 * alike, became setCovenant(null) and rendered "this id does not exist on the
 * BlockDAG" with no control but "Return to Explorer". The backend restarts on
 * every deploy, so a covenant holding real KAS could answer 502 for a few
 * seconds and this page would tell its owner, on a trust surface, that their
 * covenant is not on the chain. It also could not recover: the 20s poller
 * merges into a non-null covenant, so null stayed null until a manual reload.
 *
 * 'missing'    the index answered, and it has no such id. The old copy, which
 *              is only honest when the record was actually read.
 * 'unreadable' the record could not be read (network down, 5xx, a restart
 *              mid-request). Says what is true, and offers the retry.
 */
export function CovenantUnavailable({ reason = 'missing', onRetry = null }) {
  const unreadable = reason === 'unreadable';
  return (
    <div className="mx-auto max-w-3xl px-5 py-24 text-center">
      <div className="relative">
        <div className="relative z-10">
          <h1 className="h-display text-white light:text-slate-900">
            <GreenWord text={unreadable ? 'Covenant could not be loaded' : 'Covenant not found'} />
          </h1>
          <p className="lede mx-auto mt-5 max-w-xl">
            {unreadable
              ? 'We could not read this covenant record just now. That is Covex failing to reach its index, not a statement about the BlockDAG: the covenant may be perfectly fine. Try again in a moment.'
              : 'We could not locate a covenant for this link. It may have been mistyped, or this id does not exist on the BlockDAG.'}
          </p>
        </div>
        {unreadable && onRetry ? (
          <div className="relative z-10 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => onRetry()}
              className="btn-shimmer inline-flex items-center gap-2 px-6 py-2.5 rounded-xl border border-kaspa-green/40 text-kaspa-green text-sm font-bold hover:bg-kaspa-green/10 transition-colors"
            >
              <RefreshCw size={16} /> Try again
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

const CHECKERS_TX = '02fa8e5d680dedeead3d00b6b8a838057c5b8d91f266de451fefdd47deaabc6c';

// Payment destinations come from the indexed covenant record alone. A creator can
// edit theme.market, so it must never select the address or script hash for a send.
// The known YES/NO anchors are separate indexed locks; an opposite-side click must
// open that lock as its own record before payment, not borrow an address from theme.
export function indexedDepositTarget(covenant, outcome) {
  const dest = paymentRecipientFor(covenant);
  if (!dest) return null;
  const tx = String(covenant?.tx_id || '').split(':')[0];
  const knownNo = tx === FOMC_NO_TX || tx === ATH_NO_TX;
  const knownYes = tx === FOMC_YES_TX || tx === ATH_YES_TX;
  const side = outcome == null || outcome === '' ? (knownNo ? 'no' : 'yes') : String(outcome).toLowerCase();
  if (side !== 'yes' && side !== 'no') return null;
  if (side === 'no' && !knownNo) return null;
  if (side === 'yes' && knownNo) return null;
  if (knownYes && side !== 'yes') return null;
  return { dest, scriptHash: recordLockHash(covenant) };
}

async function fetchPoolKas(addr) {
  if (!addr) return 0;
  try {
    const r = await pacedFetch(apiUrl(`/balance/${encodeURIComponent(addr)}?network=mainnet`), {}, { timeoutMs: 12000 });
    if (r.ok) {
      const d = await r.json();
      const sompi = d.balance ?? d.balance_sompi;
      if (sompi != null && Number.isFinite(Number(sompi))) return Number(sompi) / 1e8;
    }
  } catch { /* public indexer next */ }
  try {
    const r = await fetch(`https://api.kaspa.org/addresses/${encodeURIComponent(addr)}/balance`);
    if (!r.ok) return 0;
    const d = await r.json();
    return Number(d.balance || 0) / 1e8;
  } catch {
    return 0;
  }
}

export default function CovenantInteractive() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const prefersReduced = useReducedMotion();
  const [covenant, setCovenant] = useState(null);
  const [loading, setLoading] = useState(true);
  // null while a covenant is in hand; 'missing' | 'unreadable' once a load has failed.
  const [loadFailure, setLoadFailure] = useState(null);
  // Bumped by the retry control, and a dependency of the load effect below, so
  // "Try again" re-runs the real request instead of decorating a dead end.
  const [fetchNonce, setFetchNonce] = useState(0);
  const [amount, setAmount] = useState('');
  const { address, activeWalletId, appNetwork, networkMismatch, balance, sendPayment, buildUri, prepareWalletWindow, signalWalletBusy, clearWalletBusy, hostedWalletNeedsClick, signCovenantDeploy, signCovenantSpend, signTransactionInputs, sendKaspa, canSignCovenant, covenantSignReason, connect } = useWallet();

  // Studio and creator tools: the wallet that deployed it, or the wallet recorded
  // as owner on a successful claim (crawled rows often have an empty creator_addr).
  const isCreator = !!(address && covenant && (
    (covenant.creator_addr && address === covenant.creator_addr)
    || (covenant.owner_addr && address === covenant.owner_addr)
  ));

  // Viewer-first: when user "presses on the covenant" they see nice transparent UI (custom if set by creator, or full facts).
  // "Arena / Play" is default for everyone (especially chess). The terminal is
  // creator-only; visual page editing happens in Studio.
  const [activeTab, setActiveTab] = useState(() => {
    const tabParam = searchParams.get('tab');
    const playParam = searchParams.get('play');
    if ((tabParam === 'terminal' || playParam) && isCreator) return 'terminal';
    if (covenant?.custom_ui_html && covenant.custom_ui_html.length > 10) return 'interact';
    return 'interact';
  });

  // Full details are always shown to viewers (no hidden settings for regular users):
  // "everything there is to know, fully transparent". There is no toggle to gate.

  const [pageUpdate, setPageUpdate] = useState(null);
  const [walletModalOpen, setWalletModalOpen] = useState(false);
  const [fullscreenUI, setFullscreenUI] = useState(false);
  // When a creator has published a custom UI, that website becomes the full-width
  // primary view and every Covex chrome element (title block, lifecycle rail, tier
  // badges, script/technical disclosure, native interact panel) is tucked behind a
  // collapsed "Details" toggle. detailsOpen drives that section; it starts closed so
  // the creator page leads, and nothing is ever deleted - only relocated.
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [walletGate, setWalletGate] = useState(null);
  const [namesIntent, setNamesIntent] = useState(null);
  const armedSwitches = useRef(new Map());
  useEffect(() => {
    const saved = readArmedSwitch();
    if (!saved) return;
    armedSwitches.current.set(saved.txId, saved);
  }, []);
  const [shareOpen, setShareOpen] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  // Classify and verify: provide an elsewhere-created covenant's redeem script plus
  // metadata. The backend verifies the script against the on-chain commitment. That
  // verification does not establish that this site can satisfy its spend conditions.
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimForm, setClaimForm] = useState({ redeem_script_hex: '', kind: 'singlesig', name: '', description: '' });
  const [redeemPreimage, setRedeemPreimage] = useState('');
  const [claimBusy, setClaimBusy] = useState(false);
  const [spendSheet, setSpendSheet] = useState(null);
  const [scriptWitnessOpen, setScriptWitnessOpen] = useState(false);
  const [coinDialog, askPageCoin] = usePageCoinReview();
  const [spendBusy, setSpendBusy] = useState(false);
  const [spendError, setSpendError] = useState('');
  const [spendStatus, setSpendStatus] = useState('');
  const [terminalOpen, setTerminalOpen] = useState(false);
  const { setHostedSite, resetHostedSite, setSiteDetails, setPageChrome } = useHostedSiteChrome();

  // Verify a supplied redeem script against the on-chain commitment, then classify and
  // richly display the covenant. Refetch so the new UI appears immediately.
  const submitClaim = async () => {
    if (!claimForm.redeem_script_hex.trim()) { toast.error('Paste the covenant redeem script (hex).'); return; }
    if (!address) { toast.error('Connect the wallet that should own this page, then verify.'); return; }
    setClaimBusy(true);
    try {
      const r = await fetch(apiUrl('/covenant/p2sh/claim'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ covenant_id: id, owner_addr: address, ...claimForm }),
      });
      const d = await r.json();
      if (d && d.ok) {
        toast.success('Script matches the on-chain commitment. Opening Studio to build its interface.');
        setClaimOpen(false);
        navigate(`/covenant/${encodeURIComponent(id)}/studio?fresh=1`);
      } else {
        toast.error(d?.error || 'The redeem script did not match this covenant.');
      }
    } catch (e) {
      toast.error(e?.message || 'Claim failed.');
    } finally {
      setClaimBusy(false);
    }
  };

  const [actions, setActions] = useState([]);
  // ActivityFeed and Leaderboard both gate their skeletons on `live.loading`, and this page
  // never supplied it. So for the whole duration of the fetch below, a busy covenant rendered
  // the creator's own empty-state copy ("No on-chain actions yet. Be the first to interact.")
  // and a "0 on-chain" pill, then flipped to fifty real rows when the response landed. The
  // Studio preview always passed the flag, so the creator could never see this on the surface
  // where they were designing it: the preview was strictly MORE honest than the live page.
  const [actionsLoading, setActionsLoading] = useState(true);
  useEffect(() => {
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset on an id change, so an SPA navigation to another covenant re-arms the skeleton); React Compiler perf advisory, not a render-loop bug
    setActionsLoading(true);
    setActions([]);
    fetch(apiUrl(`/covenants/${encodeURIComponent(id)}/actions`))
      .then((r) => r.json())
      .then((d) => { if (!cancelled) setActions(Array.isArray(d.actions) ? d.actions : []); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setActionsLoading(false); });
    return () => { cancelled = true; };
  }, [id]);

  // The EXTERNAL resolver key this covenant is actually bound to, surfaced to designed pages as
  // {{oracle_pubkey}}. MVP CUT: this used to come from GET /api/oracle/pubkey - "the Covex resolver
  // key". Covex holds no oracle key, that endpoint is gone, and there is no platform resolver
  // identity to publish. The only honest source is the covenant's OWN record: the external key the
  // deployer bound at deploy (oracle_pubkey_hex), else the first 32-byte push actually committed in
  // its redeem script. Resolves to '' (rendered hidden) when the covenant binds no resolver, so a
  // designed page shows an empty state rather than a borrowed identity.
  const oraclePubkey = useMemo(() => boundResolverKey(covenant), [covenant]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
    setLoading(true);
    let cancelled = false;
    fetch(apiUrl(`/covenants/${encodeURIComponent(id)}`))
      .then((r) => {
        if (r.ok) return r.json();
        // The status is carried, not flattened: only 404 licenses the page to say
        // this id is not on the BlockDAG. Everything else is a read failure.
        const err = new Error(`HTTP ${r.status}`);
        err.httpStatus = r.status;
        throw err;
      })
      .then(async (d) => {
        if (cancelled) return;
        const c = (d && d.covenant) || null;
        if (!c) {
          setCovenant(null);
          setLoadFailure('missing');
          return;
        }
        try {
          const configId = String(id || '').split(':')[0];
          const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = ctrl ? setTimeout(() => ctrl.abort(), 5000) : null;
          try {
            const r = await fetch(apiUrl(`/terminal-config/${encodeURIComponent(configId)}`), ctrl ? { signal: ctrl.signal } : undefined);
            if (r.ok) {
              const t = await r.json();
              const html = t.ui_html || t.config?.custom_ui_html || t.config?.custom_ui_code || '';
              if (t.config && typeof t.config === 'object') {
                c.custom_ui_config = { ...(c.custom_ui_config || {}), ...t.config };
                if (t.config.name) c.name = t.config.name;
                if (t.config.description) c.description = t.config.description;
              }
              if (typeof html === 'string' && html.length > 10) {
                c.custom_ui_html = html;
                c.custom_ui_source = 'creator';
              }
            }
          } finally {
            if (timer) clearTimeout(timer);
          }
        } catch { /* indexed row still renders */ }
        if (cancelled) return;
        setCovenant(c);
        setLoadFailure(null);
      })
      .catch((e) => {
        if (cancelled) return;
        setCovenant(null);
        setLoadFailure(e && e.httpStatus === 404 ? 'missing' : 'unreadable');
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [id, fetchNonce]);

  // Live refresh: keep on-chain figures (amount locked, status, activity) current so
  // custom pages show real-time data. Polls every 20s and merges ONLY the volatile
  // fields, so it never clobbers a creator's in-progress UI edits held in state.
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    const tick = () => {
      fetch(apiUrl(`/covenants/${encodeURIComponent(id)}`))
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          const f = d && d.covenant;
          if (cancelled || !f) return;
          // Adopt the whole record when there is none yet. This merge used to be
          // written `c ? {...} : c`, which meant a page that failed its first load
          // could never come back: the poll would fetch the covenant successfully
          // every 20s and throw it away, leaving a false "not found" on screen
          // until the visitor reloaded by hand.
          setCovenant((c) => (c ? {
            ...c,
            amount_kaspa: f.amount_kaspa,
            current_balance_kas: f.current_balance_kas,
            is_active: f.is_active,
            spendable: f.spendable,
            spent_tx_id: f.spent_tx_id,
            finality: f.finality,
            block_daa_score: f.block_daa_score,
            timestamp: f.timestamp,
          } : f));
          setLoadFailure(null);
        })
        .catch(() => {});
      fetch(apiUrl(`/covenants/${encodeURIComponent(id)}/actions`))
        .then((r) => r.json())
        .then((d) => { if (!cancelled) setActions(Array.isArray(d.actions) ? d.actions : []); })
        .catch(() => {});
      const configId = String(id || '').split(':')[0];
      fetch(apiUrl(`/terminal-config/${encodeURIComponent(configId)}`))
        .then((r) => (r.ok ? r.json() : null))
        .then((t) => {
          if (cancelled || !t?.config) return;
          setCovenant((c) => {
            if (!c) return c;
            const theme = t.config.theme || c.custom_ui_config?.theme;
            const kit = t.config.raffle_kit || theme?.raffle_kit;
            return {
              ...c,
              custom_ui_config: {
                ...(c.custom_ui_config || {}),
                raffle_kit: kit || c.custom_ui_config?.raffle_kit,
                theme: theme || c.custom_ui_config?.theme,
              },
            };
          });
        })
        .catch(() => {});
    };
    const iv = setInterval(tick, 8000);
    return () => { cancelled = true; clearInterval(iv); };
  }, [id]);

  // Scope live observations to the active lock and viewer. Failed or
  // suspended requests cannot keep a previous balance or enable an action.
  const network = covenant?.network || 'mainnet';
  const lockAddr = pageLockAddress(covenant) || covenant?.address || '';
  const lock = liveLockFromConfig(covenant?.custom_ui_config).lock;
  const liveLockTx = liveLockId(covenant);
  const readBalance = useCallback(async signal => {
    const value = await fetchAddressBalanceSompi(lockAddr, network, signal, { fallback: false });
    return observedBalance(value);
  }, [lockAddr, network]);
  const liveLocked = useObservedRead(readBalance, !!lockAddr && hasPublicApi(network), 8000)?.value;
  const tipReading = useNowDaa(!!covenant, network);
  const tipDaa = tipReading.state === 'live' ? tipReading.nowDaa : null;
  const liveProfile = useMemo(() => (covenant ? covenantProfile(covenant) : null), [covenant]);
  const profileKind = liveProfile?.kind;
  const reuseContinues = ['raffle', 'deadman'].includes(reuseFamily(profileKind || covenant?.redeem_kind));
  const { isRaffle, raffleLive, walked } = useRaffleObservation(covenant, profileKind, id, address);

  const firstLock = liveLockTx ? lock : covenant;
  const startTx = firstLock?.tx_id;
  const startIndex = firstLock?.outpoint_index;
  const startRedeem = firstLock?.redeem_script_hex;
  const startKind = firstLock?.redeem_kind;
  const readFollow = useCallback(async signal => {
    const start = { tx_id: startTx, outpoint_index: startIndex, address: lockAddr,
      redeem_script_hex: startRedeem, redeem_kind: startKind };
    const hop = await followLiveP2sh({
      originTxId: startTx, originIndex: startIndex, originAddress: lockAddr, signal,
      fetchUtxos: (addr, active) => fetchAddressUtxos(addr, network, active, { fallback: false }),
      fetchTxs: (addr, active) => fetchAddressTransactions(addr, network, active),
    });
    if (!hop) return null;
    if (hop.hop === 0 && startRedeem) return confirmedFollow(start, start, hop);
    const saved = armedSwitches.current.get(hop.txId);
    if (saved && hop.index === 0) {
      const row = confirmedFollow(start, {
        tx_id: saved.txId, address: saved.p2sh, redeem_script_hex: saved.redeemHex, redeem_kind: saved.kind,
      }, hop);
      if (row) return row;
    }
    const key = hop.index ? hop.txId + ':' + hop.index : hop.txId;
    const result = await pacedFetch(apiUrl('/covenants/' + encodeURIComponent(key)),
      { signal }, { timeoutMs: 7500 });
    if (!result.ok) return null;
    const record = (await result.json())?.covenant;
    if (!record || record.network !== network) return null;
    return confirmedFollow(start, record, hop);
  }, [lockAddr, startTx, startIndex, startRedeem, startKind, network]);
  const followResult = useObservedRead(readFollow,
    !isRaffle && network === 'mainnet' && !!lockAddr && !!(liveLockTx || reuseContinues), 12000, 20000);
  const liveFollow = useMemo(() => {
    if (!isRaffle) return followResult?.value ?? null;
    return !walked || walked.coin.pending ? null : {
      tx_id: walked.coin.txid, outpoint_index: walked.coin.index, address: walked.address,
      current_balance_sompi: walked.amountSompi.toString(),
    };
  }, [followResult, isRaffle, walked]);
  const followReading = observedBalance(liveFollow?.current_balance_sompi);
  const followBal = liveFollow ? followReading?.kas : null;
  const trackingFollow = followBal > 0 && liveFollow?.tx_id;
  const utxoDaa = useOutpointDaa(trackingFollow ? liveFollow.address : lockAddr, network,
    trackingFollow ? liveFollow.tx_id : (liveLockTx ? lock.tx_id : covenant?.tx_id || id),
    trackingFollow ? liveFollow.outpoint_index : (liveLockTx ? lock.outpoint_index : covenant?.outpoint_index));
  const showSettledSpend = Boolean(covenant?.spent_tx_id) && !reuseContinues && !(followBal > 0);
  const spendLock = trackingFollow ? liveFollow : firstLock;
  const spendTxId = spendLock?.tx_id;
  const spendScope = [id, activeWalletId, appNetwork, network, !!networkMismatch, startTx, startIndex,
    startRedeem, lockAddr, spendTxId, spendLock?.outpoint_index, spendLock?.redeem_script_hex].join('|');
  const spendReview = useWalletReview(spendScope, address);
  const spendKind = spendLock?.redeem_kind;
  const opensHolding = indexedLockOpensHolding(covenant, lockAddr);
  const liveProgress = useMemo(() => {
    const csv = csvBlocksFromCovenant(covenant, liveProfile)
      || (opensHolding ? refundAgeBlocks(liveProfile) : null);
    if (csv) return csvProgress({ tipDaa, utxoDaa, csvBlocks: csv });
    const lock = lockDaaFromCovenant(covenant, liveProfile);
    if (lock) return absoluteProgress({ tipDaa, lockDaa: lock, deployedDaa: covenant?.block_daa_score });
    return null;
  }, [covenant, liveProfile, tipDaa, utxoDaa, opensHolding]);
  // Funding truth for this covenant, in priority order: this page's own live node read (freshest),
  // then the backend's verified balance, then "unverified". It never falls back to amount_kaspa to
  // decide whether the covenant is spent - that column froze at first sighting.
  const eventIndex = useMemo(() => buildReviewedEventIndex([]), []);
  const eventProjection = eventForCovenant(covenant, eventIndex);
  const fundReading = followBal > 0 ? followReading : liveLocked;
  const fundState = fundingStateWithLive(covenant, fundReading);
  const eventPageStatus = pageStatusForRecord(covenant, fundState, eventIndex);
  const liveLockedSpent = fundState === EMPTY;
  const lockedKas = displayBalanceWithLive(covenant, fundReading);
  const lockedIsVerified = lockedKas !== null;
  const holdingAddress = holdingAddressFor({ covenant, lockedKas, liveFollow, followBal });
  const headerLiveTrackers = {
    lockedKas,
    lockedVerified: lockedIsVerified,
    tipDaa,
    progress: liveProgress,
  };

  // Live, server-derived covenant state exposed to creator-designed Puck pages as
  // {{tokens}} and as structured metadata (live.actions / live.pool / live.odds) that
  // the premium read-only blocks consume. Read-only figures only; a custom page can
  // never set a destination.
  //
  // HONESTY: every field here is derived from data the backend actually returns for
  // this covenant (the detail record, the on-chain action log, the resolver key the covenant
  // itself commits to). Nothing is fabricated. Where the backend cannot supply a figure (e.g. a
  // generic, non-market covenant has no per-outcome pool split or event clock), the
  // field is OMITTED so the consuming block renders its honest empty state rather than
  // an invented number. Per-side pool / odds and event times only appear when the
  // record genuinely carries them (a market anchor or a creator-published config).
  const liveData = useMemo(() => {
    if (!covenant) return { loading: actionsLoading };
    // Keep an unavailable observation distinct from a spent coin or the original deposit.
    const locked = lockedIsVerified ? lockedKas : 'Unavailable';

    // Normalize the indexed on-chain action log into stable rows for ActivityFeed /
    // Leaderboard. Field names mirror what /covenants/:id/actions returns, with safe
    // fallbacks; no row is synthesized.
    const acts = (Array.isArray(actions) ? actions : []).map((a) => ({
      label: a.label || a.action || a.type || 'Action',
      detail: a.detail || '',
      address: a.address || a.from || a.creator || a.bettor_addr || '',
      amount_kaspa: Number(a.amount_kaspa ?? a.amount ?? 0) || 0,
      timestamp: a.timestamp != null ? Number(a.timestamp) : null,
      daa_score: a.daa_score != null ? Number(a.daa_score) : (covenant.block_daa_score || null),
    }));

    // Pool: total locked is always real (it is the indexed UTXO balance). Per-outcome
    // pools only exist on market-style records; read them defensively and omit when
    // absent so the OddsBar / PoolChart fall back to total-only or an empty state.
    const poolA = covenant.funded_pool_a_kas != null ? Number(covenant.funded_pool_a_kas)
      : (covenant.pool_yes != null ? Number(covenant.pool_yes) : null);
    const poolB = covenant.funded_pool_b_kas != null ? Number(covenant.funded_pool_b_kas)
      : (covenant.pool_no != null ? Number(covenant.pool_no) : null);
    const hasSides = Number.isFinite(poolA) && Number.isFinite(poolB) && (poolA + poolB) > 0;
    const pool = {
      total: locked,
      ...(hasSides ? { yes: poolA, no: poolB } : {}),
    };

    // Odds: the honest NET winner multiplier from current stakes, matching the canonical
    // Markets math (1 - f) + (1 - f - r) * (opposing pool / your pool), where f is the pool
    // fee and r the loser rebate. This is what a winner actually receives, NOT the gross
    // pool ratio and NOT a probability. Only when both sides carry real liquidity. If the
    // fee/rebate are unknown we fall back to the gross multiple, labeled so it is not read
    // as the payout.
    const feeF = covenant.fee_pct != null ? Number(covenant.fee_pct) / 100 : null;
    const rebateF = covenant.rebate_pct != null ? Number(covenant.rebate_pct) / 100 : null;
    const haveFees = Number.isFinite(feeF) && Number.isFinite(rebateF);
    const winMult = (your, opp) => {
      if (!(your > 0)) return 0;
      return haveFees ? (1 - feeF) + (1 - feeF - rebateF) * (opp / your) : (your + opp) / your;
    };
    const odds = hasSides
      ? { yes: winMult(poolA, poolB), no: winMult(poolB, poolA), basis: haveFees ? 'net-after-fee-rebate' : 'gross-before-fees' }
      : {};

    // Event clock + oracle disclosure. Times come only from a record that carries them
    // (a market anchor's kickoff / an absolute-timelock covenant); omitted otherwise so
    // the Countdown block prompts for a target instead of inventing one.
    const kickoff = covenant.kickoff_utc || covenant.kickoff || '';
    const settleAt = covenant.settle_at || covenant.settle_utc || covenant.resolved_at || '';
    const timelock = covenant.lock_daa != null ? covenant.lock_daa
      : (covenant.timelock_daa != null ? covenant.timelock_daa : '');

    const payload = {
      // The flag the read-only live blocks gate their skeletons on. Deliberately NOT set by
      // the 20s refresh poll: `live.loading && rows.length === 0` is the block's condition, so
      // re-arming it every poll would make a genuinely empty covenant flip out of its honest
      // empty state and back into skeletons forever.
      loading: actionsLoading,
      name: covenantDisplayTitle(covenant),
      // From the chain (live read, else the backend's verified balance), not from the archival flag.
      status: eventPageStatus,
      network: covenant.network || 'mainnet',
      amount_kaspa: locked,
      total_locked: typeof locked === 'number' ? locked.toLocaleString(undefined, { maximumFractionDigits: 8 }) + ' KAS' : locked,
      tx_count: actions.length,
      raffle: raffleLive || null,
      raffle_pending: !!raffleLive?.pending,
      raffle_filled: raffleLive ? String(raffleLive.filled) : (liveProfile?.kind === 'raffle_lucky' || liveProfile?.kind === 'raffle_ten' ? '0' : ''),
      raffle_tickets: raffleLive ? String(raffleLive.tickets) : (liveProfile?.kind === 'raffle_lucky' ? '50' : liveProfile?.kind === 'raffle_ten' ? '10' : ''),
      raffle_open: raffleLive ? String(raffleLive.open) : (liveProfile?.kind === 'raffle_lucky' ? '50' : liveProfile?.kind === 'raffle_ten' ? '10' : ''),
      raffle_yours: raffleLive?.yours?.length
        ? raffleLive.yours.map((n) => `#${n}`).join(', ')
        : (liveProfile?.kind === 'raffle_lucky' || liveProfile?.kind === 'raffle_ten' ? 'none' : ''),
      switch_heir: xonlyToAddress(liveProfile?.params?.heir),
      switch_lock_daa: liveProfile?.params?.lockDaa || '',
      lock_daa: liveProfile?.params?.lockDaa || csvBlocksFromCovenant(covenant, liveProfile) || '',
      fee_pct: covenant.fee_pct != null ? covenant.fee_pct : '',
      rebate_pct: covenant.rebate_pct != null ? covenant.rebate_pct : '',
      creator: TRUNC(covenant.creator_addr || covenant.address || '', 8),
      creator_addr: recordedDeployerAddr(covenant) || '',
      has_names_board: Array.isArray(covenant?.custom_ui_config?.puck_data?.content)
        && covenant.custom_ui_config.puck_data.content.some((block) => block?.type === 'NamesBoard'),
      daa_score: tipDaa || covenant.block_daa_score || 0,
      tip_daa: tipDaa || '',
      utxo_daa: utxoDaa || '',
      blocks_aged: liveProgress && Number.isFinite(liveProgress.aged) ? liveProgress.aged : '',
      blocks_remaining: liveProgress && Number.isFinite(liveProgress.remaining) ? liveProgress.remaining : '',
      csv_blocks: csvBlocksFromCovenant(covenant, liveProfile) || '',
      lock_elapsed: liveProgress ? liveProgress.elapsed : '',
      verified_tier: covenant.verified_tier || 'FREE',
      // Structured live data the premium blocks read off metadata.live.
      actions: acts,
      pool,
      odds,
      // Flat token mirrors so {{tokens}} bind in any text field. Per-side pool / odds
      // tokens resolve to '' (rendered hidden) when there is no real two-sided split.
      // odds_* are the same honest net multiplier as live.odds.
      pool_total: locked,
      pool_yes: hasSides ? poolA : '',
      pool_no: hasSides ? poolB : '',
      odds_yes: hasSides && poolA > 0 ? winMult(poolA, poolB).toFixed(2) : '',
      odds_no: hasSides && poolB > 0 ? winMult(poolB, poolA).toFixed(2) : '',
      // Event clock tokens for the Countdown block (real time or omitted).
      kickoff,
      settle_at: settleAt,
      timelock,
      // external resolver identity (BIP340 x-only key) + outcome commitments, when present.
      oracle_pubkey: oraclePubkey || '',
      commitment_a: covenant.h_a || '',
      commitment_b: covenant.h_b || '',
      // Server-derived enforcement reality, surfaced to the EnforcementBadge block as
      // a STATIC honesty label only (never a fund flow). Passed through verbatim so the
      // block never overclaims (on-chain / oracle / metadata).
      enforcement_reality: covenant.enforcement_reality || '',
      // THE SAME values the Studio preview supplies, so ReleaseCondition, DisclosurePanel,
      // TimelockProgress and VerifyIt render identically on the creator's canvas and on the
      // page a visitor loads. A block that reads full in the preview and empty here is the
      // preview-fidelity bug this file has already been bitten by twice.
      profile: releaseProfileForHolding(covenant, holdingAddress),
      tx_id: covenant.tx_id || '',
      redeem_kind: covenant.redeem_kind || '',
      opcodeKit: opcodeKit(covenant),
      disclosure: gradeDisclosure(covenant, creatorConfig(covenant)?.disclosure || {}),
      p2sh_address: holdingAddress || covenant.p2sh_address || covenant.address || '',
      // Studio tool blocks read this. Lock 0 is this covenant. The amount is the verified
      // reading only; an unverified coin shows an empty value, never the deploy-time figure.
      page_locks: pageLockRows(covenant, { amountKas: lockedIsVerified ? lockedKas : null, covenantId: covenant.covenant_id || '' }),
      device_locks: Array.isArray(covenant.locks)
        ? covenant.locks.slice(0, 8).map((lock) => ({
          name: String(lock?.name || 'Lock'),
          address: String(lock?.address || ''),
        })).filter((lock) => lock.address)
        : [],
      redeem_script_hex: covenant.redeem_script_hex || '',
      deployed_daa: covenant.block_daa_score || 0,
      event_lifecycle: eventProjection?.event_lifecycle || '',
      publication_section: eventProjection?.publication_section || '',
      deadline_daa: eventProjection?.deadline_daa ?? '',
      observed_daa: eventProjection?.observed_daa ?? '',
      ...(eventProjection ? { buy_actions_enabled: eventProjection.buy_actions_enabled === true } : {}),
    };
    return eventProjection ? overlayStatusOnStudioLive(payload, eventProjection) : payload;
  }, [covenant, actions, actionsLoading, oraclePubkey, lockedIsVerified, lockedKas, holdingAddress, eventPageStatus, eventProjection, tipDaa, utxoDaa, liveProgress, liveProfile, raffleLive]);

  const lockAudit = useMemo(() => auditCovenant({
    covenant,
    kit: liveData?.opcodeKit,
    emptyCoin: covenant?.current_balance_kas != null && Number(covenant.current_balance_kas) <= 0,
    indexedOnly: covenant?.interactive === false,
    raffle: raffleLive,
    pageText: `${covenant?.name || ''} ${covenant?.description || ''} ${covenant?.custom_ui_config?.description || ''}`,
  }), [covenant, liveData, raffleLive]);

  // Resolve Code terminal tokens once for this page document. Polls update liveData,
  // but feeding every new balance into srcDoc would reload the sandboxed iframe and
  // erase in-page game state. Custom code can use the SDK for live updates.
  const creatorHtmlSnapshot = useMemo(
    () => {
      const tx = String(covenant?.tx_id || '').split(':')[0].toLowerCase();
      if (tx === CHESS_EVENT_TX) return closedChessWebsiteHtml();
      const closedTicket = closedTicketSnapshot(tx);
      if (closedTicket) return closedTicket;
      const closedMaker = closedMakerSnapshot(covenant);
      if (closedMaker) return closedMaker;
      return creatorHtmlForLive(covenant?.custom_ui_html || '', liveData);
    },
    // The document changes only when the covenant or its published code changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [covenant?.tx_id, covenant?.custom_ui_html],
  );

  const deployUri = useMemo(
    () =>
      covenant
        // FAIL CLOSED: no indexed address, no payment URI, no QR. Never a fallback recipient.
        ? (paymentRecipientFor(covenant)
            ? buildUri(paymentRecipientFor(covenant), amount || '0', { scriptHash: covenant.script_hash })
            : null)
        : null,
    [covenant, amount, buildUri]
  );

  // Local in-flight flag for the EXECUTE action only. The button must NOT be gated on the
  // ambient `connecting` flag from useWallet (the kasflow auto-reconnect keeps it true when
  // no wallet is present), which left a public viewer's button stuck on "PROCESSING..."
  // forever. This is set true only while a user-initiated execute is actually running.
  const [executing, setExecuting] = useState(false);
  const [pools, setPools] = useState({ yes: null, no: null });
  const [, setLastBet] = useState('');
  const iframeRef = useRef(null);
  const installCreatorFrame = useCallback(
    (frame = iframeRef.current) => sendCreatorDocument(frame, creatorHtmlSnapshot),
    [creatorHtmlSnapshot],
  );
  const feedSubsRef = useRef([]);
  const poolsRef = useRef(pools);
  useEffect(() => { poolsRef.current = pools; }, [pools]);

  const pushPools = useCallback((next) => {
    const el = iframeRef.current;
    if (el && el.contentWindow) {
      el.contentWindow.postMessage({ type: 'COVENANT_POOL', yesKas: next.yes, noKas: next.no }, '*');
    }
  }, []);
  const bootFrame = useCallback(() => {
    const el = iframeRef.current;
    if (!el || !el.contentWindow || !covenant) return;
    el.contentWindow.postMessage({
      type: 'COVENANT_BOOT',
      txId: covenant.tx_id,
      p2sh: covenant.address || covenant.p2sh_address || '',
      address: address || '',
      tableId: searchParams.get('m') || '',
      armed: readArmedSwitch(),
    }, '*');
    pushPools(poolsRef.current);
  }, [covenant, address, searchParams, pushPools]);
  useEffect(() => { bootFrame(); }, [bootFrame]);
  useEffect(() => {
    const el = iframeRef.current;
    if (!el || !el.contentWindow) return;
    el.contentWindow.postMessage({
      type: 'COVENANT_LIVE',
      lockedKas,
      tipDaa,
      blocksAged: liveProgress && Number.isFinite(liveProgress.aged) ? liveProgress.aged : null,
      blocksRemaining: liveProgress && Number.isFinite(liveProgress.remaining) ? liveProgress.remaining : null,
      csvBlocks: csvBlocksFromCovenant(covenant, liveProfile),
      txCount: Array.isArray(actions) ? actions.length : 0,
      status: eventPageStatus,
    }, '*');
  }, [lockedKas, tipDaa, liveProgress, covenant, liveProfile, actions, eventPageStatus]);
  useEffect(() => {
    const onFrameMessage = (e) => {
      if (e.source !== iframeRef.current?.contentWindow) return;
      const d = e && e.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'CLIPBOARD_WRITE' && typeof d.text === 'string') {
        try { void navigator.clipboard?.writeText(d.text); } catch { /* host clipboard */ }
        return;
      }
      if (d.type === 'OPEN_LINK') {
        const href = String(d.href || '');
        if (href.startsWith('https://')) window.open(href, '_blank', 'noopener,noreferrer');
      }
    };
    window.addEventListener('message', onFrameMessage);
    return () => window.removeEventListener('message', onFrameMessage);
  }, []);

  const refreshPools = useCallback(async () => {
    if (!covenant) return;
    const addr = paymentRecipientFor(covenant);
    if (!addr) return;
    const balance = await fetchPoolKas(addr);
    const tx = String(covenant.tx_id || '').split(':')[0];
    const isNoLock = tx === FOMC_NO_TX || tx === ATH_NO_TX;
    const next = isNoLock ? { yes: null, no: balance } : { yes: balance, no: null };
    setPools(next);
    pushPools(next);
  }, [covenant, pushPools]);

  useEffect(() => {
    if (!covenant) return undefined;
    const initialPoolRead = setTimeout(refreshPools, 0);
    const t = setInterval(refreshPools, 4000);
    const pushPrice = (k) => {
      const el = iframeRef.current;
      if (el && el.contentWindow && k) {
        el.contentWindow.postMessage({ type: 'COVENANT_PRICE', ...k }, '*');
      }
    };
    const pickPath = (obj, path) => {
      if (!path) {
        if (obj && typeof obj === 'object') {
          if (obj.price != null) return obj.price;
          if (obj.round && obj.round.price != null) return obj.round.price;
        }
        return undefined;
      }
      let cur = obj;
      for (const part of String(path).split('.')) {
        if (cur == null) return undefined;
        cur = Array.isArray(cur) && /^\d+$/.test(part) ? cur[Number(part)] : cur[part];
      }
      return cur;
    };
    const eventSymbol = (tx) => {
      if (tx === FOMC_YES_TX || tx === FOMC_NO_TX) return 'BTC-USD';
      if (tx === ATH_YES_TX || tx === ATH_NO_TX) return 'KAS-USD';
      return '';
    };
    const fetchOneFeed = async (spec, lockedSymbol) => {
      if (!spec) return null;
      const url = String(spec.url || spec.feed || '');
      const kaspaRestUrl = /kaspa\.org\/info\/price/i.test(url);
      const symbol = resolveMarketSymbol({
        symbol: spec.symbol || lockedSymbol,
        strike: spec.strike,
        url: kaspaRestUrl ? url : '',
      }) || String(lockedSymbol || '').toUpperCase();
      if (!symbol) return null;
      if (lockedSymbol && symbol !== lockedSymbol) return null;
      const strike = Number(spec.strike);
      const source = String(spec.source || '').toLowerCase();
      const customHttps = url.startsWith('https://') && !kaspaRestUrl
        && (source === 'http' || source === 'custom');
      if (customHttps) {
        const r = await fetch(`/oracle-feed/?url=${encodeURIComponent(url)}&path=${encodeURIComponent(spec.path || spec.jsonPath || '')}`);
        if (!r.ok) return null;
        const d = await r.json();
        const price = Number(d.price != null ? d.price : pickPath(d.json, spec.path || spec.jsonPath));
        if (!Number.isFinite(price) || price <= 0) return null;
        return { symbol, price, source: url, strike, fresh: true };
      }
      try {
        const quote = await fetchStudioMarketQuote(symbol);
        quote.strike = Number.isFinite(strike) ? strike : (symbol.indexOf('KAS') >= 0 ? 0.2074 : 78000);
        return quote;
      } catch { /* no quote */ }
      return null;
    };
    const pullFeeds = async () => {
      const tx = String(covenant?.tx_id || '');
      const locked = eventSymbol(tx);
      const theme = covenant?.custom_ui_config?.theme || {};
      const fromTheme = theme.feed || theme.oracle || (theme.kaspa && (theme.kaspa.symbol || theme.kaspa.strike)
        ? { source: theme.kaspa.source || theme.feed?.source || '', symbol: theme.kaspa.symbol, strike: theme.kaspa.strike }
        : null);
      const specs = [...feedSubsRef.current];
      if (fromTheme) specs.push(fromTheme);
      if (locked === 'BTC-USD') specs.push({ symbol: 'BTC-USD', strike: 78000 });
      if (locked === 'KAS-USD') specs.push({ symbol: 'KAS-USD', strike: 0.2074 });
      const seen = new Set();
      let last = null;
      for (const spec of specs) {
        const key = `${spec.source || ''}|${spec.symbol || ''}|${spec.url || ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        try {
          const quote = await fetchOneFeed(spec, locked);
          if (quote && (!locked || quote.symbol === locked)) last = quote;
        } catch { /* next spec */ }
      }
      if (last) pushPrice(last);
    };
    pullFeeds();
    const pt = setInterval(pullFeeds, 8000);
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        refreshPools();
        pullFeeds();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onVis);
    return () => {
      clearTimeout(initialPoolRead);
      clearInterval(t);
      clearInterval(pt);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onVis);
    };
  }, [covenant, refreshPools]);

  const handleExecute = useCallback(async (amtOverride, outcome) => {
    if (!covenant) return;
    if (covenant.interactive === false || covenant.spendable === false || covenant.spent_tx_id) {
      toast.error('This covenant cannot accept a new deposit from this page. Review its on-chain status first.');
      return;
    }
    if (ticketDepositClosed(covenant)) {
      toast.error(depositClosedNote(covenant));
      return;
    }
    const overrideNum = Number(amtOverride);
    const amt = Number.isFinite(overrideNum) && overrideNum > 0 ? String(overrideNum) : amount;
    if (!amt || Number(amt) <= 0) {
      toast.error('Enter an amount to lock before executing.');
      return;
    }
    if (!address) {
      if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
        toast.error('Allow pop-ups so your wallet can open.');
        return;
      }
      if (typeof connect === 'function') {
        connect('CovexWeb').catch((error) => {
          toast.error(error?.message || 'The wallet did not open.');
        });
      }
      toast.info('Connect Covex Wallet, then press Add KAS again.');
      return;
    }
    // Owner rule t14u: a coin one key can move alone (key only, key plus time, key plus a
    // secret) never takes KAS from another wallet, whichever block asked for the deposit.
    if (creatorKeyDepositBlocked(covenant.redeem_script_hex, address)) {
      toast.error(CREATOR_KEY_DEPOSIT_NOTE);
      return;
    }
    // t14u: any kind whose script lets one key move the coins takes KAS only from the
    // creator's own wallet (lib/depositSafety.js). The bar, the panel, Studio blocks and
    // creator-code messages all end here.
    if (!othersMayAdd(covenant, address)) {
      toast.error(depositRefusal(covenant, address));
      return;
    }
    const tx = String(covenant?.tx_id || '').split(':')[0];
    if (tx === CHECKERS_TX) {
      toast.error('This record is a single-key lock. It does not open a checkers board, and this button does not open a table or send KAS.');
      return;
    }
    const wantNo = String(outcome || '').toLowerCase() === 'no';
    const target = indexedDepositTarget(covenant, outcome);
    if (!target) {
      toast.error('No independently indexed lock matches that deposit choice. Open the matching covenant record before sending KAS.');
      return;
    }
    // SUMMON THE WALLET WINDOW FROM THE CLICK, before the first await. The hosted Covex Wallet
    // approves in a separate window, and a browser only permits window.open/focus while the
    // user's activation is live; every await risks spending it, after which the approval card is
    // created in a window nobody can see and this surface hangs on a spinner. A no-op returning
    // true for extensions and dev mode, so only the hosted wallet is affected.
    if (address && typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
      toast.error('Your browser blocked the wallet window. Allow pop-ups for covex.studio, then try again.');
      return;
    }
    setExecuting(true);
    try {
      const res = await sendPayment(target.dest, amt, { scriptHash: target.scriptHash });
      if (res && res.success === false) {
        if (res.needsWallet) {
          toast.info('Approve the wallet popup, or pick a Kaspa wallet in the drawer.');
          window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'));
        } else {
          toast.error(`Transaction failed: ${res.error || 'wallet rejected the transaction'}`);
        }
      } else {
        toast.success(res?.txid ? `Transaction broadcast: ${String(res.txid).slice(0, 16)}...` : 'Transaction sent to your wallet for signing.');
        const side = wantNo ? 'no' : 'yes';
        const add = Number(amt) || 0;
        const next = {
          ...poolsRef.current,
          [side]: (Number(poolsRef.current[side]) || 0) + add,
        };
        setPools(next);
        pushPools(next);
        setLastBet(`+${add} KAS on ${wantNo ? 'NO' : 'YES'}`);
        window.setTimeout(refreshPools, 1500);
        window.setTimeout(refreshPools, 5000);
      }
    } catch (e) {
      toast.error(`Transaction failed: ${e?.message || 'unknown error'}`);
    } finally {
      setExecuting(false);
    }
  }, [covenant, amount, address, sendPayment, prepareWalletWindow, pushPools, refreshPools, connect]);

  // BRIDGE: creator-designed covenant UIs (the sandboxed iframe path AND the Puck
  // page path) signal intent by posting a message; they can NEVER move funds or set
  // a destination themselves. Two message types are accepted:
  //   COVENANT_EXECUTE                                  - legacy headline button.
  //   COVENANT_ACTION {action, outcome, amountKas}      - typed parameterized button.
  // Each intent is routed to the matching native control. Only an explicit deposit
  // with a positive amount can reach handleExecute, whose destination and scriptHash
  // come from the indexed covenant record, never from this payload. The iframe is sandboxed without
  // allow-same-origin so a message is all it can do; CSP frame-ancestors 'self'
  // blocks third-party framing. The amountKas is treated as a suggested DISPLAY
  // amount only and is range-checked before use.
  const replyToFrame = useCallback((payload) => {
    const el = iframeRef.current;
    if (el && el.contentWindow) el.contentWindow.postMessage(payload, '*');
  }, []);

  const handleStudioState = useCallback(async (d) => {
    const id = String(d.tableId || d.chess?.hostTx || covenant?.tx_id || '').replace(/[^0-9a-fA-F]/g, '');
    if (id.length !== 64) {
      replyToFrame({ type: 'COVENANT_STATE', reqId: d.reqId, ok: false, error: 'tableId must be a 64-hex deploy tx' });
      return;
    }
    try {
      if (d.type === 'COVENANT_STATE_GET') {
        const chess = await fetchChessTable(id);
        replyToFrame({ type: 'COVENANT_STATE', reqId: d.reqId, ok: true, chess });
        return;
      }
      const chess = await postChessTable(d.chess || d.data || d.state || {});
      replyToFrame({ type: 'COVENANT_STATE', reqId: d.reqId, ok: true, chess });
    } catch (e) {
      replyToFrame({ type: 'COVENANT_STATE', reqId: d.reqId, ok: false, error: e.message || String(e) });
    }
  }, [covenant?.tx_id, replyToFrame]);

  const handleStudioDeploy = useCallback(async (d, { fromPageClick = false } = {}) => {
    if (iframeDeployPaused(covenant, d)) {
      replyToFrame({ type: 'COVENANT_DEPLOYED', reqId: d.reqId, ok: false, error: WEBSITE_LOCK_PAUSE });
      replyToFrame({ type: 'COVENANT_NOTICE', message: WEBSITE_LOCK_PAUSE });
      return;
    }
    let amount;
    if (!address) {
      replyToFrame({ type: 'COVENANT_DEPLOYED', reqId: d.reqId, ok: false, error: 'Connect a Kaspa wallet.' });
      return;
    }
    if (!canSignCovenant) {
      replyToFrame({ type: 'COVENANT_DEPLOYED', reqId: d.reqId, ok: false, error: covenantSignReason || 'This wallet cannot sign covenants.' });
      return;
    }
    try { amount = fundingAmount(d.stakeKas, 100000000n); }
    catch (error) {
      replyToFrame({ type: 'COVENANT_DEPLOYED', reqId: d.reqId, ok: false, error: error.message });
      return;
    }
    const { stakeKas, stakeSompi } = amount;
    if (!fromPageClick && typeof hostedWalletNeedsClick === 'function' && hostedWalletNeedsClick()) {
      setWalletGate({ kind: 'deploy', request: d });
      replyToFrame({ type: 'COVENANT_DEPLOYED', reqId: d.reqId, ok: false, error: 'Click Open your wallet at the top of this page. The browser will not open it from a button inside the page.' });
      return;
    }
    try {
      if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
        throw new Error('Allow pop-ups for the wallet window.');
      }
      const redeem = d.redeem && typeof d.redeem === 'object' ? d.redeem : { kind: 'singlesig' };
      const intendedRedeemHex = intendedDeployRedeemHex(redeem, fundingKeyXonly(address));
      const prep = await prepareFunding(apiUrl('/covenant/p2sh/prepare-deploy'), { network: 'mainnet', deployer_addr: address, stake_kas: stakeKas, redeem });
      const intent = {
        signerXonly: prep.signer_xonly,
        intendedRedeemHex,
        deployerAddress: address,
        stakeSompi,
      };
      const signed = await requestDeploySignature(signCovenantDeploy, prep, intent);
      const sub = await submitPreparedDeploy(apiUrl('/covenant/p2sh/submit-deploy'), prep, intent, signed.signatures);
      if (localRecordUnsaved(sub)) throw new Error(unsavedRecordMessage(sub.deploy_tx_id));
      const armedTx = String(sub.deploy_tx_id || '').toLowerCase();
      const armedHex = String(sub.redeem_script_hex || prep.redeem_script_hex || '').toLowerCase();
      if (String(redeem.kind || '') === 'deadman' && /^[0-9a-f]{64}$/.test(armedTx) && /^[0-9a-f]+$/.test(armedHex)) {
        const armedRecord = { txId: armedTx, redeemHex: armedHex, kind: String(prep.redeem_kind || 'deadman'), heir: String(d.heir || ''), days: Number(d.days) || 7, p2sh: String(sub.p2sh_address || '') };
        armedSwitches.current.set(armedTx, armedRecord);
        writeArmedSwitch(armedRecord);
        replyToFrame({
          type: 'COVENANT_DEPLOYED',
          reqId: d.reqId,
          ok: true,
          hostTx: sub.deploy_tx_id,
          hostP2sh: sub.p2sh_address,
          redeemHex: sub.redeem_script_hex || prep.redeem_script_hex,
          stakeKas, stakeSompi,
          owner: address,
        });
        return armedRecord;
      }
      replyToFrame({
        type: 'COVENANT_DEPLOYED',
        reqId: d.reqId,
        ok: true,
        hostTx: sub.deploy_tx_id,
        hostP2sh: sub.p2sh_address,
        redeemHex: sub.redeem_script_hex || prep.redeem_script_hex,
        stakeKas, stakeSompi,
        owner: address,
      });
    } catch (e) {
      replyToFrame({ type: 'COVENANT_DEPLOYED', reqId: d.reqId, ok: false, error: e.message || String(e) });
    }
  }, [address, canSignCovenant, covenant, covenantSignReason, hostedWalletNeedsClick, prepareWalletWindow, signCovenantDeploy, replyToFrame]);

  // a generic covenant call from the creator's own UI. The frame names the
  // covenant, entry, values and outputs (pay, keep with new state, or spawn a new covenant); the
  // host builds it from the compiled code and the live coin, the wallet always pays the fee and
  // shows every output before it signs, the engine replays it, and only then is it sent.
  const handleStudioCall = useCallback(async (d, { fromPageClick = false } = {}) => {
    let req;
    try { req = readFrameCall(d); } catch (e) {
      replyToFrame({ type: 'COVENANT_CALLED', reqId: d.reqId, ok: false, stage: 'request', error: e.message || String(e) });
      return;
    }
    if (!address) {
      replyToFrame({ type: 'COVENANT_CALLED', reqId: d.reqId, ok: false, stage: 'wallet', error: 'Connect Covex Wallet first. It pays the network fee and shows the call before it signs.' });
      return;
    }
    if (!fromPageClick && typeof hostedWalletNeedsClick === 'function' && hostedWalletNeedsClick()) {
      setWalletGate({ kind: 'call', request: d });
      replyToFrame({ type: 'COVENANT_CALLED', reqId: d.reqId, ok: false, stage: 'gate', error: 'Click Open your wallet at the top of this page. The browser will not open it from a button inside the page.' });
      return;
    }
    if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
      replyToFrame({ type: 'COVENANT_CALLED', reqId: d.reqId, ok: false, stage: 'wallet', error: 'Allow pop-ups for the wallet window.' });
      return;
    }
    if (typeof signalWalletBusy === 'function') signalWalletBusy();
    try {
      const out = await runFrameCall(req, {
        wallet: { address, signTransactionInputs },
        xonly: frameXonlyOf(address),
        compile: compileFrameSource,
        game: covenant?.name || 'Covenant call',
        onStage: (stage) => replyToFrame({ type: 'COVENANT_CALL_STAGE', reqId: d.reqId, stage }),
      });
      replyToFrame({ type: 'COVENANT_CALLED', reqId: d.reqId, ...out });
    } finally {
      if (typeof clearWalletBusy === 'function') clearWalletBusy();
    }
  }, [address, covenant?.name, clearWalletBusy, hostedWalletNeedsClick, prepareWalletWindow, replyToFrame, signTransactionInputs, signalWalletBusy]);

  const handleStudioCoin = useCallback(async (d) => {
    try {
      const coin = await readFrameCoin(d);
      replyToFrame({ type: 'COVENANT_COIN', reqId: d.reqId, ok: true, coin });
    } catch (e) {
      replyToFrame({ type: 'COVENANT_COIN', reqId: d.reqId, ok: false, error: e.message || String(e) });
    }
  }, [replyToFrame]);

  const handleStudioSend = useCallback(async (d, { fromPageClick = false } = {}) => {
    if (String(covenant?.tx_id || '').split(':')[0].toLowerCase() === CHESS_EVENT_TX) {
      replyToFrame({ type: 'COVENANT_SENT', reqId: d.reqId, ok: false, error: WEBSITE_LOCK_PAUSE });
      return;
    }
    const to = String(d.to || '');
    if (!address || typeof sendKaspa !== 'function') {
      replyToFrame({ type: 'COVENANT_SENT', reqId: d.reqId, ok: false, error: 'Wallet cannot send KAS.' });
      return;
    }
    const review = creatorTransferReview(to, d.amountKas, paymentRecipientFor(covenant));
    if (!review) {
      replyToFrame({ type: 'COVENANT_SENT', reqId: d.reqId, ok: false, error: 'Need a valid mainnet Kaspa address and a positive amount.' });
      return;
    }
    if (!fromPageClick && typeof hostedWalletNeedsClick === 'function' && hostedWalletNeedsClick()) {
      setWalletGate({ kind: 'send', request: d });
      replyToFrame({ type: 'COVENANT_SENT', reqId: d.reqId, ok: false, error: 'Click Open your wallet at the top of this page. The browser will not open it from a button inside the page.' });
      return;
    }
    // The request comes from creator code in an opaque iframe. The parent shows a
    // native confirmation with the exact recipient before opening any wallet.
    if (typeof window.confirm !== 'function' || !window.confirm(review.message)) {
      replyToFrame({ type: 'COVENANT_SENT', reqId: d.reqId, ok: false, error: 'Transfer was not approved by the visitor.' });
      return;
    }
    try {
      if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
        throw new Error('Wallet window was blocked. Allow pop-ups and try again.');
      }
      await sendKaspa(to, review.sompi);
      replyToFrame({ type: 'COVENANT_SENT', reqId: d.reqId, ok: true });
    } catch (e) {
      replyToFrame({ type: 'COVENANT_SENT', reqId: d.reqId, ok: false, error: e.message || String(e) });
    }
  }, [address, covenant, hostedWalletNeedsClick, sendKaspa, prepareWalletWindow, replyToFrame]);

  const handleStudioNames = useCallback(async (d) => {
    const op = String(d?.op || 'lookup');
    const name = String(d?.name || '');
    const creatorAddress = recordedDeployerAddr(covenant);
    if (op === 'lookup' || op === 'quote' || op === 'status') {
      const result = await readStudioNameSafe(name, {
        creatorAddress,
        quote: op !== 'status',
      });
      replyToFrame({
        type: 'COVENANT_NAMES',
        reqId: d.reqId,
        ok: Boolean(result?.ok),
        ...result,
      });
      return;
    }
    if (op === 'directory') {
      try {
        const result = await readStudioDirectory();
        replyToFrame({ type: 'COVENANT_NAMES', reqId: d.reqId, ...result });
      } catch (error) {
        replyToFrame({
          type: 'COVENANT_NAMES',
          reqId: d.reqId,
          ok: false,
          error: error?.message || String(error),
        });
      }
      return;
    }
    if (op === 'prices') {
      replyToFrame({
        type: 'COVENANT_NAMES',
        reqId: d.reqId,
        ...studioPriceTable(creatorAddress),
      });
      return;
    }
    setNamesIntent({
      op,
      name,
      to: d.to,
      records: d.records,
    });
    replyToFrame({
      type: 'COVENANT_NAMES',
      reqId: d.reqId,
      ok: false,
      pending: true,
      error: 'Inscribe on this page. The button inside the frame cannot open your wallet.',
    });
  }, [covenant, replyToFrame]);

  const handleStudioSpend = useCallback(async (d, { fromPageClick = false } = {}) => {
    if (String(covenant?.tx_id || '').split(':')[0].toLowerCase() === CHESS_EVENT_TX) {
      replyToFrame({ type: 'COVENANT_SPENT', reqId: d.reqId, ok: false, error: 'Winner payout stays closed because the script cannot pay the winner from that coin.' });
      return;
    }
    const recoverTo = iframeSpendRecoveryUrl(covenant, d);
    if (recoverTo && !fromPageClick) {
      replyToFrame({ type: 'COVENANT_SPENT', reqId: d.reqId, ok: false, error: WEBSITE_SPEND_NOTE });
      replyToFrame({ type: 'COVENANT_NOTICE', message: WEBSITE_SPEND_NOTE });
      navigate(recoverTo);
      return;
    }
    if (!fromPageClick) {
      setWalletGate({ kind: 'spend', request: d });
      replyToFrame({ type: 'COVENANT_SPENT', reqId: d.reqId, ok: false, error: 'Use the wallet button at the top of this page to review the spend.' });
      return;
    }
    const dest = String(d.destination || '');
    const live = liveLockFromConfig(covenant?.custom_ui_config);
    const followTx = String(liveFollow?.tx_id || '').split(':')[0].toLowerCase();
    const pageTarget = studioSpendTarget(covenant, d.deployTxId, followTx ? [followTx] : []);
    const requestedTx = pagePoint(d.deployTxId)?.txid;
    const armed = !pageTarget && armedSwitches.current.get(requestedTx);
    const suppliedRedeem = String(d.redeemHex || '').toLowerCase();
    const deployTxId = pageTarget || (armed && suppliedRedeem === armed.redeemHex ? requestedTx : null);
    let request;
    let walletOpened = false;
    try {
      if (!address || !address.startsWith('kaspa:') || typeof signCovenantSpend !== 'function' || !canSignCovenant) {
        throw new Error('Connect a Kaspa mainnet wallet that can sign the selected lock.');
      }
      if (!/^kaspa:[a-z0-9]{40,120}$/.test(dest) || !deployTxId) {
        throw new Error('Spend source must match this indexed covenant and have a valid destination.');
      }
      request = spendReview.begin(address);
      setSpendBusy(true);
      const checkCurrent = () => {
        request.requireCurrent();
        if (network !== 'mainnet' || appNetwork !== 'mainnet' || networkMismatch || getCurrentNetwork() !== 'mainnet') {
          throw new Error('The wallet and covenant must both use Kaspa mainnet. Check the network and review again.');
        }
      };
      checkCurrent();
      const routePoint = pagePoint(id);
      const recordedPoint = pointOfLock(covenant);
      if (routePoint && (recordedPoint?.txid !== routePoint.txid ||
          (String(id).includes(':') && recordedPoint.index !== routePoint.index))) {
        throw new Error('The requested event and its indexed output disagree. Verify the event before continuing.');
      }
      const signerXonly = fundingKeyXonly(address);
      const source = pageSourceFor({
        txid: deployTxId, reference: d.deployTxId, page: covenant, linked: live.lock,
        followed: liveFollow, armed, suppliedRedeem, signerXonly, branch: d.branch,
      });
      const renewal = reviewRenewal(d, source, signerXonly);
      const openWallet = () => {
        checkCurrent();
        if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
          throw new Error('Wallet window was blocked. Allow pop-ups and try again.');
        }
        walletOpened = true;
        if (typeof signalWalletBusy === 'function') signalWalletBusy();
      };
      const readCoins = async () => {
        checkCurrent();
        const rows = await boundedPageRead(
          signal => fetchAddressUtxos(source.address, 'mainnet', signal, { fallback: false }),
          request.signal,
        );
        checkCurrent();
        return verifiedPageCoins(rows, source.address);
      };
      const checkDeadline = async () => {
        if (source.kind !== 'deadman' || (!renewal && d.branch !== 'heir')) return;
        const reading = await fetchNowDaa('mainnet', { requireIdentity: true, signal: request.signal });
        checkCurrent();
        if (renewal && daaReached(reading, renewal.lockDaa) !== false) {
          throw new Error('The new switch needs a deadline after the current Kaspa score. Check the chain and restart.');
        }
        if (d.branch === 'heir' && daaReached(reading, source.program.params.lockDaa) !== true) {
          throw new Error('Wait for a live chain reading at or after this switch’s heir deadline.');
        }
      };
      setSpendStatus('Checking the recorded output on Kaspa…');
      const liveUtxos = await readCoins();
      const recorded = pickSpendOutpoint(liveUtxos, deployTxId, source.index);
      if (!liveUtxos.length) throw new Error(describeMissingP2shUtxo(liveUtxos, deployTxId, source.index));
      const selected = recorded && liveUtxos.length === 1 ? liveUtxos[0]
        : await askPageCoin({ source, coins: liveUtxos }, request.signal);
      const original = samePoint(source, selected);
      if (original && source.amountSompi !== undefined && source.amountSompi !== selected.amountSompi) {
        throw new Error('The recorded amount differs from this Kaspa output. Verify the current payment.');
      }
      checkCurrent();
      await checkDeadline();
      checkCurrent();
      setSpendStatus('Checking the recipient, amount and network fee…');
      const prep = await prepareWalletSpend(apiUrl('/covenant/p2sh/prepare-spend'), {
        network: 'mainnet', deploy_tx_id: selected.txid, destination_addr: dest,
        redeem_script_hex: source.redeemHex, redeem_kind: source.redeemKind,
        branch: d.branch || undefined, outpoint_index: selected.index,
      }, request);
      checkCurrent();
      if (!prep.success) {
        if (/UTXO not found/i.test(prep.error || '')) throw new Error(describeMissingP2shUtxo(liveUtxos, selected.txid, selected.index));
        throw new Error(prep.error || 'This output cannot be prepared. Refresh the lock and review again.');
      }
      if (prep.split || prep.spend_plan?.split_destination_addr) throw new Error('This spend has multiple recipients. Use Recover to review every output.');
      const review = creatorSpendReview(prep.spend_plan, {
        tx_id: selected.txid, outpoint_index: selected.index, redeem_script_hex: source.redeemHex,
        checkedAmountSompi: selected.amountSompi,
      }, selected.txid, dest);
      if (!review) throw new Error('Prepared spend does not match the selected output and recipient. Refusing to sign.');
      const intent = { transactionId: selected.txid, index: selected.index, amountSompi: selected.amountSompi,
        lockAddress: source.address, intendedDest: dest, signerXonly, networkId: 'mainnet',
        kind: source.kind, branch: d.branch, redeemHex: source.redeemHex };
      const reviewed = reviewWalletSpend(prep, intent);
      const { lockWitness } = await import('../lib/lockSpend.js');
      checkCurrent();
      if (d.preimageHex && !spendNeedsPreimage(source.kind, d.branch)) throw new Error('Remove the secret for this branch.');
      const witness = lockWitness(prep, intent, d.preimageHex);
      const extra = [
        !original && `This is another payment. The page recorded ${source.txid}:${source.index}.`,
        renewal && `The new switch locks the payment again. Heir after DAA ${renewal.lockDaa}: ${xonlyToAddress(renewal.heir)}`,
        witness.preimage_hex && 'This spend will reveal the secret on Kaspa.',
      ].filter(Boolean).join('\n');
      setSpendStatus('Review the selected payment before opening your wallet.');
      await askPageCoin({ source, review, extra, openWallet }, request.signal);
      recheckPageCoin(await readCoins(), selected);
      await checkDeadline();
      checkCurrent();
      setSpendStatus('Approve this spend in your wallet.');
      const signed = await signCovenantSpend(prep.spend_plan, {
        intendedDest: dest, signerXonly, signal: request.signal,
      });
      checkCurrent();
      setSpendStatus('Rechecking the signed payment before submission…');
      recheckPageCoin(await readCoins(), selected);
      await checkDeadline();
      checkCurrent();
      const sub = await postSubmitSigned(apiUrl('/covenant/p2sh/submit-signed'), {
        session_id: prep.session_id,
        signature_hex: signed.signatures?.[0]?.signature_hex,
        signatures: withSignerXonly(signed.signatures, signerXonly),
        ...witness,
        proof_hex: source.kind === 'zk_market_escrow' && d.branch !== 'refund' ? d.proofHex : undefined,
      }, { prep, intent, reviewed, ...request, requireCurrent: checkCurrent });
      const spentId = sub.spend_tx_id;
      if (renewal) {
        const renewed = { txId: spentId, redeemHex: d.nextRedeemHex, kind: d.nextKind, p2sh: dest,
          heir: xonlyToAddress(renewal.heir), lockDaa: renewal.lockDaa };
        armedSwitches.current.delete(selected.txid);
        armedSwitches.current.set(spentId, renewed);
        writeArmedSwitch(renewed);
        if (!request.signal.aborted) setPageUpdate(pageLockChange(id, address, liveLockRecord({
          txId: spentId, address: dest, redeemHex: renewed.redeemHex, redeemKind: renewed.kind,
        })));
      }
      const saved = !localRecordUnsaved(sub);
      const message = saved ? 'Spend submitted. Awaiting confirmation of ' + spentId + '.' : unsavedRecordMessage(spentId);
      if (!request.signal.aborted) {
        replyToFrame({ type: 'COVENANT_SPENT', reqId: d.reqId, ok: true, txid: spentId, local_record: sub.local_record });
        setSpendStatus(message);
        setSpendSheet(null);
      }
      toast.info(message);
    } catch (e) {
      if (walletOpened && typeof clearWalletBusy === 'function') clearWalletBusy();
      if (request?.signal.aborted) setSpendStatus('');
      const message = e?.message || 'The payment could not be verified. Refresh the lock before retrying.';
      if (!request?.signal.aborted) {
        replyToFrame({ type: 'COVENANT_SPENT', reqId: d.reqId, ok: false, error: message });
        setSpendStatus('');
        setSpendError(message);
      }
      if (e?.outcomeUnknown || !request?.signal.aborted) toast.error(message);
    } finally {
      if (request) {
        request.finish();
        setSpendBusy(false);
      }
    }
  }, [spendReview, address, covenant, clearWalletBusy, liveFollow, navigate, signCovenantSpend, prepareWalletWindow,
    replyToFrame, signalWalletBusy, askPageCoin, appNetwork, network, networkMismatch, canSignCovenant, id]);

  const openOnPageSpend = useCallback(async (action, { fromPageClick = true } = {}) => {
    if (!spendLock?.redeem_script_hex || !spendKind) {
      toast.error('No redeem script is recorded for this lock. Use the recovery kit if you have the script.');
      setRecoveryOpen(true);
      return;
    }
    const act = typeof action === 'string' ? action : '';
    setSpendError('');
    setSpendStatus('');
    setSpendSheet({ action: act });
    window.requestAnimationFrame(() => document.getElementById('on-page-spend')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
    if (!fromPageClick) {
      toast.info('Press Sign on this page. That click opens your wallet.');
      return;
    }
    const branch = prepareSpendBranch(spendKind, act);
    if (spendNeedsPreimage(spendKind, branch)) {
      setSpendStatus('Enter the secret, then press Review in your wallet.');
      return;
    }
    if (!address) {
      if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
        toast.error('Allow pop-ups so your wallet can open.');
        return;
      }
      try {
        const result = await connect('CovexWeb');
        if (result?.success === false || !result?.address) throw new Error(result?.error || 'Connect Covex Wallet, then press the same button.');
        setSpendStatus('Wallet connected. Review the recipient and press the action again.');
      } catch (error) { setSpendError(error.message); }
      return;
    }
    await handleStudioSpend({
      destination: address, deployTxId: spendTxId, branch,
    }, { fromPageClick: true });
  }, [address, connect, handleStudioSpend, prepareWalletWindow, spendTxId, spendKind, spendLock]);

  const submitSpendFromSheet = useCallback(async (payload) => {
    setSpendError('');
    setSpendBusy(true);
    try {
      const payer = await payerFromClick({
        address,
        canSignCovenant,
        covenantSignReason,
        prepareWalletWindow: address ? undefined : prepareWalletWindow,
        signalWalletBusy: address ? undefined : signalWalletBusy,
        clearWalletBusy,
        connect,
        action: 'sign this spend',
      });
      if (!address) {
        clearWalletBusy?.();
        setSpendStatus('Wallet connected. Check the recipient and press the action again.');
        return;
      }
      await handleStudioSpend({
        destination: (payload.destination || payer || '').trim() || payer,
        deployTxId: spendTxId,
        branch: payload.branch || prepareSpendBranch(spendKind, payload.action),
        preimageHex: payload.preimageHex,
      }, { fromPageClick: true });
    } catch (error) {
      if (typeof clearWalletBusy === 'function') clearWalletBusy();
      const message = error?.message || 'The spend did not start.';
      setSpendError(message);
      toast.error(message);
    } finally {
      setSpendBusy(false);
    }
  }, [
    address, canSignCovenant, clearWalletBusy, connect, spendKind, covenantSignReason,
    handleStudioSpend, prepareWalletWindow, signalWalletBusy, spendTxId,
  ]);

  useEffect(() => {
    if (loading) return undefined;
    setHostedSite(covenantHasCustomSurface(covenant));
    setPageChrome?.(!covenant);
    return () => { resetHostedSite(); setPageChrome?.(false); };
  }, [loading, covenant, setHostedSite, resetHostedSite, setPageChrome]);

  useEffect(() => {
    if (loading || !covenant) {
      setSiteDetails(null);
      return undefined;
    }
    const custom = covenantHasCustomSurface(covenant);
    setSiteDetails({
      open: custom ? terminalOpen : detailsOpen,
      onShare: () => setShareOpen(true),
      onOpen: () => {
        if (custom) {
          setTerminalOpen((value) => !value);
          return;
        }
        setDetailsOpen(true);
        window.setTimeout(() => {
          const el = document.getElementById('covenant-terminal');
          if (!el) return;
          const sticky = 76 + 56 + 12;
          const top = window.scrollY + el.getBoundingClientRect().top - sticky;
          window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
        }, 80);
      },
    });
    return () => setSiteDetails(null);
  }, [loading, covenant, detailsOpen, terminalOpen, setSiteDetails]);

  const handleRaffleTicketBuy = useCallback(async () => {
    const kind = liveProfile?.kind;
    if (kind !== 'raffle_lucky' && kind !== 'raffle_ten') return;
    try {
      const payer = await payerFromClick({
        address,
        canSignCovenant,
        covenantSignReason,
        prepareWalletWindow,
        signalWalletBusy,
        clearWalletBusy,
        connect,
        action: 'buy a ticket',
      });
      toast.info('Approve the ticket in your wallet.');
      const origin = String(id || '').split(':')[0];
      const result = await buyPublishedRaffleTicket({
        kind,
        publishedKit: publishedRaffleKit(covenant?.custom_ui_config),
        originRedeemHex: covenant?.redeem_script_hex,
        originTxId: origin,
        originAddress: covenant?.address,
        payerAddress: payer,
        fetchUtxos: (addr) => fetchAddressUtxos(addr, 'mainnet'),
        fetchTxs: (addr) => fetchAddressTransactions(addr, 'mainnet'),
        fetchTx: (txId) => fetchTransaction(txId, 'mainnet'),
        signTransactionInputs,
        broadcastTransaction,
      });
      toast.info(`Ticket accepted by the node. Confirmation pending for ${String(result.id).slice(0, 12)}.`);
    } catch (error) {
      if (typeof clearWalletBusy === 'function') clearWalletBusy();
      toast.error(error?.message || 'The ticket was not bought.');
    }
  }, [
    address, canSignCovenant, clearWalletBusy, connect, covenant, covenantSignReason, id,
    liveProfile, prepareWalletWindow, signalWalletBusy, signTransactionInputs,
  ]);

  const handleSwitchBoard = useCallback(async () => {
    if (liveProfile?.kind !== 'deadman') return;
    let request;
    try {
      const form = readSwitchBoard();
      if (!['arm', 'owner', 'heir', 'renew'].includes(form.act)) throw new Error('Choose a switch action.');
      const arming = form.act === 'arm';
      const payer = await payerFromClick({
        address, canSignCovenant, covenantSignReason,
        prepareWalletWindow: arming || !address ? prepareWalletWindow : undefined,
        signalWalletBusy: arming || !address ? signalWalletBusy : undefined,
        clearWalletBusy, connect, action: 'review this switch',
      });
      if (!address) {
        clearWalletBusy?.();
        toast.info('Wallet connected. Check the switch and press the action again.');
        return;
      }
      if (!payer.startsWith('kaspa:') || network !== 'mainnet' || networkMismatch ||
          appNetwork !== 'mainnet' || getCurrentNetwork() !== 'mainnet') {
        throw new Error('Connect the Kaspa mainnet wallet for this switch.');
      }
      const requestSpend = data => handleStudioSpend(data, { fromPageClick: true });
      if (form.act === 'owner' || form.act === 'heir') {
        await spendSwitchFromBoard({ payer, branch: form.act, pageTx: spendTxId, requestSpend });
        return;
      }
      request = spendReview.begin(payer);
      const reading = await fetchNowDaa('mainnet', { requireIdentity: true, signal: request.signal });
      request.requireCurrent();
      if (reading.state !== 'live') throw new Error(reading.reason || 'Check the chain before continuing.');
      const tipDaa = reading.nowDaa;
      if (form.act === 'renew') {
        // Transfer this user's action to the same exact-coin review as
        // every other page spend, without carrying an approval across.
        request.finish();
        await renewSwitchFromBoard({ payer, form, tipDaa, pageTx: spendTxId, requestSpend });
        return;
      }
      toast.info('Approve the arm in your wallet.');
      const armed = await armSwitchFromBoard({
        payer, form, tipDaa, signCovenantDeploy, request,
      });
      if (!request.signal.aborted) setPageUpdate(pageLockChange(id, payer, liveLockRecord({
        txId: armed.txId, address: armed.p2sh, redeemHex: armed.redeemHex, redeemKind: armed.kind,
      })));
      toast.info(`Switch funding submitted. Awaiting confirmation of ${armed.txId}.`);
    } catch (error) {
      if (typeof clearWalletBusy === 'function') clearWalletBusy();
      toast.error(error?.message || 'The switch did not move.');
    } finally { request?.finish(); }
  }, [
    address, canSignCovenant, clearWalletBusy, connect, covenantSignReason, id, liveProfile,
    prepareWalletWindow, signalWalletBusy, signCovenantDeploy, spendTxId, spendReview, handleStudioSpend,
    appNetwork, network, networkMismatch,
  ]);

  const routeCovenantIntent = useCallback((action, amountKas, outcome, { fromPageClick = false } = {}) => {
    const resolved = resolvePageButton({ kind: covenant?.redeem_kind, action, outcome });
    const route = creatorActionRoute(resolved);
    if (route === 'script') {
      if (!covenant?.redeem_script_hex) {
        toast.error('No redeem script is recorded for this covenant.');
        return;
      }
      setScriptWitnessOpen(true);
      return;
    }
    if (route === 'unsupported') {
      toast.error('This button has no supported covenant action.');
      return;
    }
    if (route === 'recover') {
      if (isLocallySignableRedeem(covenant?.redeem_kind) && covenant?.redeem_script_hex) {
        openOnPageSpend(resolved, { fromPageClick });
        return;
      }
      if (covenantHasCustomSurface(covenant) && covenant?.redeem_script_hex) {
        openOnPageSpend(resolved, { fromPageClick });
        return;
      }
      if (!covenant?.redeem_script_hex || !covenant?.redeem_kind) {
        toast.error('No redeem script is recorded for this covenant. Use the recovery kit if you have the script.');
        setRecoveryOpen(true);
        return;
      }
      const target = recoveryIntentUrl(id, { kind: covenant.redeem_kind, branch: resolved });
      if (resolved === 'refund' && !target) {
        toast.error('This covenant has no supported refund branch.');
        return;
      }
      navigate(target || `/recover?id=${encodeURIComponent(id)}`);
      return;
    }
    if (route === 'interact') {
      if (liveProfile?.kind === 'raffle_ten' || liveProfile?.kind === 'raffle_lucky') {
        void handleRaffleTicketBuy();
        return;
      }
      if (liveProfile?.kind === 'deadman') {
        void handleSwitchBoard();
        return;
      }
      const note = websiteActionNotice(action);
      if (note) {
        replyToFrame({ type: 'COVENANT_NOTICE', message: note });
        toast.info(note);
      }
      setTerminalOpen(true);
      setActiveTab('interact');
      window.requestAnimationFrame(() => document.getElementById('covenant-interact-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      return;
    }
    const amt = Number(amountKas);
    const hasSuggestedAmount = amountKas != null && Number.isFinite(amt) && amt > 0;
    if (hasSuggestedAmount) setAmount(String(amt));
    if (route === 'deposit' && hasSuggestedAmount) {
      if (fromPageClick) {
        if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
          setWalletGate({ kind: 'deposit', request: { amt, outcome } });
          toast.info('Allow pop-ups, then click Open your wallet at the top of this page.');
          return;
        }
        handleExecute(amt, outcome);
        return;
      }
      if (typeof hostedWalletNeedsClick === 'function' && hostedWalletNeedsClick()) {
        setWalletGate({ kind: 'deposit', request: { amt, outcome } });
        toast.info('Click Open your wallet at the top of this page. The browser will not open it from a button inside the page.');
        return;
      }
      handleExecute(amt, outcome);
      return;
    }
    if (liveProfile?.kind === 'raffle_ten' || liveProfile?.kind === 'raffle_lucky') {
      void handleRaffleTicketBuy();
      return;
    }
    if (liveProfile?.kind === 'deadman') {
      void handleSwitchBoard();
      return;
    }
    setDetailsOpen(true);
    setActiveTab('interact');
    window.requestAnimationFrame(() => document.getElementById('covenant-interact-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }, [covenant, handleExecute, handleRaffleTicketBuy, handleSwitchBoard, hostedWalletNeedsClick, id, liveProfile, navigate, openOnPageSpend, prepareWalletWindow, replyToFrame]);

  useEffect(() => {
    const onMsg = (e) => {
      const d = e?.data;
      if (!d || typeof d !== 'object') return;
      if (!trustedCreatorMessage(e, {
        frameWindow: iframeRef.current?.contentWindow,
        pageWindow: window,
        pageOrigin: window.location.origin,
        allowPageActions: covenant?.custom_ui_config?.surface !== 'code'
          && (covenant?.custom_ui_config?.puck_data?.content?.length > 0),
      })) return;
      if (d.type === 'COVEX_CREATOR_RUNNER_READY') {
        installCreatorFrame();
      } else if (d.type === 'COVEX_CREATOR_READY') {
        bootFrame();
      } else if (d.type === 'COVENANT_EXECUTE') {
        routeCovenantIntent('interact', null);
      } else if (d.type === 'COVENANT_ACTION') {
        const action = typeof d.action === 'string' ? d.action : 'interact';
        routeCovenantIntent(action, d.amountKas, d.outcome);
      } else if (d.type === 'COVENANT_NAV') {
        const href = String(d.href || '');
        const path = href.replace(/^https:\/\/covex\.studio/i, '');
        if (path.startsWith('/') && !path.startsWith('//')) navigate(path);
      } else if (d.type === 'COVENANT_STATE_GET' || d.type === 'COVENANT_STATE_SET') {
        handleStudioState(d);
      } else if (d.type === 'COVENANT_DEPLOY') {
        handleStudioDeploy(d);
      } else if (d.type === 'COVENANT_SEND') {
        handleStudioSend(d);
      } else if (d.type === 'COVENANT_SPEND') {
        handleStudioSpend(d);
      } else if (d.type === 'COVENANT_CALL') {
        handleStudioCall(d);
      } else if (d.type === 'COVENANT_COIN_GET') {
        handleStudioCoin(d);
      } else if (d.type === 'COVENANT_NAMES') {
        handleStudioNames(d);
      } else if (d.type === 'COVENANT_FEED_SUBSCRIBE') {
        const spec = {
          source: d.source,
          symbol: d.symbol,
          url: d.url,
          path: d.path || d.jsonPath,
          strike: d.strike,
        };
        const key = JSON.stringify(spec);
        if (!feedSubsRef.current.some((s) => JSON.stringify(s) === key)) {
          feedSubsRef.current = [...feedSubsRef.current, spec];
        }
        const tx = String(covenant?.tx_id || '');
        const locked = (tx === FOMC_YES_TX || tx === FOMC_NO_TX) ? 'BTC-USD'
          : (tx === ATH_YES_TX || tx === ATH_NO_TX) ? 'KAS-USD' : '';
        const url = String(spec.url || '');
        const symbol = resolveMarketSymbol({
          symbol: spec.symbol || locked,
          strike: spec.strike,
          url: /kaspa\.org\/info\/price/i.test(url) ? url : '',
        }) || locked;
        if (!symbol || (locked && symbol !== locked)) return;
        const push = (k) => {
          if (!k || (locked && k.symbol && k.symbol !== locked)) return;
          replyToFrame({ type: 'COVENANT_PRICE', ...k, symbol, strike: spec.strike });
        };
        fetchStudioMarketQuote(symbol)
          .then((quote) => push(quote))
          .catch(() => {});
      } else if (d.type === 'COVENANT_FEED_GET') {
        (async () => {
          try {
            const r = await fetch(`/oracle-feed/?url=${encodeURIComponent(String(d.url || ''))}&path=${encodeURIComponent(String(d.path || d.jsonPath || ''))}`);
            const body = await r.json();
            replyToFrame({ type: 'COVENANT_FEED', reqId: d.reqId, ok: r.ok && body.success !== false, ...body });
          } catch (e) {
            replyToFrame({ type: 'COVENANT_FEED', reqId: d.reqId, ok: false, error: e.message || String(e) });
          }
        })();
      } else if (d.type === 'COVENANT_POOL_READY') {
        pushPools(poolsRef.current);
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [covenant, routeCovenantIntent, pushPools, navigate, handleStudioState, handleStudioDeploy, handleStudioSend, handleStudioSpend, handleStudioCall, handleStudioCoin, handleStudioNames, replyToFrame, installCreatorFrame, bootFrame]);

  useEffect(() => {
    const onAction = (event) => {
      const allow = covenant?.custom_ui_config?.surface !== 'code'
        && (covenant?.custom_ui_config?.puck_data?.content?.length > 0);
      if (!allow) return;
      const detail = event.detail;
      if (!detail || detail.type !== 'COVENANT_ACTION') return;
      event.preventDefault();
      const action = typeof detail.action === 'string' ? detail.action : 'interact';
      routeCovenantIntent(action, detail.amountKas, detail.outcome, { fromPageClick: true });
    };
    window.addEventListener(COVENANT_ACTION_EVENT, onAction);
    return () => window.removeEventListener(COVENANT_ACTION_EVENT, onAction);
  }, [covenant, routeCovenantIntent]);

  // React to loaded covenant (custom UI presence) and isCreator for correct default tab
  useEffect(() => {
    if (!covenant) return;
    const tabParam = searchParams.get('tab');
    const playParam = searchParams.get('play');
    if (tabParam === 'fix' && isCreator) {
      navigate(`/covenant/${encodeURIComponent(id)}/studio`, { replace: true });
      return;
    }
    if ((tabParam === 'terminal' || playParam) && isCreator) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional state sync/reset inside this effect (data-fetch loading reset, dependency-change reset, or external-event handler); React Compiler perf advisory, not a render-loop bug; tests cover the behavior
      setActiveTab('terminal');
    } else if (covenant.custom_ui_html && covenant.custom_ui_html.length > 10) {
      setActiveTab('interact');
    } else {
      setActiveTab('interact');
    }
  }, [covenant, id, isCreator, navigate, searchParams]);

  // Every state of this route is the visitor view, so the builder chrome stays
  // suppressed while the page loads and while it reports a missing covenant too.
  if (loading) {
    return (
      <>
        <style>{BUILDER_RAIL_HIDE_CSS}</style>
        <CovenantDetailSkeleton />
      </>
    );
  }

  if (!covenant) {
    return (
      <>
        <style>{BUILDER_RAIL_HIDE_CSS}</style>
        <CovenantUnavailable reason={loadFailure || 'missing'} onRetry={() => setFetchNonce((n) => n + 1)} />
      </>
    );
  }

  const verified = isVerified(covenant);

  // Only a GENUINE creator-published UI (saved via the Studio or terminal-config flow,
  // backend marks custom_ui_source === 'creator') gets the iframe. The auto-
  // generated "basic UI" blob (custom_ui_source === 'auto') is NOT rendered - it
  // would otherwise speak for the covenant (e.g. calling a consensus-enforced
  // covenant "dangerous"). Those viewers get the clean native interact panel below.
  const hasCreatorUI =
    covenant?.custom_ui_source === 'creator' &&
    typeof covenant?.custom_ui_html === 'string' &&
    covenant.custom_ui_html.length > 10;

  // Single creator surface switch: render EXACTLY ONE creator-authored view.
  // Puck data wins (the structured editor output); the legacy sandboxed iframe
  // is only used when there is no Puck data. Prevents double-rendered surfaces
  // (hero + bottom iframe) that previously fought for attention.
  // THE CREATOR CHOOSES, when they have said so. `surface` is written by the Studio's code
  // terminal; without it the historic rule stands (a designed page wins), so every page
  // published before the terminal existed renders exactly as it did.
  const hasPuck = covenant?.custom_ui_config?.puck_data?.content?.length > 0;
  const chosen = covenant?.custom_ui_config?.surface;
  const creatorSurface = chosen === 'code' && hasCreatorUI
    ? 'iframe'
    : chosen === 'puck' && hasPuck
      ? 'puck'
      : hasPuck
        ? 'puck'
        : (hasCreatorUI ? 'iframe' : null);

  // When a creator has published their own UI, that website is the page: it renders
  // full-width as the primary surface and all of Covex's own chrome is relocated behind
  // a collapsed "Details" toggle. Covenants WITHOUT a creator UI keep the original
  // layout unchanged (the Covex metadata IS the content there).
  const hasCustomSurface = !!creatorSurface;

  // THE CLASS SIGNAL ON THE ARTIFACT PAGE. `interactive` false means no UNSPENT
  // p2sh_covenants row exists for this covenant: its redeem script is not on record
  // here, so nothing can be authorized, claimed or spent through this site. Roughly
  // nine explorer rows in ten are that case.
  //
  // Until now this page offered every such covenant an "Amount to Lock" field and a
  // shimmering "Sign & Execute", and handleExecute sends that amount to
  // `covenant.address`. On an indexed UTXO lock whose script nobody here holds, that
  // is not merely a dead control: it invites a visitor to pay into a P2SH address
  // that this site cannot help them unlock again. The contract calls a disabled hint
  // "the same lie with extra steps", so the control is not disabled, it is REPLACED
  // by the two things that are genuinely on offer (the identifiers, and the claim
  // path for whoever actually holds the script).
  //
  // Read from the DETAIL response deliberately. The list serves this flag from a 15
  // second cache and the backend says in as many words that a surface enabling a
  // button off the list flag must re-check this endpoint first. This is that endpoint.
  // Compared against `false` rather than coerced, so a body that somehow omits the
  // field leaves the existing behaviour alone instead of silently hiding the panel.
  const indexedOnly = covenant?.interactive === false;
  const depositClosed = ticketDepositClosed(covenant);
  const closedNote = depositClosed ? depositClosedNote(covenant) : '';
  const outcomeLock = ['binary_oracle_select', 'conditional_outcome'].includes(recoveryKind(covenant?.redeem_kind));
  const allowTopups = (covenant?.custom_ui_config?.allow_topups === true
    || covenant?.allow_topups === true)
    && othersMayAdd(covenant, address)
    // t14u: the amount field never shows to a wallet that is not the one key this coin obeys.
    && !creatorKeyDepositBlocked(covenant?.redeem_script_hex, address);
  // A recorded spend path already has its own card. The amount field under that
  // card shows 0.00 beside a vault that already holds KAS, and its button sends
  // new KAS to the covenant address instead of spending what is locked.
  const emptyCoin = lockIsEmpty(covenant) && !(followBal > 0);
  const redeemPath = !!(
    covenant
    && (followBal > 0 || !covenant.spent_tx_id)
    && covenant.redeem_kind
    && covenant.redeem_script_hex
    && covenant.spendable !== false
    && !emptyCoin
  );

  // The full-bleed creator surface (Puck blocks or the sandboxed iframe). Rendered both
  // as the primary view when hasCustomSurface, and inline (legacy spot) otherwise, from
  // a single definition so the two paths never drift. The iframe keeps its exact
  // security model: sandbox="allow-scripts", granted only to custom_ui_source==='creator'.
  const adaptedPuck = creatorSurface === 'puck'
    ? adaptLegacyStudioDocument(covenant.custom_ui_config.puck_data, eventProjection)
    : null;
  const liveSite = adaptedPuck ? splitLiveSiteDocument(adaptedPuck) : { leadType: '', site: null, rest: null };
  const puckTableId = /chess_clock|tictactoe_grid/.test(String(covenant?.redeem_kind || '')) ? String(id || '').split(':')[0] : '';
  const fullBleedCreatorSurface = creatorSurface === 'puck' ? (
    <Suspense fallback={<div className="min-h-[40vh]" aria-hidden="true" />}>
      <PuckWithChess
        data={liveSite.site || adaptedPuck}
        liveData={liveData}
        tableId={puckTableId}
      />
    </Suspense>
  ) : creatorSurface === 'iframe' ? (
    <iframe
      key={id}
      ref={iframeRef}
      src={CREATOR_FRAME_SRC}
      title={covenant.name || 'Market'}
      className="w-full border-0 bg-[#06080B] block min-h-[calc(100svh-3.25rem)] md:min-h-[760px] h-[calc(100svh-3.25rem)]"
      style={{ overflow: 'auto', WebkitOverflowScrolling: 'touch' }}
      scrolling="auto"
      sandbox="allow-scripts"
      allow="clipboard-write"
      onLoad={() => installCreatorFrame()}
    />
  ) : null;

  // The creator's background image, or nothing. Only an UPLOADED image renders (a data:image
  // URI or a same-origin path, lib/uploadedImage.js): a stored remote address, which older
  // themes could carry, is treated as no image at all rather than written into a style, so
  // the page never asks a visitor's browser to fetch from a host the creator named. Computed
  // once here so the preset backdrop below and the image layer agree on it.
  const creatorBackgroundImage = isUploadedImg(covenant?.custom_ui_config?.theme?.background_image)
    ? covenant.custom_ui_config.theme.background_image
    : '';
  const creatorBackdrop = safeCreatorBackdrop(covenant?.custom_ui_config?.theme);

  const approveWithCovexWallet = async () => {
    const job = walletGate;
    if (!job) return;
    if (job.kind !== 'spend' && typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
      toast.error('Allow pop-ups for covex.studio, then click Open your wallet again.');
      return;
    }
    setWalletGate(null);
    if (job.kind === 'spend') await handleStudioSpend(job.request, { fromPageClick: true });
    else if (job.kind === 'call') await handleStudioCall(job.request, { fromPageClick: true });
    else if (job.kind === 'send') await handleStudioSend(job.request, { fromPageClick: true });
    else if (job.kind === 'deposit') await handleExecute(job.request.amt, job.request.outcome);
    else await handleStudioDeploy(job.request, { fromPageClick: true });
  };

  const lockKit = liveData?.opcodeKit;
  const lockTools = lockKit?.tools || [];
  const lockOpcodes = Array.isArray(lockKit?.opcodes) ? lockKit.opcodes : [];
  // One derived spend tool is the page action. The rail must use that same
  // label and click. Two tools stay a scroll to the bar (Show the action).
  const railSpend = !covenant?.spent_tx_id && !emptyCoin && lockTools.length === 1 ? lockTools[0] : null;
  const openSpend = (tool) => {
    // An indexed payment may have been spent while a separate one was
    // sent to the same script. A fresh lookup can only offer it explicitly.
    if (emptyCoin && !isLocallySignableRedeem(spendKind)) {
      toast.error('This output has 0 KAS left to spend.');
      return;
    }
    const intent = opcodeSpendClick(tool);
    if (!intent) return;
    if (intent.action === 'script_witness' || tool.id === 'script_witness') {
      setScriptWitnessOpen(true);
      return;
    }
    const closed = pageSpendClosedReason(tool.id);
    if (closed) {
      toast.info(closed);
      return;
    }
    if (liveProfile?.kind === 'raffle_lucky' || liveProfile?.kind === 'raffle_ten') {
      void handleRaffleTicketBuy();
      return;
    }
    if (isLocallySignableRedeem(covenant?.redeem_kind) && covenant?.redeem_script_hex) {
      openOnPageSpend(tool.action || intent.action || 'spend');
      return;
    }
    routeCovenantIntent(intent.action, null, intent.outcome, { fromPageClick: true });
  };
  const puckHasLiveBoard = Array.isArray(adaptedPuck?.content)
    && adaptedPuck.content.some((block) => LIVE_SITE_BOARDS.includes(block?.type));
  const puckSpendsOnHost = creatorSurface === 'puck' && (puckHasLiveBoard || puckHasSpendControls(adaptedPuck));
  const hideHostSpendBar = puckSpendsOnHost && creatorSurface !== 'iframe';
  const lockActions = (hideHostSpendBar || (!lockTools.length && !lockOpcodes.length)) ? null : (
    <div className={hasCustomSurface ? 'mx-auto mt-8 mb-10 w-full min-w-0 max-w-7xl px-4 sm:px-6' : 'mt-8 mb-10 w-full min-w-0'} data-testid="opcode-spend-bar">
      <div className="w-full min-w-0">
        <p className="text-[11px] uppercase tracking-[0.14em] font-semibold text-[#86868b]">On this page</p>
        <p className="mt-1 text-[17px] font-semibold tracking-tight text-[#f7f8fa]">What this lock can do</p>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {lockTools.map((t) => {
            const intent = opcodeSpendClick(t);
            return (
              <div key={t.id} className="min-w-0 rounded-2xl border border-white/[0.08] bg-[#10141c] p-4" data-opcode-tool={t.id}>
                <Button
                  variant="kaspa"
                  className="w-full"
                  data-opcode-action={intent?.action || ''}
                  onClick={() => openSpend(t)}
                >
                  {t.label}
                </Button>
                {t.helper ? <p className="mt-2 text-[13px] leading-relaxed text-[#c8c8cc]">{t.helper}</p> : null}
              </div>
            );
          })}
        </div>
        {lockOpcodes.length > 0 ? (
          <div className="mt-4" data-opcode-tech="1" data-logic-stage="1">
            <StudioLogicStage
              heading={`Technical view (${[...new Set(lockOpcodes.map((op) => op.name).filter(Boolean))].length} opcodes)`}
              lede="Each opcode in this redeem script fills the page. A green control opens your wallet. Every other opcode stays visible and does not move the coin."
              groups={opcodeBoardItems(lockOpcodes, lockTools, (intent) => () => {
                const tool = lockTools.find((row) => row.id === intent.toolId);
                if (tool) openSpend(tool);
                else routeCovenantIntent(intent.action, null, intent.outcome, { fromPageClick: true });
              })}
            />
          </div>
        ) : null}
        <p className="mt-4 text-[12px] leading-relaxed text-[#c8c8cc]">
          These buttons follow the redeem script. A chip is a button only when one spend names that opcode. The indexed covenant is the only destination. This bar does not lock new KAS.
        </p>
      </div>
    </div>
  );

  const oneKeyNote = oneKeyPageNote({
    profile: releaseProfileForHolding(covenant, holdingAddress),
    pageHtml: covenant.custom_ui_html || '',
    opensHolding: indexedLockOpensHolding(covenant, holdingAddress),
  });

  const lockAuditNotice = (placement) => {
    const flags = (lockAudit.flags || []).filter((row) => row.severity === 'block' || row.severity === 'warn');
    if (!flags.length) return null;
    const blocked = flags.some((row) => row.severity === 'block');
    return (
      <div
        className="mx-auto mb-4 max-w-5xl px-4 sm:px-6"
        data-covenant-audit={placement}
        role="status"
      >
        <div className={`rounded-2xl px-4 py-3 ${
          blocked
            ? 'border border-[#f87171]/50 bg-[#f87171]/10'
            : 'border border-[#e8af34]/40 bg-[#e8af34]/10'
        }`}>
          <p className={`text-[12px] font-bold uppercase tracking-[0.16em] ${
            blocked ? 'text-[#f87171]' : 'text-[#e8af34]'
          }`}>
            Automatic lock audit
          </p>
          <ul className="mt-2 space-y-1 text-[13px] leading-relaxed text-[#f7f8fa]">
            {flags.map((row) => (
              <li key={row.id}>
                <strong>{row.severity === 'block' ? 'Blocked' : 'Warning'}</strong>
                {' - '}
                {row.title}
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="mt-3 inline-flex min-h-11 items-center rounded-full bg-[#49eacb] px-4 text-[13px] font-semibold text-[#04120e]"
            onClick={() => setTerminalOpen(true)}
          >
            Open details terminal
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className={hasCustomSurface
      ? 'w-full pb-36'
      : 'covenant-page max-w-7xl mx-auto px-4 sm:px-6 pt-8 sm:pt-10 pb-[180px] xl:pb-12'}>
      <CoinNote ids={[id]} />
      <PageCoinReview dialog={coinDialog} />
      {walletGate && (
        <div className={`fixed ${hasCustomSurface ? 'top-14' : 'top-[76px]'} inset-x-0 z-[80] px-4 py-3 bg-[#10140f] border-b border-[#49eacb]/40 shadow-lg`}>
          <div className="max-w-3xl mx-auto flex flex-col sm:flex-row sm:items-center gap-3">
            <p className="text-sm text-white leading-snug flex-1">Your wallet has to open from this page. The button inside the covenant cannot open it.</p>
            <button type="button" onClick={approveWithCovexWallet} className="shrink-0 h-11 rounded-full bg-[#49eacb] px-4 text-sm font-bold text-[#04120e]">
              Open your wallet
            </button>
          </div>
        </div>
      )}
      {namesIntent ? (
        <div className="nb-host-sheet" data-names-host="1">
          <div className="nb-host-sheet-inner">
            <button type="button" className="nb-host-close" onClick={() => setNamesIntent(null)}>Close</button>
            <Suspense fallback={<p className="text-sm text-[#9ec9bf]">Opening the names board.</p>}>
              <NamesBoard live={liveData} intent={namesIntent} />
            </Suspense>
          </div>
        </div>
      ) : null}

      {/* Visitor view: no builder chrome. See BUILDER_RAIL_HIDE_CSS. */}
      <style>{BUILDER_RAIL_HIDE_CSS}</style>

      {hasCustomSurface ? null : lockAuditNotice('banner')}

      {oneKeyNote ? (
        <p className="mx-auto mb-4 max-w-5xl px-4 text-[15px] leading-relaxed text-[#f7f8fa] sm:px-6" data-testid="one-key-page">
          {oneKeyNote}
        </p>
      ) : null}

      {/* 2026-11-23 v4: a designed page leads with its own design, so on
          those pages this line sits right under the site instead of above it. It
          stays visible there, never inside a fold. */}
      {covenant && !hasCustomSurface ? (
        <p className="mx-auto mb-4 max-w-5xl px-4 text-[15px] leading-relaxed text-[#f7f8fa] sm:px-6" data-coin-movers="1">
          <strong>Who can move these coins:</strong> {whoCanMove(covenant)}
        </p>
      ) : null}

      {hasCustomSurface ? null : (
      <div>
        <CovenantFactsHeader
          covenant={covenant}
          actions={actions}
          status={eventPageStatus}
          lockedKas={lockedKas}
          holdingAddress={holdingAddress}
          isCreator={isCreator}
          showWallet={false}
          covenantId={id}
          onShare={() => setShareOpen(true)}
          onRecover={() => setRecoveryOpen(true)}
          onInspect={null}
          detailsToggle={null}
          liveTrackers={headerLiveTrackers}
        />
      </div>
      )}

      {hasCustomSurface ? null : (
        <>
          {outcomeLock ? null : lockActions}
          {spendSheet ? (
            <div id="on-page-spend" className="mx-auto mt-6 max-w-xl">
              <SiteSpendSheet
                key={spendScope}
                covenant={spendLock === covenant ? covenant : { ...covenant, ...spendLock, current_balance_kas: followBal }}
                action={spendSheet.action}
                tools={lockTools}
                address={address}
                busy={spendBusy}
                error={spendError}
                status={spendStatus}
                onClose={() => { spendReview.cancel(); setSpendSheet(null); setSpendError(''); setSpendStatus(''); }}
                onSpend={submitSpendFromSheet}
              />
            </div>
          ) : null}
          {scriptWitnessOpen && covenant?.redeem_script_hex ? (
            <div className="mx-auto mt-6 max-w-xl">
              <ScriptWitnessSheet redeemHex={covenant.redeem_script_hex} onClose={() => setScriptWitnessOpen(false)} />
            </div>
          ) : null}
        </>
      )}

      {/* ── Creator-published mini-site: rendered below the facts as a labeled section.
          The branding belongs to the creator's published site, not to the explorer's
          covenant view, so the facts above always lead. ── */}
      {hasCustomSurface && (
        <>
          <div className="w-full">
            {fullBleedCreatorSurface}
          </div>
          {covenant ? (
            <p className="mx-auto mt-6 mb-2 max-w-5xl px-4 text-[15px] leading-relaxed text-[#f7f8fa] sm:px-6" data-coin-movers="1" data-coin-movers-below="1">
              <strong>Who can move these coins:</strong> {whoCanMove(covenant)}
            </p>
          ) : null}
          {liveSite.leadType ? null : lockActions}
          {spendSheet ? (
            <div id="on-page-spend" className="mx-auto mt-6 max-w-xl px-4 sm:px-6">
              <SiteSpendSheet
                key={spendScope}
                covenant={spendLock === covenant ? covenant : { ...covenant, ...spendLock, current_balance_kas: followBal }}
                action={spendSheet.action}
                tools={lockTools}
                address={address}
                busy={spendBusy}
                error={spendError}
                status={spendStatus}
                onClose={() => { spendReview.cancel(); setSpendSheet(null); setSpendError(''); setSpendStatus(''); }}
                onSpend={submitSpendFromSheet}
              />
            </div>
          ) : null}
          {scriptWitnessOpen && covenant?.redeem_script_hex ? (
            <div className="mx-auto mt-6 max-w-xl px-4 sm:px-6">
              <ScriptWitnessSheet redeemHex={covenant.redeem_script_hex} onClose={() => setScriptWitnessOpen(false)} />
            </div>
          ) : null}
        </>
      )}



      {/* ── Details / Covex chrome. Always rendered for non-custom covenants (it IS the
          content). For creator-UI covenants it lives inside the collapsible panel,
          collapsed by default, and is wrapped in the original page padding. ── */}
      <div
        id={hasCustomSurface ? 'covenant-details-panel' : undefined}
        hidden={hasCustomSurface && !detailsOpen}
        className={hasCustomSurface ? 'max-w-7xl mx-auto px-4 sm:px-6 pt-8 pb-16' : ''}
      >
      {hasCustomSurface ? lockAuditNotice('details') : null}
      {hasCustomSurface && (
        <CovenantFactsHeader
          covenant={covenant}
          actions={actions}
          status={eventPageStatus}
          lockedKas={lockedKas}
          holdingAddress={holdingAddress}
          isCreator={isCreator}
          showWallet={false}
          covenantId={id}
          onShare={() => setShareOpen(true)}
          onRecover={() => setRecoveryOpen(true)}
          onInspect={null}
          detailsToggle={null}
          liveTrackers={headerLiveTrackers}
        />
      )}
      {hasCustomSurface && liveSite.leadType && liveSite.rest ? (
        <div className="mt-8 space-y-8">
          <Suspense fallback={null}>
            <PuckWithChess data={liveSite.rest} liveData={liveData} tableId={puckTableId} />
          </Suspense>
          {lockActions}
        </div>
      ) : null}
      {/* The enforcement-reality badge, share affordance and breadcrumb all live in
          the CovenantFactsHeader above, which leads the page for every covenant. */}

      {/* Creator-designed page (Puck blocks, platform components only): a full-width
          hero section that LEADS the page, so the covenant reads like a real website.
          Live on-chain figures flow in via metadata.live and blocks resolve {{tokens}}
          at render. No creator input ever sets a fund destination. Images are always
          the creator's own choice (https URLs); with none set, the blocks fall back to
          the branded gradient look. Suppressed when the page already leads with the
          full-bleed creator surface above (hasCustomSurface), so it never doubles up. */}
      {!hasCustomSurface && creatorSurface === 'puck' && (
        <div className="mb-10 rounded-2xl overflow-hidden border border-white/[0.06]">
          <Suspense fallback={<div className="min-h-[40vh]" aria-hidden="true" />}>
            <PuckWithChess
        data={adaptLegacyStudioDocument(covenant.custom_ui_config.puck_data, eventProjection)}
        liveData={liveData}
        tableId={/chess_clock|tictactoe_grid/.test(String(covenant?.redeem_kind || '')) ? String(id || '').split(':')[0] : ''}
      />
          </Suspense>
        </div>
      )}

      {/* The full-width "Build / edit this site" banner was removed: the single creator
          entry point now lives next to the title row. Visitors with no published page
          see where that page would come from. Review in your wallet is above this note, and
          Covenant lifecycle is below it, so the note does not point downward. */}
      {!creatorSurface ? (
        <div className="mb-8 max-w-2xl">
          <p className="h-page text-white light:text-slate-900">This page is the <span className="text-kaspa-green light:text-teal-700">covenant</span>.</p>
          <p className="lede mt-3">
            The locked amount, the status, the address, the unlock rule, and the on-chain record are all on this page.
            {!isCreator ? ' The creator can design a public page for this covenant in Studio.' : ' Build an interface when you want a page of your own on top of this record.'}
          </p>
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        {/* Left: Covenant metadata */}
        <motion.div
          initial={prefersReduced ? false : { opacity: 0, x: -20 }}
          animate={prefersReduced ? false : { opacity: 1, x: 0 }}
          transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
          className="glass-panel p-6 sm:p-8 rounded-2xl flex flex-col space-y-5 light:bg-white light:border light:border-slate-200 light:shadow-sm"
        >
          {/* The title block (name, tier chip, Build / Share / Recover actions) moved to
              the CovenantFactsHeader at the top of the page; this card carries the deep
              metadata: lifecycle, activity, trust banner and full disclosure. */}

          {/* Page-level branding: the creator's chosen background preset (from the Puck
              page root) tints the whole covenant page, so the design carries beyond the
              custom section. Skipped when a custom background image is set below. The preset
              -> css map lives in the lazy puck chunk, so resolving it (and rendering nothing
              for an unknown preset) happens there; we only gate on a preset being set. */}
          {!creatorBackgroundImage
            && covenant?.custom_ui_config?.puck_data?.root?.props?.backgroundPreset && (
            <Suspense fallback={null}>
              <PuckSurface
                mode="background"
                backgroundPresetKey={covenant.custom_ui_config.puck_data.root.props.backgroundPreset}
              />
            </Suspense>
          )}

          {/* Creator-set background image behind the covenant page, dimmed for readability */}
          {(creatorBackgroundImage || creatorBackdrop) && (
            <div className="fixed inset-0 -z-10 pointer-events-none">
              {creatorBackgroundImage ? (
                <>
                  <div
                    className="absolute inset-0 bg-cover bg-center"
                    style={{ backgroundImage: `url("${creatorBackgroundImage}")` }}
                  />
                  <div className="absolute inset-0 bg-gradient-to-b from-[#05050A]/80 via-[#05050A]/70 to-[#05050A]/95" />
                </>
              ) : (
                <div className="absolute inset-0" style={{ background: creatorBackdrop }} />
              )}
            </div>
          )}

          {/* Reorg honesty banner: a covenant whose funding tx left the selected chain before
              finality is hidden from the explorer; anyone reaching it by direct link must be
              told the truth rather than shown a "live" page. */}
          {covenant && covenant.reorged && (
            <div className="mb-6 px-5 py-4 rounded-xl bg-amber-500/[0.07] border border-amber-500/30 flex items-start gap-3">
              <Clock size={20} className="text-amber-400 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-semibold text-amber-300 light:text-amber-600">FUNDING TX REORGANIZED OUT</p>
                <p className="text-xs text-amber-300/70 light:text-amber-600/80">
                  This covenant's funding transaction was reorganized out of the selected chain before reaching finality and is not currently confirmed. It is hidden from the explorer and will reappear automatically if the DAG re-includes it.
                </p>
              </div>
            </div>
          )}

          {covenant && (
            <div className="pb-5">
              <div className="flex items-center justify-between flex-wrap gap-3 mb-4">
                <p className="text-[13px] font-semibold text-[#f7f8fa]">Status</p>
                <div className="flex items-center gap-2">
                  {/* Honest finality chip from the backend (derived against the live node tip). */}
                  {covenant.finality === 'final' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-bold rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 light:text-emerald-600" title="Buried past the finality depth: consensus-irreversible.">
                      <BadgeCheck size={11} />Final
                    </span>
                  )}
                  {covenant.finality === 'confirming' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-bold rounded-full bg-amber-500/10 border border-amber-500/25 text-amber-300 light:text-amber-600" title="On-chain and confirming. Reversible until the finality depth.">
                      <Clock size={11} />Confirming{covenant.finality_eta_secs ? `, ~${Math.max(1, Math.round(covenant.finality_eta_secs / 60))}m` : ''}
                    </span>
                  )}
                  {covenant.finality === 'pending' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-bold rounded-full bg-white/[0.05] border border-white/15 text-gray-300 light:text-slate-600" title="Funding tx seen but no on-chain confirmation depth yet.">
                      <Clock size={11} />Pending
                    </span>
                  )}
                  {/* The full enforcement-reality TrustBadge leads the page above the
                      grid; the duplicate chip that used to sit here was removed so the
                      lifecycle row carries finality only, not a second reality cue. */}
                </div>
              </div>
              {/* All four stages flex to fit at any width: no horizontal slider. Stages are
                  equal-width flex-1 columns (text wraps) with thin connectors between them. */}
              <div className="mt-1 flex items-center justify-between flex-wrap gap-2 text-[12px] font-mono">
                {recordedDeployerAddr(covenant) ? (
                  <Link to={`/address/${encodeURIComponent(recordedDeployerAddr(covenant))}`} className="min-w-0 break-all text-gray-400 light:text-slate-600 hover:text-kaspa-green light:hover:text-kaspa-green transition-colors">
                    Creator portfolio: {recordedDeployerAddr(covenant)}
                  </Link>
                ) : (
                  <span className="text-gray-500 light:text-slate-500" title="This row was indexed without a deployer address, so there is none to show.">
                    Publisher not recorded
                  </span>
                )}

              </div>
            </div>
          )}

          {/* The creator-designed page is hoisted to a full-width hero section at the top
              of the page (see above the metadata grid), so it leads and has room. */}

          {/* On-chain activity history: everything the indexers have seen for this covenant */}
          {actions.length > 0 && (
            <div className="py-5">
              <Separator className="mb-5 light:bg-slate-200" />
              <p className="text-[13px] font-semibold text-[#f7f8fa] mb-3">Activity</p>
              <div className="space-y-2 max-h-44 overflow-y-auto pr-1">
                {actions.slice().reverse().map((a, i) => {
                  const l = actionLabel(a.action);
                  return (
                    <div key={i} className="text-[12px]">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                        <span className={`font-bold ${l.c}`}>{l.t}</span>
                        <span className="text-gray-600 light:text-slate-500">{a.timestamp ? new Date(a.timestamp * 1000).toLocaleString() : ''}</span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                        <span className="min-w-0 break-all text-gray-500 light:text-slate-600">{a.detail}</span>
                        {a.amount_kaspa > 0 && <span className="text-white light:text-slate-900 tabular-nums">{a.amount_kaspa.toLocaleString()} KAS</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Trust banner - honest about what actually backs the covenant. ON-CHAIN
              enforcement is the STRONGEST guarantee (Kaspa consensus), so a script-enforced
              covenant gets a positive banner even when the creator never paid for the
              "verified tier" (a separate disclosure feature). Only metadata-only covenants -
              which the chain does NOT enforce - get the caution banner.

              THE PAID TIER NO LONGER SITS IN THIS TERNARY. It used to be the first branch,
              which meant a purchase REPLACED the enforcement banner: a paid metadata-only
              covenant showed a tier note where the amber caution belonged. The banner is now
              decided by enforcement reality alone, and the tier note follows it in the
              commercial treatment (see VerifiedTierPanel). */}
          <div className="py-4">
            {covenant?.enforcement_reality === 'on-chain' ? (
              indexedLockOpensHolding(covenant, holdingAddress) ? (
                <p className="text-[13px] leading-relaxed text-[#c8c8cc]">
                  <span className="font-semibold text-[#49eacb]">{BADGE_TEXT['on-chain']}</span>
                  {' '}Kaspa consensus enforces this covenant, the strongest guarantee. Funds lock to a script hash and move only by satisfying it, with no oracle and no trust in Covex. (The paid "verified tier" only adds extra creator-published disclosure; it is separate from enforcement.)
                </p>
              ) : (
                <p className="text-[13px] leading-relaxed text-[#c8c8cc]">
                  <span className="font-semibold text-[#49eacb]">{BADGE_TEXT['on-chain']}</span>
                  {' '}Kaspa still enforces the lock that holds the coin. This indexed record is not that lock. The coin at the lock address is a continuation. The script on the indexed record does not open that coin. The paid &quot;verified tier&quot; only adds extra creator-published disclosure. It is separate from enforcement.
                </p>
              )
            ) : (
              <p className="text-[13px] leading-relaxed text-[#e8af34]">
                Not consensus-enforced: this covenant carries a metadata label only. The DAG records this covenant but does not enforce its stated logic, and disclosure is limited to tx_id, script_hash, and amount. Review the on-chain facts and the creator before sending funds.
              </p>
            )}
            {verified && <VerifiedTierPanel tier={covenant.verified_tier} />}
          </div>

          {/* On-chain lock + verification, always visible on the page body (no modal needed):
              full script_hex, P2SH structural verdict (aa20...87), redeem_script_hex, and
              any provider key or outcome hashes recorded for this exact covenant.
              Same honest disclosure as TransparencyModal. */}
          {covenant && /binary_oracle_select/.test(String(covenant.covenant_type || '')) && (
            <div className="mb-6 rounded-2xl border border-kaspa-green/30 bg-kaspa-green/[0.04] p-5 light:bg-emerald-50/60 light:border-emerald-600/30">
              <h3 className="text-sm font-bold text-white light:text-slate-900 mb-2">Conditional outcome</h3>
              <p className="text-[12.5px] text-gray-300 light:text-slate-700 leading-relaxed mb-3">
                This lock has two pools. New deposits stay closed. The script already holds the locked KAS.
                The script commits one hash per outcome. Revealing the matching secret selects
                the winning branch, and the winning side key claims via Recover. If no valid
                secret is revealed, the refund key can reclaim after the relative delay.
                A proportional split among many winners is a settlement transaction that the winning key signs. The script does not bind those output amounts. Output binding stays off.
              </p>
              <Link
                to={`/recover?id=${encodeURIComponent(id)}`}
                className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-kaspa-green light:text-teal-700 hover:underline"
              >
                Claim or refund on Recover
              </Link>
            </div>
          )}

          {covenant && (
            <OnChainLockSection
              covenant={covenant}
              /* Carry the decoded kind and mapped branch. Witness secrets stay local. */
              onIntent={(intent) => {
                const target = recoveryIntentUrl(id, intent);
                if (target) navigate(target);
                else toast.error('This action has no supported recovery branch.');
              }}
            />
          )}

          {/* Always-visible honest limits for EVERY covenant kind (no click, no modal):
              every primitive and resolver-attested covenant flows through this body. */}
          {covenant?.full_logic_summary ? <CovenantLogicDisclosure covenant={covenant} /> : null}

          {covenant && <HonestLimits covenant={covenant} />}

          {(covenant.description || covenant.desc) ? (
            <div className="rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-5 mb-6">
              <h3 className="text-[13px] font-semibold text-[#f7f8fa] mb-2">Notes</h3>
              <p className="text-[13px] leading-relaxed text-[#c8c8cc]">
                {covenant.description || covenant.desc}
              </p>
            </div>
          ) : null}

          <section className="border-t border-white/10 py-5">
            <h3 className="text-[15px] font-semibold text-[#f7f8fa]">On-chain record</h3>
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3 text-[12px]">
              <div className="p-4 rounded-2xl border border-white/[0.08] bg-[#0c0e14]">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[#86868b]">Covenant Address</div>
                  {(covenant.address || covenant.receiving_addresses) && (
                    <CopyButton value={covenant.address || covenant.receiving_addresses} label="Copy covenant address" size={12} stopPropagation={false} />
                  )}
                </div>
                {covenant.address ? (
                  <Link to={`/address/${encodeURIComponent(covenant.address)}`} className="font-mono text-[#f7f8fa] break-all mt-1 hover:text-[#49eacb] transition-colors block">{covenant.address}</Link>
                ) : (
                  <div className="font-mono text-[#f7f8fa] break-all mt-1">{covenant.receiving_addresses || 'On-chain covenant address'}</div>
                )}
              </div>
              {covenant.fee_recipient ? (
                <div className="p-4 rounded-2xl border border-white/[0.08] bg-[#0c0e14]">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[#86868b]">Fee Recipient</div>
                    <CopyButton value={covenant.fee_recipient} label="Copy fee recipient" size={12} stopPropagation={false} />
                  </div>
                  <div className="font-mono text-[#f7f8fa] break-all mt-1">{covenant.fee_recipient}</div>
                </div>
              ) : null}
              <div className="p-4 rounded-2xl border border-white/[0.08] bg-[#0c0e14]">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[#86868b]">Creator address</div>
                  {covenant.creator_addr && (
                    <CopyButton value={covenant.creator_addr} label="Copy creator address" size={12} stopPropagation={false} />
                  )}
                </div>
                {covenant.creator_addr ? (
                  <Link to={`/address/${encodeURIComponent(covenant.creator_addr)}`} className="font-mono text-[#f7f8fa] break-all mt-1 hover:text-[#49eacb] transition-colors block">{covenant.creator_addr}</Link>
                ) : (
                  <div className="font-mono text-[#f7f8fa] break-all mt-1">See covenant deployer</div>
                )}
              </div>
              <div className="p-4 rounded-2xl border border-white/[0.08] bg-[#0c0e14]">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[#86868b]">TX / Script</div>
                  {covenant.tx_id && <CopyButton value={covenant.tx_id} label="Copy txid" size={12} stopPropagation={false} />}
                </div>
                <div className="font-mono text-[#f7f8fa] break-all mt-1 text-[11px]">{covenant.tx_id} / {recordLockHash(covenant) || 'on-chain'}</div>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
              {[
                ['Covenant Type', humanizeCovenantType(covenant.covenant_type)],
                ['Script Hash', recordLockHash(covenant) || 'on-chain'],
                lockedIsVerified
                  ? ['Locked KAS', `${lockedKas.toLocaleString()} KAS${liveLockedSpent ? ' (spent)' : ''}`]
                  : ['Value at deploy', `${deployTimeKas(covenant).toLocaleString()} KAS (balance not verified)`],
                ['Category', covenant.category || 'General'],
              ].map(([label, value]) => (
                <div key={label} className="p-3 rounded-2xl border border-white/[0.08] bg-[#0c0e14]">
                  <p className="text-[11px] text-[#86868b] mb-1">{label}</p>
                  <p className="text-[13px] font-mono text-[#f7f8fa] break-all" data-testid={label === 'Script Hash' ? 'record-lock-hash' : undefined}>{value}</p>
                </div>
              ))}
            </div>
          </section>
          {/* Classification provenance. An adopted third-party classification is honest data
              but it is not OUR chain observation, so it never rides silently: say where the
              type came from whenever it was not derived from this row's own deploy record
              or script bytes. */}
          {covenant.classification_source === 'external-index' && (
            <p className="mt-2 text-[11px] text-gray-400 light:text-slate-500 leading-relaxed">
              Type and category come from a public archival covenant index, which classifies
              covenants by their revealed inscription content. The script bytes alone do not
              disclose this; the label is adopted, not chain-derived by Covex.
            </p>
          )}

          {/* TXID */}
          <div className="mt-4 p-3 rounded-xl bg-[#0c0e14] border border-white/10 light:bg-slate-50 light:border-slate-200">
            <div className="flex items-center justify-between gap-2 mb-1">
              <p className="text-xs text-gray-300 light:text-slate-500">TXID</p>
              {covenant.tx_id && <CopyButton value={covenant.tx_id} label="Copy txid" size={12} stopPropagation={false} />}
            </div>
            <p className="text-xs font-mono text-kaspa-green break-all">{covenant.tx_id}</p>
          </div>

        </motion.div>

        {/* Right: public interaction and the creator terminal. Site design lives in Studio. */}
        <motion.div
          id="covenant-interact-panel"
          initial={prefersReduced ? false : { opacity: 0, x: 20 }}
          animate={prefersReduced ? false : { opacity: 1, x: 0 }}
          transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
          className="glass-panel rounded-2xl overflow-hidden flex flex-col light:bg-white light:border light:border-slate-200 light:shadow-sm"
        >
          {/* a11y: tablist with arrow-key / Home / End navigation + wrap-around. Visible tabs depend on isCreator. */}
          {(() => {
            const visibleTabs = ['interact', ...(isCreator ? ['terminal'] : [])];
            const onTabKeyDown = (e) => {
              const idx = visibleTabs.indexOf(activeTab);
              if (idx === -1) return;
              let nextIdx = null;
              if (e.key === 'ArrowRight') nextIdx = (idx + 1) % visibleTabs.length;
              else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + visibleTabs.length) % visibleTabs.length;
              else if (e.key === 'Home') nextIdx = 0;
              else if (e.key === 'End') nextIdx = visibleTabs.length - 1;
              if (nextIdx === null) return;
              e.preventDefault();
              const nextId = visibleTabs[nextIdx];
              setActiveTab(nextId);
              const next = e.currentTarget.parentElement?.querySelector(`[data-tab-id="${nextId}"]`);
              if (next) next.focus();
            };
            return (
          <div role="tablist" aria-label="Covenant tabs" className="flex items-center border-b border-white/5 light:border-slate-200">
            <button
              role="tab"
              data-tab-id="interact"
              aria-selected={activeTab === 'interact'}
              tabIndex={activeTab === 'interact' ? 0 : -1}
              onKeyDown={onTabKeyDown}
              onClick={() => setActiveTab('interact')}
              className={`flex-1 px-4 py-3.5 text-sm font-medium transition-colors flex items-center justify-center gap-2 ${
                activeTab === 'interact'
                  ? 'text-kaspa-green bg-kaspa-green/[0.04] border-b-2 border-kaspa-green light:text-emerald-700 light:bg-emerald-500/[0.06] light:border-emerald-600'
                  : 'text-gray-300 hover:text-gray-300 light:text-slate-500 light:hover:text-slate-700'
              }`}
            >
              <Terminal size={14} />
              Interact
            </button>
            {/* Terminal ONLY for creator. Regular users never see terminal or settings. */}
            {isCreator && (
              <button
                role="tab"
                data-tab-id="terminal"
                aria-selected={activeTab === 'terminal'}
                tabIndex={activeTab === 'terminal' ? 0 : -1}
                onKeyDown={onTabKeyDown}
                onClick={() => setActiveTab('terminal')}
                className={`flex-1 px-4 py-3.5 text-sm font-medium transition-colors flex items-center justify-center gap-2 ${
                  activeTab === 'terminal'
                    ? 'text-kaspa-green bg-kaspa-green/[0.06] border-b-2 border-kaspa-green light:text-emerald-700 light:bg-emerald-500/[0.06] light:border-emerald-600'
                    : 'text-gray-300 hover:text-gray-300 light:text-slate-500 light:hover:text-slate-700'
                }`}
              >
                <Code2 size={14} />
                Terminal
              </button>
            )}
          </div>
            );
          })()}

          <div className="p-6 sm:p-7 flex-1">
            {activeTab === 'interact' ? (
              <div className="space-y-8">
                {!hasCustomSurface && liveProfile?.kind !== 'deadman' && ownLockKind(covenant.redeem_kind) && covenant.redeem_script_hex ? (
                  <Suspense fallback={null}>
                    <LockRoom
                      kind={ownLockKind(covenant.redeem_kind)}
                      covenant={liveFollow && followBal > 0 ? { ...covenant, ...liveFollow, custom_ui_config: covenant.custom_ui_config } : covenant}
                      embedded
                      pageId={String(id || '').split(':')[0]}
                    />
                  </Suspense>
                ) : null}
                {emptyCoin && !hasCustomSurface && reuseFamily(liveProfile?.kind || covenant.redeem_kind) === 'script' ? (
                  <Suspense fallback={null}>
                    <ReuseLock covenant={covenant} pageId={String(id || '').split(':')[0]} />
                  </Suspense>
                ) : null}

                {/* Custom UI iframe ONLY for a genuine creator-published UI. Auto-generated
                    blobs are skipped so the clean native panel below speaks for the covenant.
                    Suppressed when a Puck surface already leads the page, so only one creator
                    surface ever renders. */}
                {creatorSurface === 'iframe' && !hasCustomSurface && !isCreator && (
                  <div className="mb-4 rounded-2xl overflow-hidden border border-white/10 bg-black/60">
                    <iframe src={CREATOR_FRAME_SRC} onLoad={(event) => sendCreatorDocument(event.currentTarget, creatorHtmlSnapshot)} title={covenant.name || 'Market'} className="h-[min(80vh,64rem)] w-full min-h-[32rem] overflow-y-auto bg-[#0A0A0D]" sandbox="allow-scripts" allow="clipboard-write" />
                  </div>
                )}

                {/* Spend card for a recorded redeem path. A new lock is a separate branch
                    below, and it stays closed while that card is on the page. */}
                <>
                    {showSettledSpend ? (
                      <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10">
                        <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                          <Check size={16} className="text-gray-300" />
                          <span className="text-sm font-bold text-white">Redeemed</span>
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/[0.06] text-gray-300 border border-white/10 font-mono uppercase">settled</span>
                        </div>
                        <p className="text-xs text-gray-400 mb-3 leading-relaxed">
                          This covenant has already been spent on-chain. The funds have moved and there is nothing left to redeem here.
                        </p>
                        <a
                          href={explorerTxUrl(covenant.spent_tx_id, covenant.network)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white/[0.06] border border-white/10 text-gray-200 text-sm font-bold hover:bg-white/[0.10] transition-colors"
                        >
                          <ExternalLink size={16} /> View the spend transaction
                        </a>
                      </div>
                    ) : redeemPath && !ownLockKind(covenant.redeem_kind) && !(hasCustomSurface && isLocallySignableRedeem(covenant.redeem_kind)) && (() => {
                      const redeemKindBase = String(covenant.redeem_kind).split(':')[0];
                      const localSignable = isLocallySignableRedeem(covenant.redeem_kind);
                      const step = spendStep(covenant);
                      return (
                        <div className="rounded-2xl border border-white/[0.08] bg-[#0c0e14] p-5">
                          <div className="mb-1.5 flex flex-wrap items-center gap-2">
                            <ShieldCheck size={16} className="text-[#49eacb]" />
                            <span className="text-sm font-bold text-white">{localSignable ? 'Redeem this covenant' : 'Recover this covenant'}</span>
                            <span className="rounded-full border border-white/10 px-2 py-0.5 font-mono text-[10px] uppercase text-[#f7f8fa]">{redeemKindBase}</span>
                          </div>
                          <p className="mb-3 text-xs leading-relaxed text-[#c8c8cc]">
                            {localSignable
                              ? step.detail
                              : 'This is a script-enforced P2SH covenant whose spend path needs the original redeem script and whatever that exact script binds, such as configured signatures, committed secret preimages, or timeout conditions. Use the recovery flow to rebuild and broadcast the spend yourself.'}
                          </p>
                          {localSignable && step.needsPreimage ? (
                            <label className="mb-3 block text-[13px] font-semibold text-[#f7f8fa]">
                              Secret
                              <input
                                value={redeemPreimage}
                                onChange={(event) => setRedeemPreimage(event.target.value)}
                                spellCheck={false}
                                autoComplete="off"
                                aria-label="Secret for this spend"
                                className="mt-2 w-full min-h-11 rounded-xl border border-white/10 bg-[#10131a] px-3 text-[14px] text-[#f7f8fa] outline-none focus:border-[#49eacb]"
                              />
                            </label>
                          ) : null}
                          {localSignable && lockTools.length > 0 ? (
                            <p className="text-[13px] leading-relaxed text-[#c8c8cc]">
                              Use Review in your wallet above. Your wallet signs on this page. Recover stays available if you need the redeem script.
                            </p>
                          ) : localSignable ? (
                            <button
                              type="button"
                              onClick={() => openOnPageSpend('spend')}
                              className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[#49eacb] px-4 text-sm font-semibold text-black"
                            >
                              <ShieldCheck size={16} /> {step.button}
                            </button>
                          ) : (
                            <Link
                              to={`/recover?id=${encodeURIComponent(id)}`}
                              className="inline-flex min-h-11 items-center gap-2 rounded-full border border-white/15 px-4 text-sm font-semibold text-[#f7f8fa]"
                            >
                              <LifeBuoy size={16} /> Recover with the redeem script
                            </Link>
                          )}
                        </div>
                      );
                    })()}
                    {!builtOnCovex(covenant) && !covenant.redeem_kind && (covenant.script_hex || '').startsWith('aa20') && (
                      <div className="rounded-2xl bg-blue-500/[0.05] border border-blue-500/25 overflow-hidden">
                        <button onClick={() => setClaimOpen(o => !o)} className="w-full flex items-center justify-between gap-2 p-4 text-left">
                          <div className="flex items-center gap-2">
                            <BadgeCheck size={16} className="text-blue-300" />
                            <span className="text-sm font-bold text-white">Classify and verify this covenant</span>
                          </div>
                          <span className="text-[10px] text-blue-300/70 font-mono">{claimOpen ? 'hide' : 'is this yours?'}</span>
                        </button>
                        {claimOpen && (
                          <div className="px-4 pb-4 space-y-3">
                            <p className="text-xs text-gray-300 leading-relaxed">
                              This covenant was created elsewhere, so its logic is opaque until the redeem script is disclosed. Paste that <strong>redeem script</strong> below. Covex checks that it hashes to this exact indexed script commitment, then records the supplied kind and metadata so the covenant can be classified and richly displayed. A hash match does not prove that Covex can satisfy the spend conditions or make the covenant redeemable. Inspect the exact script for required signatures, committed secret hashes, timelocks, and payout constraints.
                            </p>
                            <textarea value={claimForm.redeem_script_hex} onChange={e => setClaimForm(f => ({ ...f, redeem_script_hex: e.target.value }))} placeholder="Redeem script (hex)" rows={3} className="w-full text-xs font-mono bg-black/50 border border-white/10 rounded-xl px-3 py-2 focus:border-blue-400/50 outline-none" spellCheck={false} />
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <select value={claimForm.kind} onChange={e => setClaimForm(f => ({ ...f, kind: e.target.value }))} className="text-sm bg-black/50 border border-white/10 rounded-xl px-3 py-2 outline-none focus:border-blue-400/50">
                                {CLASSIFY_KINDS.map(([k, label]) => <option key={k} value={k} className="bg-[#0c0c12]">{label}</option>)}
                              </select>
                              <input value={claimForm.name} onChange={e => setClaimForm(f => ({ ...f, name: e.target.value }))} placeholder="Name (optional)" className="text-sm bg-black/50 border border-white/10 rounded-xl px-3 py-2 outline-none focus:border-blue-400/50" />
                            </div>
                            <input value={claimForm.description} onChange={e => setClaimForm(f => ({ ...f, description: e.target.value }))} placeholder="Description (optional)" className="w-full text-sm bg-black/50 border border-white/10 rounded-xl px-3 py-2 outline-none focus:border-blue-400/50" />
                            <button onClick={submitClaim} disabled={claimBusy} className="w-full py-2.5 rounded-xl bg-blue-500 text-white text-sm font-bold hover:bg-blue-400 transition-colors disabled:opacity-60">
                              {claimBusy ? 'Verifying on-chain...' : 'Verify and open Studio'}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    {/* The metadata-only warning is ABOUT the lock control. On an indexed
                        lock that control no longer exists, and the honest block below says
                        something stronger, so printing "Lock sends KAS to the creator's
                        address" beside it would describe a button that is not there and
                        contradict the sentence under it. The creator link goes through the
                        non-fabricating helper, so it appears only when a deployer was
                        actually recorded. */}
                    {covenant.enforcement_reality === 'decorative' && !covenant.redeem_kind && !indexedOnly && (
                      <div className="p-3 rounded-xl bg-amber-500/[0.06] light:bg-amber-50 border border-amber-500/25 light:border-amber-500/40 text-xs text-amber-200/90 light:text-amber-800 leading-relaxed">
                        <strong>Heads up:</strong> this covenant is metadata-only (not consensus-enforced). "Lock" sends KAS to the creator's address. There is no on-chain script forcing a payout back to you. Only interact if you trust the creator.
                        {recordedDeployerAddr(covenant) && (
                          <> <Link to={`/address/${encodeURIComponent(recordedDeployerAddr(covenant))}`} className="underline text-amber-300 light:text-amber-700">View creator</Link>.</>
                        )}
                      </div>
                    )}
                    {indexedOnly ? (
                      /* INDEXED ONLY. No control at all, because there is no honest one
                         to draw: the redeem script is not on record here, so this site
                         cannot help anyone spend or reclaim what is sent to this
                         address. What IS on offer is stated instead, with the two
                         identifiers a person actually wants off this page, and the
                         claim path above stays open for whoever holds the script. */
                      <div className="p-4 sm:p-5 rounded-2xl border border-white/10 light:border-slate-200 bg-white/[0.02] light:bg-slate-50 space-y-3">
                        <p className="text-sm font-bold text-white light:text-slate-900">Indexed, not claimable here</p>
                        <p className="text-xs text-gray-300 light:text-slate-600 leading-relaxed">
                          This UTXO lock is on record in the Covex index. Its redeem script is not, so
                          nothing can be authorized, claimed or spent through Covex, and sending KAS
                          to the address below would lock it behind a script Covex cannot reproduce
                          for you. The balance and every transaction on it stay verifiable on-chain.{' '}
                          <Link to="/about#indexed" className="underline decoration-dotted underline-offset-2 text-gray-200 light:text-slate-700">What indexed means</Link>.
                        </p>
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <CopyButton
                            value={covenant.address || ''}
                            label="Copy covenant address"
                            text="COPY ADDRESS"
                            copiedText="COPIED"
                            className="min-h-[44px] px-3 border border-white/10 light:border-slate-200 rounded-xl"
                          />
                          <CopyButton
                            value={covenant.tx_id || ''}
                            label="Copy transaction id"
                            text="COPY TXID"
                            copiedText="COPIED"
                            className="min-h-[44px] px-3 border border-white/10 light:border-slate-200 rounded-xl"
                          />
                        </div>
                        <p className="text-[11px] text-gray-400 light:text-slate-500 leading-relaxed">
                          Hold its redeem script? Open &quot;Classify and verify this covenant&quot; above: Covex checks
                          the script hashes to this exact on-chain commitment before anything changes.
                        </p>
                      </div>
                    ) : depositClosed ? (
                      <div className="p-4 sm:p-5 rounded-2xl border border-white/10 light:border-slate-200 bg-white/[0.02] light:bg-slate-50 space-y-3" data-ticket-deposit="closed">
                        <p className="text-sm font-bold text-white light:text-slate-900">{closedNote === ZK_DEPOSIT_CLOSED_NOTE ? 'ZK market is not open' : 'New tickets stay closed'}</p>
                        <p className="text-xs text-gray-300 light:text-slate-600 leading-relaxed">{closedNote}</p>
                      </div>
                    ) : covenant.spent_tx_id ? null : outcomeLock ? (
                      <div className="p-4 sm:p-5 rounded-2xl border border-white/[0.08] bg-[#0c0e14] space-y-2" data-mass-play-note="1">
                        <p className="text-sm font-bold text-white">{othersMayAdd(covenant, address) ? 'Add your own KAS from the live bar' : 'No KAS from other wallets'}</p>
                        <p className="text-xs leading-relaxed text-[#c8c8cc]">
                          {othersMayAdd(covenant, address) ? 'Your wallet made this lock. Choose an amount below.' : depositRefusal(covenant, address)}
                        </p>
                      </div>
                    ) : (redeemPath && !allowTopups) || !othersMayAdd(covenant, address) ? (
                      <div className="p-4 sm:p-5 rounded-2xl border border-white/[0.08] bg-[#0c0e14] space-y-2 light:border-slate-200 light:bg-slate-50" data-new-lock="closed">
                        <p className="text-sm font-bold text-white light:text-slate-900">New lock stays closed</p>
                        <p className="text-xs text-gray-300 light:text-slate-600 leading-relaxed">{othersMayAdd(covenant, address) ? 'This page does not lock more KAS into this covenant. Use the action above for the KAS already locked here.' : depositRefusal(covenant, address)}</p>
                      </div>
                    ) : (
                      <>
                      <div>
                        <label className="block text-xs font-mono text-gray-300 mb-3 uppercase tracking-widest">
                          Amount to Lock (KAS)
                        </label>
                        <input
                          type="number"
                          value={amount}
                          onChange={(e) => setAmount(e.target.value)}
                          placeholder="0.00"
                          step="0.00000001"
                          min="0"
                          className="w-full cyber-input text-2xl sm:text-4xl p-4 sm:p-6 rounded-2xl font-mono placeholder:text-kaspa-green/20"
                        />
                      </div>

                      {address && (
                        <div className="p-4 rounded-xl bg-emerald-500/[0.04] border border-emerald-500/20">
                          <p className="text-xs text-emerald-400 font-mono mb-1">CONNECTED WALLET</p>
                          <p className="text-sm font-mono text-white truncate">{address}</p>
                          {balance !== null && (
                            <p className="text-xs text-gray-200 mt-1">
                              Balance: {(balance / 1e8).toFixed(4)} KAS
                            </p>
                          )}
                        </div>
                      )}

                      <Button
                        variant="kaspa"
                        size="lg"
                        shimmer
                        onClick={handleExecute}
                        disabled={executing}
                        className="w-full uppercase tracking-wide"
                      >
                        {executing ? null : address ? <ShieldCheck size={20} /> : <Lock size={20} />}
                        {executing ? 'Processing...' : address ? 'Sign & Execute' : 'Interact with this covenant'}
                      </Button>

                      {deployUri && (
                        <div className="p-3 rounded-xl bg-black/30 border border-white/5">
                          <p className="text-[10px] uppercase tracking-wider text-gray-400 mb-1">
                            Payment URI - scan or paste it in your Kaspa wallet app (it will not open in this browser)
                          </p>
                          <p className="text-xs text-gray-200 font-mono break-all">
                            {deployUri.slice(0, 60)}...
                          </p>
                        </div>
                      )}

                      <p className="text-center text-xs text-gray-200 font-mono">
                        DIRECT wRPC CONNECTION / NO MIDDLEMEN / NON-CUSTODIAL
                      </p>
                      </>
                    )}
                </>

                <a
                  href={explorerTxUrl(covenant.tx_id, covenant.network)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-center gap-2 text-xs text-gray-300 hover:text-kaspa-green transition-colors font-mono"
                >
                  <ExternalLink size={12} />
                  View on explorer
                </a>

              </div>
            ) : activeTab === 'terminal' ? (
              /* ── Terminal Tab: ONLY the creator sees this (to deploy a custom UI, set the resolution, etc). Regular users never see terminal or settings. ── */
              isCreator ? (
                <div className="-m-6 sm:-m-7">
                  <Suspense fallback={(
                    <div className="p-8 text-center text-sm text-gray-400 light:text-slate-500">
                      Loading creator terminal...
                    </div>
                  )}>
                    <CovexTerminal covenant={covenant} />
                  </Suspense>
                </div>
              ) : (
                <div className="p-8 text-center border border-white/10 rounded-2xl bg-black/30">
                  <Lock size={32} className="mx-auto mb-4 text-amber-400" />
                  <h3 className="text-xl font-bold text-white mb-2">Creator Tools</h3>
                  <p className="text-gray-300 mb-6 max-w-md mx-auto">The advanced terminal (resolution settings, custom UI deployment) is only available to the creator of this covenant.</p>
                </div>
              )
            ) : (
              /* fallback for old builder or other */
              <div className="space-y-6">
                <div>
                  <h3 className="text-sm font-semibold text-white uppercase tracking-widest flex items-center gap-2">
                    <LayoutTemplate size={16} className="text-kaspa-green" />
                    Looks and amount
                  </h3>
                  <p className="text-xs text-gray-400 mt-1">Every Covex interface is built in Studio on this lock.</p>
                </div>
                <Link to={`/covenant/${encodeURIComponent(id)}/studio`} className={`${buttonVariants({ variant: 'kaspa', size: 'lg' })} btn-shimmer w-full`}>
                  Build an interface
                </Link>
              </div>
            )}
          </div>
        </motion.div>
      </div>

      {/* Transparency Notice / custody disclaimer. Lives INSIDE the collapsible
          covenant-details-panel so that a full-width creator-UI covenant (hasCustomSurface)
          shows ONLY the creator site + Read more affordance when Details is collapsed (the
          default); this Covex text wall no longer blocks half the page below the site. For a
          non-custom covenant the panel is always open, so it renders exactly as before. */}
      <div className="glass-panel p-6 mt-8 text-xs text-gray-200 leading-relaxed max-w-3xl mx-auto light:bg-white light:border light:border-slate-200 light:text-slate-600">
        <p className="text-gray-300 font-semibold mb-2 light:text-slate-900">Transparency Notice</p>
        <p>
          This covenant is immutable on the Kaspa BlockDAG. Covex does not create, control, or operate
          it: it only indexes public on-chain data. Every interaction runs non-custodially through your
          own wallet. Verify every transaction detail before you sign.
        </p>
      </div>
      </div>{/* /covenant-details-panel (collapsible chrome wrapper) */}

      {/* Sticky right-rail (desktop) / slide-up bottom sheet (mobile) for the
          covenant's primary action set. The rail routes through the same
          routeCovenantIntent path the inline CTAs already use, so signing /
          stake / spend logic stays in one place. Share opens the same modal as
          the hero pill and the buried header button.

          Also suppressed when hasCustomSurface: the full-width creator site is the
          interaction surface (it carries its own CTAs) and the native interact lives
          inside the Details panel, so a floating "Sign and execute" rail would just
          overlap the site with a label that is meaningless for a display / market
          covenant. The slim top bar carries Share + wallet for that path instead. */}
      {/* Stake UI lives in the creator page. A second fixed bar caused overlapping
          Buy buttons and a nested scrollbar on every custom event. */}
      {!hasCustomSurface && (
        <StickyActionRail
          covenant={covenant}
          onStake={() => {
            if (railSpend) {
              openSpend(railSpend);
              return;
            }
            routeCovenantIntent('interact', null);
          }}
          onShare={() => setShareOpen(true)}
          primaryLabel={showSettledSpend ? 'View spend' : (railSpend ? railSpend.label : (redeemPath ? 'Show the action' : (address ? 'Sign and execute' : 'Interact')))}
          primaryNote={indexedOnly
            ? 'Indexed only. This covenant is on record here, its redeem script is not, so there is nothing to sign from this page.'
            : (depositClosed
              ? closedNote
              : (redeemPath && !railSpend && !allowTopups
                ? 'New lock stays closed. This page does not lock more KAS into this covenant.'
                : null))}
          offerPrimary={Boolean(showSettledSpend || railSpend || (redeemPath && !indexedOnly))}
        />
      )}

      {/* Custom UI Rendering: creator published transparent view (via Fix page).
          Reserved for genuine creator UIs - auto-generated blobs are never framed
          here. Routed through the single creatorSurface switch so a covenant with
          Puck data never doubles up with this legacy iframe. Suppressed when the page
          already leads with the full-bleed creator surface (hasCustomSurface): that
          path is the primary view, so this secondary preview would double-render it. */}
      {creatorSurface === 'iframe' && !hasCustomSurface && (
        <div className="mt-8 w-full">
          <div className="flex items-center gap-3 mb-4">
            <div className="p-2 rounded-xl bg-kaspa-green/10 border border-kaspa-green/30">
              <Code2 size={18} className="text-kaspa-green" />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-white">{covenantDisplayTitle(covenant)}</h3>
              <p className="text-xs text-gray-300 font-mono">INTERACTIVE PREVIEW</p>
            </div>
            <button
              onClick={() => setFullscreenUI(true)}
              aria-label="Open creator preview in fullscreen"
              className="ml-auto px-4 py-2 rounded-xl bg-kaspa-green/10 border border-kaspa-green/30 text-kaspa-green text-xs font-bold hover:bg-kaspa-green/20 transition-all flex items-center gap-2"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M8 3H5a2 2 0 00-2 2v3m18 0V5a2 2 0 00-2-2h-3m0 18h3a2 2 0 002-2v-3M3 16v3a2 2 0 002 2h3"/></svg>
              Fullscreen
            </button>
          </div>
          <div className="rounded-2xl border border-kaspa-green/20 bg-black/50 overflow-hidden w-full">
            <div className="flex items-center gap-2 px-4 py-2 bg-black/40 border-b border-white/5">
              <span className="text-[10px] text-gray-200 font-mono ml-2">{covenantDisplayTitle(covenant)} Preview</span>
            </div>
            <iframe
              src={CREATOR_FRAME_SRC}
              onLoad={(event) => sendCreatorDocument(event.currentTarget, creatorHtmlSnapshot)}
              title="Custom Covenant UI"
              className="w-full border-0 bg-[#06080B]"
              style={{minHeight:'700px',height:'calc(100vh - 300px)'}}
              sandbox="allow-scripts"
            />
          </div>
        </div>
      )}

      {/* New advanced builder layers rendered as interactive UI for all covenant types */}
      {covenant?.custom_ui_config?.layers && covenant.custom_ui_config.layers.length > 0 && (
        <div className="mt-8 w-full">
          <div className="flex items-center gap-3 mb-4">
            <div className="p-2 rounded-xl bg-kaspa-green/10 border border-kaspa-green/30">
              <Layers size={18} className="text-kaspa-green" />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-white">Custom Interactive Design (from Advanced Builder)</h3>
              <p className="text-xs text-gray-300 font-mono">Buttons trigger real wallet actions where possible</p>
            </div>
          </div>
          <div className="relative border border-kaspa-green/20 bg-black/50 rounded-2xl overflow-hidden" style={{width: '100%', maxWidth: 420, height: 260, margin: '0 auto'}}>
            {covenant.custom_ui_config.layers.map((layer, idx) => {
              const style = {
                position: 'absolute',
                left: layer.x,
                top: layer.y,
                width: layer.w,
                height: layer.h,
                border: '1px solid rgba(255,255,255,0.2)',
                background: layer.props.bg || 'rgba(255,255,255,0.08)',
                color: layer.props.color || '#fff',
                fontSize: layer.props.fontSize || 12,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                overflow: 'hidden',
                cursor: layer.type === 'button' ? 'pointer' : 'default'
              };
              const handleAction = () => {
                if (layer.type === 'button' && layer.props.action) {
                  // Legacy layer buttons are intents, just like Puck and custom-code buttons.
                  // Route them through the native reviewed interaction controls instead of
                  // executing the old hardcoded 10 KAS transfer directly from creator UI.
                  routeCovenantIntent(layer.props.action, layer.props.amountKas, layer.props.outcome);
                }
              };
              return (
                <div key={idx} style={style} onClick={handleAction}>
                  {layer.type === 'text' && layer.props.text}
                  {layer.type === 'button' && (
                    <button className="px-3 py-0.5 rounded text-xs font-bold" style={{background: layer.props.bg, color: layer.props.color || '#000'}}>
                      {layer.props.text || 'ACTION'}
                    </button>
                  )}
                  {layer.type === 'image' && layer.props.src && <img src={layer.props.src} alt="" style={{width:'100%',height:'100%',objectFit:'cover'}} />}
                </div>
              );
            })}
          </div>
          <p className="text-[10px] text-center text-gray-500 mt-2">This custom design from the Advanced Builder is now live and interactive for this covenant.</p>
        </div>
      )}

      {/* Fullscreen Modal for Custom UI (genuine creator UIs only) */}
      {fullscreenUI && hasCreatorUI && (
        <div
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/95 backdrop-blur-sm"
          onClick={() => setFullscreenUI(false)}
        >
          <div
            className="relative w-full h-full max-w-[98vw] max-h-[98vh] mx-auto bg-[#0A0A0D] border border-kaspa-green/30 rounded-2xl overflow-hidden shadow-ambient flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between p-4 border-b border-white/5 bg-black/50">
              <div className="flex items-center gap-3">
                <span className="text-sm font-bold text-white">{covenantDisplayTitle(covenant)}: Fullscreen</span>
              </div>
              <button
                onClick={() => setFullscreenUI(false)}
                aria-label="Close fullscreen covenant preview"
                className="p-2 rounded-xl hover:bg-white/5 text-gray-200 hover:text-white transition-colors light:text-slate-600 light:hover:bg-slate-100 light:hover:text-slate-900"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>
              </button>
            </div>
            <iframe
              src={CREATOR_FRAME_SRC}
              onLoad={(event) => sendCreatorDocument(event.currentTarget, creatorHtmlSnapshot)}
              title="Custom Covenant UI Fullscreen"
              className="flex-1 w-full border-0 bg-[#0A0A0D]"
              sandbox="allow-scripts"
            />
          </div>
        </div>
      )}

      {/* Toasts render app-wide top-right via ToastProvider (ToastContext singleton). */}

      {/* Share + Recovery modals live at the TOP LEVEL of the page, never inside the
          collapsible covenant-details-panel. On a creator-UI covenant that panel is
          `hidden` until the visitor opens Details, so a modal nested inside it could be
          toggled open but never paint. Both are fixed-overlay portals (z-[100], self-gate
          on `open`), so they render above the full-bleed creator surface from here. */}
      <PageLockUpdate pageId={id} proposal={pageUpdate} publish={publishLiveLock} />
      <ShareEmbedModal open={shareOpen} onClose={() => setShareOpen(false)} id={id} network={covenant?.network} name={covenant?.name} reality={covenant?.enforcement_reality} />
      <RecoveryKitModal open={recoveryOpen} onClose={() => setRecoveryOpen(false)} covenant={covenant} />

      <DevWalletModal isOpen={walletModalOpen} onClose={() => setWalletModalOpen(false)} />

      {outcomeLock && !emptyCoin ? (
        <MassPlayBar
          lockedKas={lockedIsVerified ? lockedKas : null}
          tipDaa={tipDaa}
          tools={lockTools}
          amount={amount}
          onAmount={setAmount}
          onAdd={() => handleExecute()}
          onAct={(tool) => openSpend(tool)}
          adding={executing || spendBusy}
          connected={Boolean(address)}
          canAdd={othersMayAdd(covenant, address)}
        />
      ) : null}

      <LinkedCovenants theme={covenant?.custom_ui_config?.theme} selfId={id} />
      <SiteTerminal
        layout={hasCustomSurface ? 'sheet' : 'inline'}
        hideDock
        covenant={covenant}
        kit={lockKit}
        disclosure={liveData?.disclosure}
        address={address}
        lockedKas={lockedKas}
        lockedVerified={lockedIsVerified}
        emptyCoin={emptyCoin}
        indexedOnly={indexedOnly}
        tipDaa={tipDaa}
        actions={actions}
        open={terminalOpen}
        onOpenChange={setTerminalOpen}
        onShare={() => setShareOpen(true)}
        onRecover={() => setRecoveryOpen(true)}
        spendBusy={spendBusy}
        spendError={spendError}
        spendStatus={spendStatus}
        raffle={raffleLive}
        followAddress={liveFollow?.address || ''}
        onConnect={async () => {
          if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
            toast.info('Allow pop-ups, then press connect again.');
            return;
          }
          await connect('CovexWeb');
        }}
        onSpend={async (payload) => {
          setSpendError('');
          setSpendBusy(true);
          try {
            const pageAct = String(payload.pageAction || '');
            if (pageAct === 'raffle_buy') {
              await handleRaffleTicketBuy();
              return;
            }
            if (pageAct === 'switch_arm' || pageAct === 'switch_renew' || pageAct === 'switch_owner' || pageAct === 'switch_heir') {
              const act = pageAct === 'switch_arm' ? 'arm' : pageAct === 'switch_renew' ? 'renew' : pageAct === 'switch_heir' ? 'heir' : 'owner';
              markSwitchAct(act);
              await handleSwitchBoard();
              return;
            }
            await submitSpendFromSheet(payload);
          } finally {
            setSpendBusy(false);
          }
        }}
      />

    </div>
  );
}
