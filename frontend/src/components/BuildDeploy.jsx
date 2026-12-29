import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { schnorr } from '@noble/curves/secp256k1';
import { bytesToHex } from '@noble/hashes/utils';
import { Loader2, ShieldCheck, ChevronRight, Clock, Wallet } from '../lib/routeIcons.js';
import { Button } from './ui/Button';
import { useWallet, getCurrentNetwork } from './WalletContext';
import { requireAcceptance } from '../lib/legalGate';
import { buildDeploySignatures } from '../lib/deploySignatures';
// 2026-11-23: the signer loads on demand (like WalletContext), so the entry never
// modulepreloads walletSigner (overlay gate: 'walletSigner' must not be in index.html).
import { intendedDeployRedeemHex, fundingKeyXonly } from '../lib/redeemer/intendedDeployRedeem';
import { apiUrl } from '../lib/apiBase';
import { checkedDelay, ABS_LOCK_KINDS } from '../lib/lockFields.js';
import useNowDaa from './composer/useNowDaa.js';
import { useLockReview, checkFutureLock } from './useLockReview.js';
import { isNowDaaUsable } from '../lib/composer/nowDaa.js';
import { prepareFunding, reviewedFunding, requestDeploySignature, submitPreparedDeploy } from '../lib/deploySubmission.js';
import { readSandboxDraft, writeSandboxDraft } from '../lib/editorDraft';
import { localRecordUnsaved, unsavedRecordMessage } from '../lib/ledger/broadcastRecord';
import {
  DEPLOY_LOCKS, DEFAULT_LOCK_ID, lockById, buildDeploySpec, generatedSecretValues, deployLockIdFromQuery,
  outcomeFundClosed, outputBindingClosed, preparedKindClosed, rosterFundClosed,
} from '../lib/deployLocks';
import { loadAttestorBooking } from '../lib/attestor.js';
import { compiledReceiverBound } from '../lib/receiverBinding';
import { scriptMassReading } from '../lib/scriptMass.js';
import { deployDebitQuote, exactKasFromSompi, fundingAmount } from '../lib/deployQuote';
import CopyButton from './CopyButton';
import { saveDeployedCovenant } from '../lib/studioEntries.js';
import { chessSourceRefusal } from '../lib/chessFence.js';
import { tttSourceRefusal } from '../lib/tttFence.js';
import { APPROVAL_SITE_TIMEOUT_MS } from '../wallet/ext/approvalContract.js';

// Grouped the way a person looks for a lock. An id missing from this map still
// renders, under Lock, so a new release condition cannot vanish from the page.
const LOCK_GROUP = {
  singlesig: 'Key',
  channel: 'Key',
  multisig: 'Key',
  timelock: 'Time',
  relative_timelock: 'Time',
  deadman: 'Time',
  timedecay: 'Time',
  hashlock: 'Secret',
  htlc: 'Secret',
  binary_oracle_select: 'Outcome',
  conditional_pool: 'Outcome',
  parimutuel_bid: 'Outcome',
  winner_bound: 'Destination',
  escrow_bound: 'Destination',
  whitelist: 'Destination',
  keep: 'Destination',
};
const LOCK_GROUP_ORDER = ['Key', 'Time', 'Secret', 'Outcome', 'Destination', 'Script'];

function lockGroup(id) {
  return LOCK_GROUP[id] || 'Script';
}

function fundClosedReason(id) {
  return outputBindingClosed(id) || rosterFundClosed(id) || outcomeFundClosed(id) || preparedKindClosed(id);
}

/**
 * BuildDeploy - the Build page's deploy section (owner directive 2026-08-13:
 * the standalone enforced-deploy step is retired; the SilverScript workspace
 * owns create AND deploy).
 *
 * WHAT THIS GENUINELY DOES: locks the entered KAS into a single-key P2SH
 * covenant controlled by the connected wallet's own key, through the same
 * non-custodial pipeline the old deploy page used: POST /covenant/p2sh/
 * prepare-deploy builds the unsigned funding tx server-side, the funding
 * sighashes are signed HERE, POST /covenant/p2sh/submit-deploy broadcasts.
 *
 * TWO SIGNERS, ONE PIPELINE, both fail closed before anything is broadcast:
 *   - a wallet extension popup (signCovenantDeploy re-derives the tx from
 *     deploy_plan and verifies every signature it hands back);
 *   - the in-browser key (@noble schnorr over the locally rebuilt per-input sighashes,
 *     then verifyDeployBeforeSubmit re-derives the SAME tx from deploy_plan,
 *     asserts every output pays the covenant P2SH or your own change, and
 *     re-verifies each signature against it).
 * The second one is not a nicety. Before the hosted wallet and Firefox Android
 * extension existed, every covenant-signing wallet in the roster was desktop-only. A phone
 * visitor could
 * connect the in-browser key the connect drawer offers them, badged "signs
 * covenant deploys and redeems", and then be refused at this button with "a
 * generated/imported dev wallet signs covenants with its in-browser key, not a
 * popup". This is the only deploy front door in the app; the claim the drawer
 * makes is true because this branch is here.
 *
 * A fresh SilverScript compile is funded from BuildCustomFund (the Fund step
 * above this panel on Build). This panel funds the built-in locks (key,
 * timelock, hashlock,...), each with the unlocking stack Covex knows for it.
 */
// A wallet popup the user never sees (blocked, behind a window, extension hung)
// left the Deploy button spinning FOREVER with no words: the promise from the
// extension simply never settles. Owner report: "this doesnt work". Bound every
// wallet interaction so the flow always ends in either a covenant or a sentence.
const WALLET_SIGN_TIMEOUT_MS = APPROVAL_SITE_TIMEOUT_MS;

// After a successful deploy the builder's next step is ALWAYS the same: build the
// covenant's website so other people can interact with it. The success card stays
// on screen long enough to register (and to copy the redeem script for those who
// want it now - it also remains recoverable from the covenant page), then the
// Studio opens on its own. Owner directive: compile -> deploy -> Studio, without
// hunting for the next button.
const STUDIO_REDIRECT_MS = 4000;

function AttestorHashLoader({ lockId, lockValues, setLockValues }) {
  const [requestId, setRequestId] = useState(() => String(lockValues.attestor_request_id || ''));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  if (lockId !== 'binary_oracle_select') return null;
  async function load() {
    setBusy(true);
    setNote('');
    try {
      const booking = await loadAttestorBooking(requestId);
      setLockValues((prev) => prev !== lockValues ? prev : ({
        ...prev,
        attestor_request_id: booking.requestId || requestId,
        hash_a_hex: booking.hashA,
        hash_b_hex: booking.hashB,
        lock_daa: String(booking.refundBlocks),
      }));
      setNote(booking.question
        ? `${booking.question} Silent-attestor refund ${booking.refundBlocks.toLocaleString()} blocks.`
        : `Hashes loaded. Silent-attestor refund ${booking.refundBlocks.toLocaleString()} blocks.`);
    } catch (error) {
      setNote(error?.message || 'The attestor booking could not be loaded.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-3 rounded-xl border border-white/10 bg-black/20 p-3 space-y-2" data-attestor-loader="1">
      <label className="block text-[10px] uppercase tracking-wider text-[#f7f8fa]" htmlFor="build-attestor-request">
        Attestor request id
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          id="build-attestor-request"
          value={requestId}
          onChange={(e) => setRequestId(e.target.value)}
          placeholder="64 hex characters from a paid booking"
          spellCheck={false}
          autoCapitalize="none"
          className="flex-1 min-w-0 h-9 px-3 rounded-xl border border-white/10 bg-black/30 font-mono text-[12px] text-white outline-none"
        />
        <button type="button" disabled={busy} onClick={load} className="inline-flex min-h-9 items-center rounded-xl bg-kaspa-green px-3 text-[12px] font-bold text-black disabled:opacity-45">
          {busy ? 'Loading' : 'Load hashes'}
        </button>
      </div>
      {note ? <p className="text-[11px] leading-relaxed text-[#f7f8fa]">{note}</p> : null}
    </div>
  );
}

function LockParamFields({ lock, lockValues, setLockValues, onNeedDaa, secretSaved, setSecretSaved }) {
  if (!lock || ((!lock.params || lock.params.length === 0) && !lock.stranding)) return null;
  return (
    <div className="mt-3 space-y-3">
      {lock.params.map((p) => (
        <div key={p.name}>
          <label htmlFor={`build-lock-${p.name}`} className="block text-[10px] uppercase tracking-wider text-[#f7f8fa] light:text-slate-600 mb-1">
            {p.label}
          </label>
          <div className="flex items-center gap-2">
            {p.kind === 'roster' ? (
              <textarea
                id={`build-lock-${p.name}`}
                rows={5}
                spellCheck={false}
                autoComplete="off"
                aria-label={p.label}
                value={lockValues[p.name] || ''}
                onChange={(e) => {
                  const v = e.target.value.toLowerCase().replace(/[^0-9a-z,\s]/g, '');
                  setLockValues((prev) => ({ ...prev, [p.name]: v }));
                }}
                placeholder={p.placeholder}
                className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-white/10 light:border-slate-200 bg-black/30 light:bg-white font-mono text-[12px] text-white light:text-slate-900 placeholder:text-[#f7f8fa]/60 light:placeholder:text-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50"
              />
            ) : (
              <input
                id={`build-lock-${p.name}`}
                type="text"
                inputMode={p.kind === 'secret' || p.kind === 'hex' || p.kind === 'keys' ? 'text' : 'numeric'}
                readOnly={p.kind === 'secret'}
                spellCheck={false}
                autoComplete="off"
                aria-label={p.label}
                maxLength={p.kind === 'hex' ? 64 : undefined}
                value={lockValues[p.name] || ''}
                onChange={(e) => {
                  if (p.kind === 'secret') return;
                  const v = p.kind === 'keys'
                    ? e.target.value.toLowerCase().replace(/[^0-9a-f,\s]/g, '')
                    : p.kind === 'hex'
                      ? e.target.value.replace(/[^0-9a-fA-F]/g, '').toLowerCase()
                      : e.target.value.replace(/[^\d]/g, '');
                  setLockValues((prev) => ({ ...prev, [p.name]: v }));
                }}
                placeholder={p.placeholder}
                className="flex-1 min-w-0 h-9 px-3 rounded-xl border border-white/10 light:border-slate-200 bg-black/30 light:bg-white font-mono text-[12px] text-white light:text-slate-900 placeholder:text-[#f7f8fa]/60 light:placeholder:text-slate-500 outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50"
              />
            )}
            {p.kind === 'secret' && lockValues[p.name] && (
              <CopyButton value={lockValues[p.name]} label="Copy the covenant secret" size={13} />
            )}
          </div>
          {/* A CONTROL, NOT A SENTENCE POINTING AT ONE. The tool this field needs lives in
              the other column and starts collapsed. typeof keeps the component renderable
              without the prop; p.kind === 'daa' selects the absolute timelock only, never the
              relative block count, which must NOT be fed this tool's output. */}
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="text-[11px] text-[#f7f8fa] light:text-slate-500">{p.help}</p>
            {p.kind === 'daa' && typeof onNeedDaa === 'function' && (
              <button
                type="button"
                onClick={onNeedDaa}
                className="inline-flex items-center gap-1 min-h-[36px] text-[11px] font-semibold text-kaspa-green light:text-teal-700 hover:underline"
              >
                <Clock size={11} aria-hidden="true" /> Open the DAA calculator
              </button>
            )}
          </div>
        </div>
      ))}
      {lock.stranding && (
        <label className="flex items-start gap-2 text-[11.5px] text-[#f7f8fa] light:text-slate-700 leading-snug cursor-pointer">
          <input
            type="checkbox"
            checked={secretSaved}
            onChange={(e) => setSecretSaved(e.target.checked)}
            className="mt-0.5 accent-kaspa-green shrink-0"
          />
          <span>
            I have saved this secret. This device hashes it. The prepare request sends the hash.
            The script stores the hash. Without the secret the locked KAS cannot be moved.
          </span>
        </label>
      )}
    </div>
  );
}

// Test fixture only: a build made with --mode fixture can show the deploy result
// from window.__COVEX_FIXTURE_DONE__, so the screen can be checked without a real
// deploy. A production build never reads it.
function fixtureDone() {
  if (import.meta.env.MODE !== 'fixture') return null;
  try { return typeof window !== 'undefined' ? window.__COVEX_FIXTURE_DONE__ || null : null; } catch { return null; }
}

export default function BuildDeploy({ onNeedDaa, onFunded, compiled = null, source = '', onCompiledFundClosed, onCompiledSelected, simple = false, signingPreface = '' }) {
  const navigate = useNavigate();
  const wallet = useWallet();
  const { address, canSignCovenant, covenantSignReason, signCovenantDeploy, isDevMode, devMode, prepareWalletWindow } = wallet;
  // The in-browser key, when one is connected. canSignCovenant is deliberately about a wallet
  // POPUP (covenantSignCapability excludes dev mode by design), so the two capabilities are read
  // separately and OR-ed: on a phone the key is the only one of them that can be present.
  const hasDevKey = !!(isDevMode && devMode?.privateKeyHex);
  const canSign = hasDevKey || canSignCovenant;
  const [stake, setStake] = useState(() => {
    const saved = readSandboxDraft()?.stake || '';
    return /^\d+(\.\d+)?$/.test(saved) ? saved : '';
  });
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState(null); // 'preparing' | 'wallet' | 'localkey' | 'broadcasting'
  const [done, setDone] = useState(fixtureDone); // { tx, p2sh, kas, feeSompi, debitSompi, stakeSompi, redeem_script_hex, secret }
  const [receiptIssue, setReceiptIssue] = useState(null);
  const [pendingSign, setPendingSign] = useState(null);
  const [postDeploySecretSaved, setPostDeploySecretSaved] = useState(false);
  const [autoRedirectCancelled, setAutoRedirectCancelled] = useState(false);
  const [redirectSeconds, setRedirectSeconds] = useState(Math.ceil(STUDIO_REDIRECT_MS / 1000));
  // WHICH COVENANT THIS DEPLOYS. Every lock in DEPLOY_LOCKS is enforced by Kaspa consensus, can be
  // rebuilt in this browser (so the funding tx is checked against a lock we built), and has a
  // working spend path - see lib/deployLocks.js for why all three are required.
  // ?kind= from the Atlas deploy link selects that lock. An unknown token does not.
  const [searchParams] = useSearchParams();
  const requestedKind = (searchParams.get('kind') || '').trim();
  const linkedLockId = deployLockIdFromQuery(requestedKind);
  const [selectedLockId, setLockId] = useState(() => {
    if (linkedLockId && lockById(linkedLockId) && !fundClosedReason(linkedLockId)) return linkedLockId;
    const saved = readSandboxDraft()?.lockId || '';
    if (saved && saved !== 'compiled' && lockById(saved) && !fundClosedReason(saved)) return saved;
    return DEFAULT_LOCK_ID;
  });
  const [browseGroup, setBrowseGroup] = useState(() => lockGroup(selectedLockId) || 'Key');
  const [lockBoot] = useState(() => {
    const secretLockId = (linkedLockId && lockById(linkedLockId))
      ? linkedLockId
      : (readSandboxDraft()?.lockId || '');
    try {
      return { values: generatedSecretValues(secretLockId) || {}, error: null };
    } catch (e) {
      return { values: {}, error: e && e.message ? e.message : String(e) };
    }
  });
  // Read only the original public link once. A slow booking response must
  // never replace an edited lock or a quoted set of parameters.
  const [initialLock] = useState(() => {
    const request = String(searchParams.get('request') || '').trim();
    const hashA = String(searchParams.get('hash_a') || searchParams.get('hash_a_hex') || '').trim().toLowerCase();
    const hashB = String(searchParams.get('hash_b') || searchParams.get('hash_b_hex') || '').trim().toLowerCase();
    const seq = String(searchParams.get('lock_daa') || '').trim();
    return {
      request: linkedLockId === 'binary_oracle_select' ? request : '',
      values: {
        ...lockBoot.values,
        ...(hashA ? { hash_a_hex: hashA } : {}),
        ...(hashB ? { hash_b_hex: hashB } : {}),
        ...((request || hashA || hashB) && seq ? { lock_daa: seq } : {}),
        ...(request ? { attestor_request_id: request } : {}),
      },
    };
  });
  const [lockValues, setLockValues] = useState(initialLock.values);
  // A funded covenant opens Studio: keep it on this device with origin 'deploy'.
  // Source, redeem, and entries only, never a key or the secret.
  // saveDeployedCovenant records origin: 'deploy' once per transaction.
  const savedFor = useRef(null);
  useEffect(() => {
    if (!done?.tx || savedFor.current === done.tx) return;
    savedFor.current = done.tx;
    if (saveDeployedCovenant(done, source)) onFunded?.(done);
  }, [done, source, onFunded]);
  useEffect(() => {
    if (!initialLock.request) return;
    let active = true;
    loadAttestorBooking(initialLock.request).then((booking) => {
      if (!active) return;
      setLockValues((prev) => prev !== initialLock.values ? prev : ({
        ...prev,
        attestor_request_id: booking.requestId || initialLock.request,
        hash_a_hex: booking.hashA,
        hash_b_hex: booking.hashB,
        lock_daa: String(booking.refundBlocks),
      }));
    }).catch(() => {});
    return () => { active = false; };
  }, [initialLock]);
  const [secretSaved, setSecretSaved] = useState(false);
  // Confirmation is bound to one redeem hex. A later compile with different
  // bytes does not inherit a checkbox the person ticked for the previous script.
  const [witnessSavedFor, setWitnessSavedFor] = useState('');
  const [error, setError] = useState(lockBoot.error || (linkedLockId && fundClosedReason(linkedLockId)) || null);
  // The live tip, used ONLY to refuse a timelock that is already in the past. Read from the same
  // /status field the DAA calculator anchors on; when it is unavailable the check simply does not
  // run, because refusing a deploy over a failed status poll would be worse than allowing it.
  const net = getCurrentNetwork();
  const absolute = ABS_LOCK_KINDS.includes(selectedLockId);
  const tip = useNowDaa(absolute && !done, net);
  const currentDaa = isNowDaaUsable(tip) ? tip.nowDaa : null;
  const form = useMemo(() => ({ selectedLockId, stake, lockValues, secretSaved, hasDevKey, source }),
    [selectedLockId, stake, lockValues, secretSaved, hasDevKey, source]);
  const review = useLockReview(wallet, net, form);
  const artifact = compiled && compiled.result;
  const compiledFresh = !!(
    artifact
    && artifact.language === 'silverscript'
    && artifact.script_hex
    && compiled.compiledFor === source
    && !compiled.stale
  );
  // Compile success is not a spend proof. Deploy of these bytes stays closed
  // until Run on the engine passes and the person confirms the recovery material.
  const receiverBound = compiledReceiverBound(source);
  const compiledScript = compiledFresh ? String(artifact.script_hex).trim().toLowerCase() : '';
  const massHex = artifact?.script_hex && compiled?.compiledFor === source && !compiled.stale
    ? String(artifact.script_hex)
    : '';
  const massReading = useMemo(
    () => (massHex ? scriptMassReading({ redeemHex: massHex }) : null),
    [massHex],
  );
  const witnessSaved = Boolean(compiledScript) && witnessSavedFor === compiledScript;
  // A fresh compile is a choice on this form. It does not replace the lock the
  // page opened on. The sample that only counts outputs has no key, and arming
  // it because a compile succeeded would fund a redeem this page cannot spend.
  const lockId = selectedLockId === 'compiled' && compiledFresh
    ? 'compiled'
    : (selectedLockId === 'compiled' ? DEFAULT_LOCK_ID : selectedLockId);
  const lock = lockId === 'compiled'
    ? { params: [], stranding: false, label: 'compiled' }
    : (lockById(lockId) || DEPLOY_LOCKS[0]);
  const ownerXonly = useMemo(() => {
    if (!address) return '';
    try { return fundingKeyXonly(address); } catch { return ''; }
  }, [address]);
  const lockConfigIssue = useMemo(() => {
    if (lockId === 'compiled') return '';
    try {
      checkedDelay(buildDeploySpec(lockId, lockValues, { currentDaa, ownerXonly }));
      return '';
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      if (/Connect Covex Wallet so this lock lists your key/.test(msg)) return '';
      return msg;
    }
  }, [lockId, lockValues, currentDaa, ownerXonly]);
  const compiledFundClosed = false;
  const compiledSelected = lockId === 'compiled';
  useEffect(() => {
    writeSandboxDraft({ stake, lockId: selectedLockId });
  }, [stake, selectedLockId]);
  useEffect(() => {
    if (typeof onCompiledFundClosed === 'function') onCompiledFundClosed(compiledFundClosed);
  }, [compiledFundClosed, onCompiledFundClosed]);
  useEffect(() => {
    if (typeof onCompiledSelected === 'function') onCompiledSelected(compiledSelected);
  }, [compiledSelected, onCompiledSelected]);

  function chooseLock(id) {
    const closed = fundClosedReason(id);
    if (closed) {
      setError(closed);
      return;
    }
    setLockId(id);
    setSecretSaved(false);
    setError(null);
    setPendingSign(null);
    if (id !== 'compiled') setBrowseGroup(lockGroup(id));
    try {
      setLockValues(generatedSecretValues(id) || {});
    } catch (e) {
      setLockValues({});
      setError(e && e.message ? e.message : String(e));
    }
  }
  // The auto-redirect timer dies with the component: if the user walks somewhere
  // else during the pause, being yanked to the Studio from another page would be
  // the tool overruling a choice they just made.
  const redirectTimer = useRef(null);
  const redirectTicker = useRef(null);
  useEffect(() => {
    clearTimeout(redirectTimer.current);
    clearInterval(redirectTicker.current);
    if (!done || !done.tx || done.secret || autoRedirectCancelled) return undefined;

    redirectTicker.current = setInterval(() => {
      setRedirectSeconds((seconds) => Math.max(1, seconds - 1));
    }, 1000);
    redirectTimer.current = setTimeout(
      () => navigate(`/covenant/${encodeURIComponent(done.tx)}/studio?fresh=1`),
      STUDIO_REDIRECT_MS,
    );

    return () => {
      clearTimeout(redirectTimer.current);
      clearInterval(redirectTicker.current);
    };
  }, [autoRedirectCancelled, done, navigate]);

  // A secret-bearing covenant cannot be recovered from the chain. Protect the only
  // copy shown after deploy from reloads and browser Back until the creator explicitly
  // confirms it is stored. Back cannot be cancelled by the History API, so a declined
  // warning moves forward to the success card again.
  useEffect(() => {
    if (!done?.secret || postDeploySecretSaved || typeof window === 'undefined') return undefined;
    let restoringHistory = false;
    const warning = 'The covenant recovery secret has not been confirmed as saved. Leaving now can make the locked KAS unrecoverable.';
    const beforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = warning;
      return warning;
    };
    const onPopState = () => {
      if (restoringHistory) {
        restoringHistory = false;
        return;
      }
      if (window.confirm(warning)) return;
      restoringHistory = true;
      window.history.forward();
    };
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('popstate', onPopState);
    };
  }, [done?.secret, postDeploySecretSaved]);

  async function deploy() {
    if (busy || receiptIssue || pendingSign) return;
    setError(null);
    const closed = outputBindingClosed(lockId) || rosterFundClosed(lockId) || outcomeFundClosed(lockId) || preparedKindClosed(lockId);
    if (closed) { setError(closed); return; }
    // WHAT THE BUILDER CAN FIX WITHOUT LEAVING THIS CARD COMES FIRST. Everything from here to the
    // legal gate is a pure check on what is typed on screen, so a mistyped DAA score is answered
    // with "pick a later score" immediately, rather than after a consent modal and a wallet
    // connection that were never the problem. Ordering this the other way round made the lock
    // parameters unreachable for anyone without a wallet connected: they were told to connect one,
    // and connecting it did not fix what was actually wrong.
    // Derive the selected lock here. A fixed { kind: 'singlesig' } would ignore the user's choice.
    let stakeKas, stakeSompi, redeemSpec;
    try {
      ({ stakeKas, stakeSompi } = fundingAmount(stake));
      if (lockId === 'compiled') {
        // ChessMatch and ChessTimeout never take KAS, even after compiled funding opens.
        const chessFenced = chessSourceRefusal(source);
        if (chessFenced) { setError(chessFenced); return; }
        const tttFenced = tttSourceRefusal(source);
        if (tttFenced) { setError(tttFenced); return; }
        setError('Fund a compiled script with Deploy on Kaspa. This panel funds the built-in locks.');
        return;
      } else {
        let ownerXonly = '';
        if (address) {
          try { ownerXonly = fundingKeyXonly(address); } catch { ownerXonly = ''; }
        }
        redeemSpec = buildDeploySpec(lockId, lockValues, { currentDaa, ownerXonly });
        checkedDelay(redeemSpec);
      }
    } catch (e) {
      setError(e && e.message ? e.message : String(e));
      return;
    }
    // The stranding guard, checked here as well as disabling the button: a hashlock whose secret
    // was never written down is KAS nobody can ever move, including the person deploying it.
    if (lock.stranding && !secretSaved) {
      setError('Save the covenant secret somewhere safe and tick the box first. Without it this covenant can never be opened, by anyone.');
      return;
    }
    // NO SIGNER, NO DEPLOY, ANSWERED BEFORE THE LEGAL GATE. This is as pure a read as the
    // three checks above it, and nothing about it is fixable by accepting terms. Connecting a
    // wallet is itself gated (WalletContext.connectWallet and connectDevMode both call
    // requireAcceptance), so a truthy `address` already means the acknowledgment was given and
    // the gate below is a no-op microtask for anyone who can actually reach the chain.
    //
    // Ordered the other way round, the modal could only ever open for the visitor it was
    // useless to: a one-time legal acknowledgment demanded for a deploy that is refused on the
    // very next line. The wallet-less visitor got the paperwork and none of the deploy.
    if (!address || !canSign) {
      setError(covenantSignReason || 'Connect a covenant-signing wallet (top right) to deploy.');
      return;
    }
    let request;
    const deadline = absolute ? redeemSpec.lock_daa : null;
    try {
      request = review.begin({ tip, deadline });
      setBusy(true);
      if (!(await requireAcceptance())) {
        setError('Deploying needs the one-time acknowledgment of how Covex works.');
        return;
      }
      request.requireCurrent();
      if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
        setError('Your browser blocked the wallet window. Allow pop-ups for covex.studio, then press Deploy again.');
        return;
      }
      setPhase('preparing');
      if (redeemSpec.kind === 'parimutuel_bid') {
        const key = fundingKeyXonly(address);
        const legs = redeemSpec.side === 0 ? redeemSpec.participants.yes : redeemSpec.participants.no;
        const listed = Array.isArray(legs) && legs.some((leg) => leg.xonly_hex === key && leg.stake_sompi === stakeSompi);
        if (!listed) {
          setError('The amount you lock has to match your own key on the side you chose. Add that key and that sompi amount to the roster.');
          return;
        }
        redeemSpec = { ...redeemSpec, stake_sompi: stakeSompi };
      }
      let intendedRedeemHex;
      try {
        intendedRedeemHex = intendedDeployRedeemHex(redeemSpec, fundingKeyXonly(address));
      } catch (e) {
        setError(e && e.message ? e.message : String(e));
        return;
      }
      const prep = await prepareFunding(apiUrl('/covenant/p2sh/prepare-deploy'), {
        network: net, deployer_addr: address, stake_kas: stakeKas, redeem: redeemSpec,
      }, request);
      request.requireCurrent();
      const intent = { signerXonly: fundingKeyXonly(address), intendedRedeemHex, deployerAddress: address, stakeSompi, creatorFunding:true };
      const { txid, transaction } = reviewedFunding(prep, intent);
      const quote = deployDebitQuote(prep.deploy_plan, stakeSompi, transaction);
      setPendingSign({
        prep, intent, txid, deadline, scope: review.scope,
        stakeSompi,
        stakeKas,
        feeSompi: quote.feeSompi,
        changeSompi: quote.changeSompi,
        platformSompi: quote.platformSompi,
        debitSompi: quote.debitSompi,
        p2sh: prep.p2sh_address,
        lockLabel: lock.label,
        lockCondition: lock.condition,
        arbitraryCompiled: lockId === 'compiled',
        secret: lock.stranding ? (lockValues.preimage_hex || null) : null,
      });
    } catch (e) {
      setError(e.message || 'The funding plan could not be prepared.');
    } finally {
      if (request) {
        request.finish();
        setBusy(false);
        setPhase(null);
      }
    }
  }

  async function signQuotedDeploy() {
    const quoted = pendingSign;
    if (!quoted || busy || receiptIssue) return;
    setError(null);
    let request;
    let timer;
    try {
      if (quoted.scope !== review.scope || !canSign) {
        setPendingSign(null);
        throw new Error('The account, network or lock changed. Check the details and get a new quote.');
      }
      request = review.begin({ tip, deadline: quoted.deadline });
      setBusy(true);
      const { prep, intent, stakeSompi } = quoted;
      const { intendedRedeemHex } = intent;
      const refreshed = reviewedFunding(prep, intent);
      if (refreshed.txid !== quoted.txid) {
        setPendingSign(null);
        throw new Error('The inputs changed after this quote. Review a new plan.');
      }
      const again = deployDebitQuote(prep.deploy_plan, stakeSompi, refreshed.transaction);
      if (again.changeSompi !== quoted.changeSompi || again.feeSompi !== quoted.feeSompi || again.debitSompi !== quoted.debitSompi || prep.p2sh_address !== quoted.p2sh) {
        setError('The fee changed after it was shown. Nothing was signed.');
        setPendingSign(null);
        return;
      }
      if (typeof prepareWalletWindow === 'function' && !prepareWalletWindow()) {
        setError('Your browser blocked the wallet window. Allow pop-ups for covex.studio, then press Sign and broadcast again.');
        return;
      }
      let signatures;
      if (hasDevKey) {
        // IN-BROWSER KEY STRATEGY (the path that works with no extension, so the only one a
        // phone has). The key signs each funding input's own sighash locally and never leaves
        // this device: a "lock any amount" deploy can pull several of the deployer's UTXOs, and
        // every one of them is the deployer's, so the same key signs them all.
        setPhase('localkey');
        const myKey = devMode.privateKeyHex;
        const myXonly = bytesToHex(schnorr.getPublicKey(myKey));
        if (prep.signer_xonly && prep.signer_xonly !== myXonly) {
          setError('The connected key does not match the funding address. Reconnect the wallet that owns the funds.');
          return;
        }
        const verifyOpts = {
          signerXonly: myXonly,
          intendedRedeemHex,
          deployerAddress: address,
          stakeSompi,
        };
        try {
          // VERIFY, THEN SIGN. deployLocalSighashes rebuilds the funding transaction from the
          // locally built lock, this address and this amount, and returns the digests of THAT
          // transaction, refusing outright if the response describes anything else. The key then
          // signs those digests. It used to sign prep.inputs[i].sighash - 32 bytes chosen by the
          // server - and only check afterwards, which meant a response that omitted deploy_plan
          // had already obtained a valid signature by this key over a transaction of its own
          // authorship. Signing only what we rebuilt removes that possibility rather than
          // detecting it late.
          const { verifyDeployBeforeSubmit, deployLocalSighashes } = await import('../lib/redeemer/walletSigner.js');
          request.requireCurrent();
          const localSighashes = deployLocalSighashes(prep, verifyOpts);
          signatures = await requestDeploySignature(() => buildDeploySignatures(
            localSighashes.map((sighash, index) => ({ index, sighash })),
            (sh) => schnorr.sign(sh, myKey),
          ), prep, intent);
          // The gate still runs, on the signatures actually about to be submitted: the pure
          // output check, the coverage check, and the per-input cryptographic bind. Passing
          // serverSighashes makes it also assert the transaction the server stored is the one it
          // described, which is a different fact from "my signature is over my transaction".
          await verifyDeployBeforeSubmit(prep.deploy_plan, signatures, {
            ...verifyOpts,
            serverSighashes: prep.inputs,
          });
        } catch (e) {
          setError(e && e.message ? e.message : String(e));
          return;
        }
      } else {
        let walletRes;
        try {
          setPhase('wallet');
          walletRes = await Promise.race([
            requestDeploySignature(signCovenantDeploy, prep, { ...intent, signal: request.signal }),
            new Promise((_, reject) => {
              timer = setTimeout(() => {
                review.cancel();
                reject(new Error('The wallet did not respond in time. Unlock it and check the approval window.'));
              }, WALLET_SIGN_TIMEOUT_MS);
            }),
          ]);
        } catch (e) {
          setError(`Wallet could not sign this deploy: ${e && e.message ? e.message : e}`);
          return;
        }
        clearTimeout(timer);
        signatures = walletRes.signatures;
      }
      await request.checkReturn();
      setPhase('broadcasting');
      const sub = await submitPreparedDeploy(apiUrl('/covenant/p2sh/submit-deploy'), prep, intent, signatures, request);
      setPendingSign(null);
      if (localRecordUnsaved(sub)) {
        setReceiptIssue(unsavedRecordMessage(sub.deploy_tx_id));
        return;
      }
      const covenantId = sub.deploy_tx_id;
      setPostDeploySecretSaved(false);
      setAutoRedirectCancelled(false);
      setRedirectSeconds(Math.ceil(STUDIO_REDIRECT_MS / 1000));
      setDone({
        network: net,
        tx: covenantId,
        p2sh: sub.p2sh_address,
        kas: quoted.stakeKas,
        stakeSompi: quoted.stakeSompi,
        feeSompi: quoted.feeSompi,
        changeSompi: quoted.changeSompi,
        platformSompi: quoted.platformSompi,
        debitSompi: quoted.debitSompi,
        redeem_script_hex: sub.redeem_script_hex || prep.redeem_script_hex || null,
        lockLabel: quoted.lockLabel,
        lockCondition: quoted.lockCondition,
        arbitraryCompiled: quoted.arbitraryCompiled,
        // Carried into the success card so the secret is still on screen AFTER the deploy, when
        // the covenant it opens actually exists. It is never sent anywhere from here.
        secret: quoted.secret,
      });
    } catch (e) {
      if (e.outcomeUnknown) {
        setPendingSign(null);
        setReceiptIssue(e.message);
      } else {
        setError(e.message || 'The wallet could not complete this request.');
      }
    } finally {
      clearTimeout(timer);
      if (request) {
        request.finish();
        setBusy(false);
        setPhase(null);
      }
    }
  }

  function downloadRecoveryRecord() {
    if (!done?.secret) return;
    const record = {
      format: 'covex-covenant-recovery-v1',
      network: done.network || net,
      created_at: new Date().toISOString(),
      deploy_tx_id: done.tx,
      covenant_address: done.p2sh,
      locked_kas: done.kas,
      redeem_script_hex: done.redeem_script_hex,
      covenant_secret: done.secret,
    };
    const blob = new Blob([`${JSON.stringify(record, null, 2)}\n`], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `covex-covenant-recovery-${String(done.tx).slice(0, 16)}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  const groupedLocks = DEPLOY_LOCKS
    .filter((l) => !fundClosedReason(l.id))
    .map((l) => ({ lock: l, group: lockGroup(l.id) }));
  const visibleGroups = LOCK_GROUP_ORDER.filter((group) => groupedLocks.some((item) => item.group === group));
  const activeGroup = visibleGroups.includes(browseGroup) ? browseGroup : (visibleGroups[0] || 'Key');
  const visibleLocks = groupedLocks.filter((item) => item.group === activeGroup).map((item) => item.lock);
  const locksForList = simple ? groupedLocks.map((item) => item.lock) : visibleLocks;
  const fundedLabel = lockId === 'compiled' ? 'This compiled SilverScript' : lock.label;
  const outputClosed = outputBindingClosed(lockId);
  const rosterClosed = rosterFundClosed(lockId);
  const outcomeClosed = outcomeFundClosed(lockId);
  const preparedClosed = preparedKindClosed(lockId);
  const bindingClosed = outputClosed || rosterClosed || outcomeClosed || preparedClosed;
  const fundedOffscreen = lockId !== 'compiled' && activeGroup !== lockGroup(lockId);
  const compiledName = (artifact && artifact.contract_name) || 'the compiled contract';
  const compiledBytes = compiledFresh ? Math.floor(String(artifact.script_hex).length / 2) : 0;
  const compiledDetail = !compiledFresh
    ? 'Compile the editor first. This choice stays closed until a SilverScript compile is ready. Deploy funds the lock selected below.'
    : lockId === 'compiled'
      ? `Names the P2SH of ${compiledName} (${compiledBytes} byte redeem). Fund it with Deploy on Kaspa.`
      : `This choice names the P2SH of ${compiledName} (${compiledBytes} byte redeem). Fund it with Deploy on Kaspa.`;

  if (receiptIssue) {
    return <section role="alert" className="break-all rounded-xl border border-amber-500/40 p-4 text-sm">
      {receiptIssue} Check your wallet before funding another lock.
    </section>;
  }

  if (pendingSign) {
    let quoteIssue = '';
    if (pendingSign.scope !== review.scope) quoteIssue = 'The lock, account or network changed. Go back and request a new quote.';
    else if (!busy) {
      try { checkFutureLock(tip, net, pendingSign.deadline); }
      catch (e) { quoteIssue = e.message; }
    }
    const amountText = exactKasFromSompi(pendingSign.stakeSompi);
    const feeText = exactKasFromSompi(pendingSign.feeSompi);
    const debitText = exactKasFromSompi(pendingSign.debitSompi);
    return (
      <section className="rounded-2xl border border-white/15 bg-[#12161e] light:border-slate-200 light:bg-white p-4 sm:p-5" data-deploy-quote="card">
        <h2 className="text-sm font-bold text-white light:text-slate-900 mb-2">Fee before you sign</h2>
        <p className="text-[12px] text-[#f7f8fa] light:text-slate-700 leading-relaxed mb-3">
          {phase === 'broadcasting' ? 'Submitting the signed transaction' : busy ? 'Checking wallet approval' : 'The debit is the locked amount plus the network fee.'}
        </p>
        <div className="space-y-1.5 font-mono text-[11px] text-[#f7f8fa] light:text-slate-700">
          <div className="break-all">{pendingSign.scope.net}, {pendingSign.intent.deployerAddress}</div>
          <div>{pendingSign.lockLabel}{pendingSign.deadline ? `, DAA ${pendingSign.deadline}` : ''}</div>
          <div data-deploy-quote="amount">amount {amountText} KAS</div>
          <div data-deploy-quote="fee">Network fee {feeText} KAS</div>
          <div data-deploy-quote="platform">Platform charge {exactKasFromSompi(pendingSign.platformSompi)} KAS</div>
          <div data-deploy-quote="change">Change to your wallet {exactKasFromSompi(pendingSign.changeSompi)} KAS</div>
          <div data-deploy-quote="debit">debit {debitText} KAS</div>
          <div className="break-all" data-deploy-quote="p2sh">covenant {pendingSign.p2sh}</div>
        </div>
        {quoteIssue && <p role="alert" className="mt-2 text-sm">{quoteIssue}</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={signQuotedDeploy}
            disabled={busy || Boolean(quoteIssue)}
            data-sign-deploy="true"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-kaspa-green px-3.5 py-2 text-[12.5px] font-bold text-black disabled:cursor-not-allowed disabled:opacity-45"
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : null} Sign and broadcast
          </button>
          <button
            type="button"
            onClick={() => { if (busy) review.cancel(); else { setPendingSign(null); setError(null); } }}
            disabled={phase === 'broadcasting'}
            className="inline-flex min-h-11 items-center rounded-xl border border-white/15 px-3.5 py-2 text-[12.5px] font-semibold text-[#f7f8fa] light:text-slate-800 disabled:opacity-45"
          >
            {busy ? 'Cancel' : 'Back'}
          </button>
        </div>
        {error && (
          <div className="mt-2.5 rounded-xl border border-amber-500/40 bg-amber-500/[0.08] px-3 py-2 text-[12px] leading-relaxed text-amber-200 light:text-amber-800 break-words" role="alert">
            {error}
          </div>
        )}
      </section>
    );
  }

  if (done) {
    return (
      <section className="rounded-2xl border border-white/15 bg-[#12161e] light:border-slate-200 light:bg-white p-4 sm:p-5">
        <div className="flex items-center gap-2 mb-2">
          <ShieldCheck size={15} className="text-kaspa-green light:text-emerald-700" />
          <h2 className="text-sm font-bold text-white light:text-slate-900">Covenant deployed</h2>
        </div>
        {done.arbitraryCompiled ? (
          <p className="text-[12px] text-[#f7f8fa] light:text-slate-700 leading-relaxed mb-2">
            {exactKasFromSompi(done.stakeSompi)} KAS locked. Recovery depends on every condition and witness required by the compiled redeem script. Covex does not assemble a recovery stack for arbitrary compiled SilverScript. Save the source, redeem script, parameters, and required witness data, and prove a spend path before funding another covenant.
          </p>
        ) : (
          <p className="text-[12px] text-[#f7f8fa] light:text-slate-700 leading-relaxed mb-2">
            {exactKasFromSompi(done.stakeSompi)} KAS locked. Release condition: {done.lockCondition || 'See the deployed redeem script and saved parameters.'} Save
            the redeem script; with it{done.secret ? ', the secret below' : ''} and every required witness you can
            claim even if Covex is offline.
          </p>
        )}
        {/* The secret survives the deploy on screen, because this is the first moment there is
            actually something it opens. It is shown in full, not truncated: a half-copied secret
            is the same as a lost one. */}
        {done.secret && (
          <div className="mb-3 rounded-xl border border-amber-400/40 bg-amber-400/[0.06] light:bg-amber-50 p-3">
            <div className="text-[10px] uppercase tracking-wider text-amber-300 light:text-amber-800 mb-1">
              Covenant secret - save it now
            </div>
            <div className="flex items-start gap-1.5">
              <code className="flex-1 min-w-0 font-mono text-[10.5px] break-all text-[#f7f8fa] light:text-slate-900">{done.secret}</code>
              <CopyButton value={done.secret} label="Copy the covenant secret" size={12} />
            </div>
            <button
              type="button"
              onClick={downloadRecoveryRecord}
              className="mt-2 min-h-11 w-full rounded-lg border border-amber-300/30 bg-amber-300/10 px-3 py-2 text-left text-[12px] font-semibold text-amber-100 transition-colors hover:bg-amber-300/15 light:text-amber-950"
            >
              Download recovery record
            </button>
            <label className="mt-2 flex min-h-11 cursor-pointer items-start gap-2 rounded-lg p-2 text-[12px] leading-relaxed text-amber-100 light:text-amber-950">
              <input
                type="checkbox"
                checked={postDeploySecretSaved}
                onChange={(event) => setPostDeploySecretSaved(event.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-kaspa-green"
              />
              <span>I saved the full secret and redeem script somewhere I can recover later.</span>
            </label>
          </div>
        )}
        <div className="space-y-1.5 font-mono text-[11px] text-[#f7f8fa] light:text-slate-700">
          <div className="flex items-center gap-1 min-w-0" data-deploy-receipt="txid">
            <span className="text-[#f7f8fa] shrink-0">transaction</span>
            {done.tx ? (
              <>
                <span className="truncate" title={done.tx}>{done.tx}</span>
                <CopyButton value={done.tx} label="Copy transaction id" size={11} />
              </>
            ) : (
              <span className="font-sans text-[11px] leading-relaxed">The broadcast answer did not include a transaction id. Check the covenant address on an explorer before deploying again.</span>
            )}
          </div>
          <div data-deploy-receipt="amount">amount {exactKasFromSompi(done.stakeSompi)} KAS</div>
          <div data-deploy-receipt="fee">Network fee {exactKasFromSompi(done.feeSompi)} KAS</div>
          {done.platformSompi != null && <div data-deploy-receipt="platform">Platform charge {exactKasFromSompi(done.platformSompi)} KAS</div>}
          {done.changeSompi != null && <div data-deploy-receipt="change">Change to your wallet {exactKasFromSompi(done.changeSompi)} KAS</div>}
          <div data-deploy-receipt="debit">debit {exactKasFromSompi(done.debitSompi)} KAS</div>
          <div className="flex items-center gap-1 min-w-0" data-deploy-receipt="p2sh">
            <span className="text-[#f7f8fa] shrink-0">covenant</span>
            <span className="truncate" title={done.p2sh}>{done.p2sh}</span>
            <CopyButton value={done.p2sh} label="Copy covenant address" size={11} />
          </div>
          {done.redeem_script_hex && (
            <div className="flex items-center gap-1 min-w-0">
              <span className="text-[#f7f8fa] shrink-0">redeem script</span>
              <span className="truncate" title={done.redeem_script_hex}>{done.redeem_script_hex.slice(0, 24)}...</span>
              <CopyButton value={done.redeem_script_hex} label="Copy redeem script" size={11} />
            </div>
          )}
        </div>
        <div data-studio-prompt="true">
        <button
          type="button"
          onClick={() => { if (done.tx) navigate(`/covenant/${encodeURIComponent(done.tx)}/studio?fresh=1`); }}
          disabled={Boolean((done.secret && !postDeploySecretSaved) || !done.tx)}
          className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-kaspa-green px-3.5 py-2 text-[12.5px] font-bold text-black transition-colors hover:bg-kaspa-green/90 disabled:cursor-not-allowed disabled:opacity-45"
        >
          Open in Studio <ChevronRight size={14} />
        </button>
        {done.secret ? (
          <p className="mt-2 text-[11px] text-[#f7f8fa] light:text-slate-600" role="status">
            Studio stays paused until you confirm the recovery secret is safe.
          </p>
        ) : autoRedirectCancelled ? (
          <p className="mt-2 text-[11px] text-[#f7f8fa] light:text-slate-600" role="status">
            Automatic opening paused. Your deployed covenant is safe.
          </p>
        ) : (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-[11px] text-[#f7f8fa] light:text-slate-600" role="status">
            <span>Opening Studio in {redirectSeconds} second{redirectSeconds === 1 ? '' : 's'}.</span>
            <button
              type="button"
              onClick={() => setAutoRedirectCancelled(true)}
              className="min-h-11 rounded-lg px-2 font-semibold text-[#f7f8fa] underline decoration-white/30 underline-offset-4 hover:text-white light:text-slate-800"
            >
              Stay here
            </button>
          </div>
        )}
        </div>
      </section>
    );
  }

  const CLOSED_ROWS = [
    ...DEPLOY_LOCKS.filter((l) => fundClosedReason(l.id)).map((l) => [l.label, fundClosedReason(l.id)]),
    ['Resolver and winner', 'This lock needs a resolver signature. Covex holds no resolver key.'],
    ['Resolver escrow', 'This lock needs a resolver signature. Covex holds no resolver key.'],
    ['Resolver payout or refund', 'This lock needs a resolver signature. A refund, when the script has one, is on Recover.'],
    ['Resolver escrow or refund', 'This lock needs a resolver signature. A refund, when the script has one, is on Recover.'],
    ['Proof escrow', 'Covex does not accept a proof, so this page cannot fund a proof lock.'],
  ];

  // Why Deploy is unavailable, read from the same conditions as its disabled prop.
  // Shown under the button on Build so a greyed button always says why.
  const deployReason = busy
    ? ''
    : compiledFundClosed
      ? 'This compiled choice stays closed on this page.'
      : bindingClosed
        ? 'This lock stays closed on this page.'
        : lockConfigIssue
          ? 'Fill in the lock fields above first.'
          : !stake
            ? 'Enter an amount to lock first.'
            : (lockId !== 'compiled' && !secretSaved && lock.stranding)
              ? 'Check the secret box on this lock first.'
              : '';

  const deployButton = (
    <Button
      size={simple ? 'lg' : 'sm'}
      shimmer={simple}
      onClick={deploy}
      disabled={busy || Boolean(bindingClosed) || Boolean(lockConfigIssue) || !stake || (lockId !== 'compiled' && lock.stranding && !secretSaved) || compiledFundClosed}
      aria-describedby={simple && deployReason ? 'build-deploy-reason' : undefined}
      className={simple ? 'covex-build-cta covex-deploy-cta h-14 w-full rounded-2xl text-[16px] font-bold' : 'shrink-0 gap-1.5'}
    >
      {busy ? <Loader2 size={14} className="animate-spin" /> : null} {compiledFundClosed ? 'Stays closed' : 'Deploy'}
    </Button>
  );

  const signingNotes = (
      <ul className={`${simple ? 'mt-3' : 'mb-4'} space-y-1.5 text-[11.5px] leading-relaxed text-[#f7f8fa] light:text-slate-600`}>
        <li className="flex gap-2">
          
          <span>
            A wallet extension signs it in a popup, or the in-browser signer handles the key in
            current-page memory. <span className="text-[#f7f8fa] light:text-slate-700">Covex servers and the operator never receive or store the key.</span>
          </span>
        </li>
        <li className="flex gap-2">
          
          <span>
            {compiledFresh
              ? lockId === 'compiled'
                ? 'A fresh compile is ready. Fund it with Deploy on Kaspa.'
                : <>A fresh compile is ready. Fund it with Deploy on Kaspa. This panel funds the lock selected below.</>
              : <>Compile SilverScript first to fund your own covenant. Deploy funds the lock selected below. <span className="text-[#f7f8fa] light:text-slate-700">The chain enforces only the redeem that this deploy posts.</span></>}
          </span>
        </li>
      </ul>
  );

  return (
    <section className={`min-w-0 rounded-3xl border border-white/[0.08] light:border-slate-200 bg-[#10131a] light:bg-white ${simple ? 'p-4 sm:p-6' : 'p-4 sm:p-5'}`} data-build-deploy-panel={simple ? '1' : undefined}>
      {simple ? null : (
        <>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-kaspa-green light:text-teal-700 mb-1">{compiledFundClosed ? 'Closed for this choice' : 'Fund'}</p>
          <h2 className="text-lg font-black tracking-tight text-white light:text-slate-900 mb-2">{compiledFundClosed ? 'Deploy stays closed' : 'Deploy on Kaspa'}</h2>
          <p className="mb-2.5 text-[12.5px] leading-relaxed text-[#f7f8fa] light:text-slate-800">
            {compiledFundClosed
              ? 'This deploy does not lock KAS to this compiled script.'
              : 'Locks your KAS into a P2SH covenant whose release condition Kaspa consensus enforces.'}
          </p>
        </>
      )}
      {/* On Build (simple) the signing notes sit under the Deploy button, in one
          disclosure, so the first thing on the panel is the lock and not a wall of rails. */}
      {simple ? null : signingNotes}

      {/* THE LOCK. This is the covenant. Before this control existed the button posted a
          hardcoded single-key spec, so every deploy from this page produced the same script no
          matter what was configured anywhere else. One group is on screen. The line under
          the list names the lock Deploy will fund. */}
      <fieldset className={`${simple ? '' : 'mb-3'} min-w-0`}>
        <legend className={simple ? 'mb-2 text-[16px] font-bold tracking-tight text-white light:text-slate-900' : 'mb-2 text-[12px] font-semibold uppercase tracking-[0.14em] text-[#f3f5f8] light:text-slate-700'}>
          Release condition
        </legend>
        <p className={`${simple ? 'mb-4 text-[14px] leading-6' : 'mb-3 text-[13px] leading-relaxed'} text-[#f7f8fa]/80 light:text-slate-600`}>
          {lockId === 'compiled'
            ? 'Fund this compiled choice with Deploy on Kaspa.'
            : 'This deploy funds the lock selected below.'}
        </p>
        {requestedKind && !linkedLockId ? (
          <p className="mb-3 text-[13px] leading-snug text-amber-200 light:text-amber-800" role="status">
            {/^[a-z0-9_]{1,64}$/i.test(requestedKind.split(':')[0])
              ? `This page does not fund ${requestedKind.split(':')[0].toLowerCase()}. Pick a lock on this form.`
              : 'This page does not fund that kind. Pick a lock on this form.'}
          </p>
        ) : null}
        {simple && !compiledFresh ? null : lockId === 'compiled' ? (
          <div className="rounded-2xl border border-white/70 bg-white/[0.06] p-3.5 light:border-emerald-600 light:bg-emerald-50">
            <button
              type="button"
              aria-pressed="true"
              onClick={() => chooseLock('compiled')}
              className="block w-full text-left text-[15px] font-black tracking-tight text-white outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50 light:text-slate-900"
            >
              This compiled SilverScript
            </button>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#f7f8fa] light:text-slate-700">{compiledDetail}</p>
            <p className="mt-3 rounded-xl border border-amber-400/25 bg-amber-400/[0.06] p-3 text-[11.5px] leading-relaxed text-amber-100 light:text-amber-900">
              Recovery depends on every condition and witness required by that script. Save the source, redeem script, parameters, and required witness data.
            </p>
            <label htmlFor="build-deploy-compiled-saved" className="mt-3 flex items-start gap-2 text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-800">
              <input
                id="build-deploy-compiled-saved"
                type="checkbox"
                className="mt-0.5"
                checked={witnessSaved}
                onChange={(e) => setWitnessSavedFor(e.target.checked ? compiledScript : '')}
              />
              <span>I saved the source, the redeem script, the parameters, and the witness this spend needs.</span>
            </label>
            <p className="mt-2 text-[12px] leading-relaxed text-amber-100 light:text-amber-900" role="status">
              Fund it with Deploy on Kaspa.
            </p>
            {receiverBound ? null : (
              <p className="mt-2 text-[12px] leading-relaxed text-amber-100 light:text-amber-900" role="status" data-receiver-binding="unbound">
                This script does not name the script that receives the payment. Deploy stays closed.
              </p>
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => compiledFresh && chooseLock('compiled')}
            disabled={!compiledFresh}
            aria-pressed="false"
            className="flex w-full min-h-[72px] flex-col justify-center rounded-2xl border border-white/10 bg-black/25 px-3 py-3 text-left outline-none transition-colors hover:border-[#49eacb]/45 hover:bg-black/40 focus-visible:ring-2 focus-visible:ring-kaspa-green/50 disabled:cursor-not-allowed disabled:opacity-50 light:border-slate-200 light:bg-slate-50 light:hover:border-emerald-500/50"
          >
            <span className="block text-[15px] font-bold text-white light:text-slate-900">This compiled SilverScript</span>
            <span className="mt-1 line-clamp-3 block text-[12.5px] leading-snug text-[#f7f8fa] light:text-slate-700">{compiledDetail}</span>
          </button>
        )}
        <div
          className={`mt-3 grid w-full grid-cols-2 gap-2 ${simple ? 'hidden' : ''}`}
          role="tablist"
          aria-label="Release condition groups"
        >
          {visibleGroups.map((group, index) => {
            const on = group === activeGroup;
            const count = groupedLocks.filter((item) => item.group === group).length;
            const wide = index === visibleGroups.length - 1 && visibleGroups.length % 2 === 1;
            return (
              <button
                key={group}
                type="button"
                role="tab"
                aria-selected={on}
                aria-label={`${group}, ${count} ${count === 1 ? 'lock' : 'locks'}`}
                onClick={() => setBrowseGroup(group)}
                className={`inline-flex h-11 w-full items-center justify-center gap-2 rounded-full border px-3 text-[13px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50 ${wide ? 'col-span-2' : ''} ${
                  on
                    ? 'border-[#49eacb] bg-[#49eacb] text-[#04120e]'
                    : 'border-white/15 bg-transparent text-[#f7f8fa] hover:border-[#49eacb]/50 light:border-slate-300 light:text-slate-800'
                }`}
              >
                <span className="truncate">{group}</span>
                <span aria-hidden="true" className={`font-mono text-[12px] font-medium tabular-nums leading-none ${on ? 'text-[#04120e]/70' : 'text-[#86868b] light:text-slate-500'}`}>{count}</span>
              </button>
            );
          })}
        </div>
        <div className={`${simple ? '' : 'mt-3'} grid gap-2`}>
          {(() => {
            const renderLock = (l) => {
              const on = l.id === lockId;
              if (on) {
                return (
                  <div key={l.id} className={`rounded-2xl border border-white/70 bg-white/[0.06] light:border-emerald-600 light:bg-emerald-50 ${simple ? 'px-4 pb-4 pt-2' : 'p-3.5'}`}>
                    <button
                      type="button"
                      aria-pressed="true"
                      onClick={() => chooseLock(l.id)}
                      className={`flex min-h-11 w-full items-center text-left ${simple ? 'text-[14px] font-bold' : 'text-[15px] font-black'} tracking-tight text-white outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50 light:text-slate-900`}
                    >
                      {l.label}
                    </button>
                    <p className={`${simple ? 'text-[14px] leading-6 text-[#f7f8fa]/80' : 'mt-1.5 text-[12.5px] leading-relaxed text-[#f7f8fa]'} light:text-slate-700`}>{l.summary}</p>
                    <AttestorHashLoader lockId={l.id} lockValues={lockValues} setLockValues={setLockValues} />
                    <LockParamFields
                      lock={lock}
                      lockValues={lockValues}
                      setLockValues={setLockValues}
                      onNeedDaa={onNeedDaa}
                      secretSaved={secretSaved}
                      setSecretSaved={setSecretSaved}
                    />
                  </div>
                );
              }
              return (
                <button
                  key={l.id}
                  type="button"
                  aria-pressed="false"
                  onClick={() => chooseLock(l.id)}
                  className={`flex flex-col justify-center rounded-2xl border border-white/10 bg-black/25 px-3 text-left outline-none transition-colors hover:border-[#49eacb]/45 hover:bg-black/40 focus-visible:ring-2 focus-visible:ring-kaspa-green/50 light:border-slate-200 light:bg-slate-50 light:hover:border-emerald-500/50 ${simple ? 'min-h-11 px-4 py-2' : 'min-h-[72px] py-3'}`}
                >
                  <span className={`block ${simple ? 'text-[14px]' : 'text-[15px]'} font-bold leading-5 text-white light:text-slate-900`}>{l.label}</span>
                  {simple ? null : <span className="mt-1 line-clamp-2 block text-[12.5px] leading-5 text-[#f7f8fa] light:text-slate-700">{l.summary}</span>}
                </button>
              );
            };
            if (!simple) return locksForList.map(renderLock);
            const chosen = locksForList.filter((l) => l.id === lockId);
            const rest = locksForList.filter((l) => l.id !== lockId);
            return (
              <>
                {chosen.map(renderLock)}
                <details className="rounded-2xl border border-white/10 bg-black/20 light:border-slate-200 light:bg-slate-50" data-build-other-locks="1">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center px-4 text-[14px] font-semibold text-[#f7f8fa] outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50 light:text-slate-800 [&::-webkit-details-marker]:hidden">
                    Other locks
                  </summary>
                  <div className="px-2 pb-3">
                    <p className="px-2 pb-2 text-[12px] font-semibold text-white light:text-slate-900">Choose a different lock</p>
                    <div className="grid gap-2">
                      {rest.map(renderLock)}
                    </div>
                    <div className="mt-4" data-build-named-closed="1">
                      <p className="px-2 text-[12px] font-semibold text-white light:text-slate-900">Locks this page does not fund</p>
                      <p className="px-2 pb-2 pt-0.5 text-[12px] leading-snug text-[#f7f8fa] light:text-slate-700">Claim also names these locks. This page does not fund them.</p>
                      <div className="grid grid-cols-1 gap-1.5">
                        {CLOSED_ROWS.map(([label, reason]) => (
                          <button
                            key={`simple-${label}`}
                            type="button"
                            disabled
                            title={reason}
                            aria-label={`${label}. ${reason}`}
                            data-build-closed-lock={label}
                            className="inline-flex min-h-11 w-full cursor-not-allowed flex-col items-start justify-center rounded-xl border border-white/10 bg-black/20 px-3 py-2 text-left text-[13px] font-semibold text-[#f7f8fa] opacity-70 light:border-slate-300 light:bg-slate-50 light:text-slate-800"
                          >
                            <span>{label}</span>
                            <span className="mt-0.5 text-[11px] font-normal leading-snug text-[#c8c8cc]">{reason}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </details>
              </>
            );
          })()}
        </div>
        {simple ? null : (
        <div className="mt-3" data-build-named-closed="1">
          <p className="text-[12px] leading-snug text-[#f7f8fa] light:text-slate-700">
            Claim also names these locks. This page does not fund them.
          </p>
          <div className="mt-2 grid grid-cols-1 gap-1.5">
            {CLOSED_ROWS.map(([label, reason]) => (
              <button
                key={label}
                type="button"
                disabled
                title={reason}
                aria-label={`${label}. ${reason}`}
                data-build-closed-lock={label}
                className="inline-flex min-h-11 w-full cursor-not-allowed flex-col items-start justify-center rounded-xl border border-white/10 bg-black/20 px-3 py-2 text-left text-[13px] font-semibold text-[#f7f8fa] opacity-70 light:border-slate-300 light:bg-slate-50 light:text-slate-800"
              >
                <span>{label}</span>
                <span className="mt-0.5 text-[11px] font-normal leading-snug text-[#c8c8cc]">{reason}</span>
              </button>
            ))}
          </div>
        </div>
        )}
      </fieldset>

      <div className={`mb-3 ${simple ? 'sr-only' : ''}`}>
        <p className="text-[13px] leading-snug text-[#f7f8fa] light:text-slate-800">
          <span className="mb-0.5 block text-[10px] font-bold uppercase tracking-[0.16em] text-kaspa-green light:text-teal-700">{compiledFundClosed ? 'Compiled script stays closed' : 'This deploy funds'}</span>
          <span className="sr-only">: </span>
          <span className="font-bold text-white light:text-slate-900">{fundedLabel}</span>
        </p>
        {outputClosed ? (
          <p id="build-deploy-binding" className="mt-2 text-[12.5px] leading-relaxed text-[#f7f8fa] light:text-slate-800" role="status" data-output-binding="closed" data-fund-closed="true">
            {outputClosed}
          </p>
        ) : rosterClosed ? (
          <p id="build-deploy-binding" className="mt-2 text-[12.5px] leading-relaxed text-[#f7f8fa] light:text-slate-800" role="status" data-fund-closed="true">
            {rosterClosed}
          </p>
        ) : outcomeClosed ? (
          <p id="build-deploy-binding" className="mt-2 text-[12.5px] leading-relaxed text-[#f7f8fa] light:text-slate-800" role="status" data-outcome-fund="closed" data-fund-closed="true">
            {outcomeClosed}
          </p>
        ) : preparedClosed ? (
          <p id="build-deploy-binding" className="mt-2 text-[12.5px] leading-relaxed text-[#f7f8fa] light:text-slate-800" role="status" data-prepared-kind="closed" data-fund-closed="true">
            {preparedClosed}
          </p>
        ) : null}
        {fundedOffscreen ? (
          <button
            type="button"
            onClick={() => setBrowseGroup(lockGroup(lockId))}
            className="mt-2 inline-flex min-h-10 items-center rounded-full border border-[#49eacb]/40 px-3 text-[12.5px] font-semibold text-[#49eacb] outline-none hover:bg-[#49eacb]/10 focus-visible:ring-2 focus-visible:ring-kaspa-green/50"
          >
            Show this lock
          </button>
        ) : null}
        {fundedOffscreen && lock.stranding && secretSaved === false ? (
          <p className="mt-2 text-[12px] leading-relaxed text-amber-100 light:text-amber-900">
            Check the secret box on this lock before Deploy runs.
          </p>
        ) : null}
      </div>

      <p className={`${simple ? 'mt-4 text-[12px] leading-5 text-[#f7f8fa]/70' : 'mt-5 text-[15px] leading-relaxed text-[#f7f8fa]'} light:text-slate-800`} data-testid="script-mass" data-pays="0" data-sends-kas="0" data-fits={massReading?.fits ? '1' : '0'}>
        {massReading
          ? massReading.reason
          : 'Compile a script to see its mass before a payment. Block mass is the limit.'}
      </p>

      <div className={simple ? 'mt-4' : 'mt-5'}>
        <label htmlFor="build-deploy-stake" className={`mb-2 block ${simple ? 'text-[14px]' : 'text-[13px]'} font-semibold tracking-tight text-white light:text-slate-900`}>
          {compiledFundClosed ? 'Amount stays closed' : 'Amount to lock'}
        </label>
        <div className={`flex ${simple ? 'flex-col' : 'items-center'} gap-2`}>
          <div className={`relative min-w-0 ${simple ? 'w-full' : 'flex-1'}`}>
            <input
              id="build-deploy-stake"
              type="number"
              min="0"
              step="any"
              inputMode="decimal"
              value={stake}
              onChange={(e) => setStake(e.target.value)}
              placeholder={compiledFundClosed ? 'Stays closed' : '0'}
              aria-label={compiledFundClosed ? 'Stays closed' : 'KAS to lock'}
              disabled={Boolean(bindingClosed) || compiledFundClosed}
              aria-describedby={bindingClosed ? 'build-deploy-binding' : undefined}
              className={`w-full min-w-0 rounded-2xl border border-white/12 bg-black/40 font-mono text-white outline-none placeholder:text-white/65 focus-visible:ring-2 focus-visible:ring-kaspa-green/50 disabled:cursor-not-allowed disabled:opacity-65 light:border-slate-300 light:bg-white light:text-slate-900 light:placeholder:text-slate-600 ${simple ? 'h-14 px-4 pr-16 text-[22px] tracking-tight' : 'h-9 px-3 pr-12 text-[12px]'}`}
            />
            {compiledFundClosed ? null : (
              <span className={`pointer-events-none absolute inset-y-0 right-4 flex items-center font-semibold tracking-[0.14em] text-[#49eacb] ${simple ? 'text-[13px]' : 'text-[11px]'}`}>
                KAS
              </span>
            )}
          </div>
          {simple ? null : deployButton}
        </div>
      </div>
      {lockConfigIssue ? (
        <p className="mt-2 text-[12.5px] leading-relaxed text-[#f7f8fa] light:text-slate-800" role="status" data-lock-config="1">
          {lockConfigIssue}
        </p>
      ) : null}
      {!address && (
        <div className={`border border-kaspa-green/25 light:border-teal-600/30 bg-kaspa-green/[0.06] light:bg-teal-50 ${simple ? 'mt-4 rounded-2xl p-4' : 'mt-3 rounded-xl px-3 py-2.5'}`}>
          <p className={`flex items-center gap-2 ${simple ? 'text-[14px]' : 'text-[12.5px]'} font-semibold text-white light:text-slate-900`}>
            <Wallet size={14} className="text-kaspa-green light:text-teal-700 shrink-0" aria-hidden="true" />
            Connect Covex Wallet
          </p>
          <p className={`mt-1 text-[12px] ${simple ? 'leading-5 text-[#f7f8fa]/70' : 'leading-relaxed text-[#f7f8fa]'} light:text-slate-700`}>
            Use the wallet button at the top right. Your wallet signs this deploy on a computer and on a phone, with no extension to install.
          </p>
          {simple ? null : (
          <p className="mt-1.5 text-[11px] leading-relaxed text-[#f7f8fa] light:text-slate-500">
            Covenant deploys on this page are proved with your wallet. On a phone, the key in that same panel can sign without an extension.
          </p>
          )}
        </div>
      )}
      {/* On Build the Deploy button is the last action: lock, mass, amount, wallet, Deploy. */}
      {simple ? (
        <div className="mt-4">
          {deployButton}
          {deployReason ? (
            <p id="build-deploy-reason" className="mt-2 text-[12px] leading-5 text-[#f7f8fa]/70 light:text-slate-600" data-build-deploy-reason="1">
              {deployReason}
            </p>
          ) : null}
        </div>
      ) : null}
      {/* Narrate the wait, especially the wallet step: the popup can open behind
          this window, and a silent spinner reads as broken (owner report). */}
      {busy && (
        <p className="mt-2 text-[11px] text-kaspa-green/90 light:text-teal-700" role="status">
          {phase === 'wallet'
            ? 'Approve the transaction in your wallet popup. It can open behind this window.'
            : phase === 'localkey'
              // No popup to look for on this path, so the wait must not send anyone hunting for
              // one: the key in this browser is signing, and the rebuilt tx is being re-checked.
              ? 'Signing with your in-browser key and re-checking the transaction...'
              : phase === 'broadcasting'
                ? 'Broadcasting to Kaspa...'
                : 'Building the unsigned transaction...'}
        </p>
      )}
      {/* An error is the END of the story and must read like it: a bordered box,
          not an 11px whisper under the button. */}
      {error && (
        <div className="mt-2.5 rounded-xl border border-amber-500/40 light:border-amber-600/40 bg-amber-500/[0.08] light:bg-amber-50 px-3 py-2 text-[12px] leading-relaxed text-amber-200 light:text-amber-800 break-words" role="alert">
          {error}
        </div>
      )}
      {simple ? (
        <>
          <p className="mt-4 text-[12px] leading-5 text-[#f7f8fa]/70 light:text-slate-700" data-build-rails="1">
            This page does not sign for you.
          </p>
          <details className="mt-4 rounded-2xl border border-white/10 bg-black/20 light:border-slate-200 light:bg-slate-50">
            <summary className="flex min-h-11 cursor-pointer list-none items-center px-4 text-[14px] font-semibold text-[#f7f8fa] outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/50 light:text-slate-800 [&::-webkit-details-marker]:hidden">
              How this deploy signs
            </summary>
            <div className="px-4 pb-4">
              {signingPreface ? <p className="pt-1 text-[12px] leading-relaxed text-[#f7f8fa] light:text-slate-700">{signingPreface}</p> : null}
              {signingNotes}
            </div>
          </details>
        </>
      ) : null}
    </section>
  );
}
