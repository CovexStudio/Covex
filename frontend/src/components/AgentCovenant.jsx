import { useEffect, useRef, useState } from 'react';
import { apiUrl } from '../lib/apiBase.js';
import { chessMatchCompileBody, chessMatchReading } from '../lib/chessMatchCheck.js';
import { spellingAnswer, spellingCompileBodies, spellingIdle, spellingReading } from '../lib/spellingCheck.js';
import { lineageCompileBody, lineageReading } from '../lib/lineageProgramCheck.js';
import { gateCompileBody, pairCompileBody, poolRouteReading } from '../lib/poolRouteCheck.js';
import { HASH_OTHER_PREIMAGE, hashRuleBodies, hashRuleReading, hashSpendBody, knownOtherImage, knownSpendBody } from '../lib/hashRuleCheck.js';
import { APPEND_SOURCE, appendReading, appendSpendBody, appendWrongTag } from '../lib/appendCheck.js';
import { OUTPOINT_SOURCE, outpointReading, outpointSpendBody, outpointWrongTag } from '../lib/outpointCheck.js';
import { PACK_SOURCE, packReading, packSpendBody, packWrongTag } from '../lib/packCheck.js';
import { NOT_SOURCE, notReading, notSpendBody, notWrongTag } from '../lib/notCheck.js';
import { NEGATE_SOURCE, negateReading, negateSpendBody, negateWrongTag } from '../lib/negateCheck.js';
import { LOCK_TIME_SOURCE, lockTimeReading, lockTimeSpendBody, lockTimeWrongTag } from '../lib/lockTimeCheck.js';
import { GAS_SOURCE, gasReading, gasSpendBody, gasWrongTag } from '../lib/gasCheck.js';
import { PAYLOAD_SOURCE, payloadReading, payloadSpendBody, payloadWrongTag } from '../lib/payloadCheck.js';
import { conserveSpendBody, familyCheckReading, familyCompileBodies, inputBoundSpendBody, namedSeeSpendBody, outputBoundSpendBody } from '../lib/familyProgramCheck.js';
import { siblingWitnessBody, siblingWitnessReport } from '../lib/siblingWitnessCheck.js';
import chessMatchSource from '../../../covenant/chess/ChessMatch.sil?raw';
import chessTimeoutSource from '../../../covenant/chess/ChessTimeout.sil?raw';
import { CLAIM_COVENANT_ID, claimEngineBody } from '../lib/chessTimeoutCheck.js';
import { MAINNET_TREASURY_ADDRESS } from '../config/treasury.js';
import { fetchAddressUtxos, sameOriginUtxosUrl } from '../lib/kaspaPublicApi.js';
import { lookupCovenantId } from '../lib/covenantWatch.js';
import { p2shScriptHex } from '../lib/ticket10.js';
import { hexToBytes } from '../lib/redeemer/covenantRedeemer.js';
import { amountSignJson } from '../lib/amountSignRequest.js';
import { communitySignJson } from '../lib/communitySignRequest.js';
import { communityReadinessLead } from '../lib/communityReadiness.js';
import { LINEAGE_SOURCE } from '../lib/covenantCatalog.js';
import { AMOUNT_REDEEM_HEX } from '../lib/covenantTx.js';
import { useWallet } from './WalletContext.jsx';
import {
  AGENT_PROBE_SOURCE,
  agentPost,
  agentSign,
  agentCall,
  agentLanguages,
  agentScale,
  agentUnsigned,
  addressRecordFromUtxo,
  agentWitness,
  compileCeiling,
  compileChipGuard,
  compileLaneReading,
  compileScriptSpellings,
  compileUnwired,
  launchReadout,
  launchSteps,
  namedSpendMiss,
  walletAnswerOutcome,
  covenantExecAttachment,
  ownerCoinAmounts,
  covenantLock,
  covenantPostBody,
  namedCovenantId,
  ownerNodeUrl,
  ownerSpendAttachment,
  indexDecision,
  selectLiveOutpoint,
  sighashMatchNote,
  entryNamesFromAbi,
  amountEngineBody,
  fanoutEngineBody,
  pingEngineBody,
  pingEngineReading,
  studioButtonState,
  keepSpendSignRequest,
  lowerSpendSignRequest,
  spendSignOutcome,
  studioPagePreview,
  studioSpendPreview,
  walletOwnerFields,
} from '../lib/agentCovenant.js';

function show(value) {
  return JSON.stringify(value, null, 2);
}

/**
 * The five calls an outside agent can make. Compile uses the live compiler.
 * The other calls do not hold a key and do not submit.
 */
export default function AgentCovenant() {
  const [source, setSource] = useState(AGENT_PROBE_SOURCE);
  const [compileStatus, setCompileStatus] = useState('');
  const [laneReading, setLaneReading] = useState(() => compileLaneReading(''));
  const [spellingNote, setSpellingNote] = useState(() => spellingIdle());
  const [spellingBusy, setSpellingBusy] = useState(false);
  const [entry, setEntry] = useState('move');
  const [compiledEntries, setCompiledEntries] = useState(null);
  const [pingEngine, setPingEngine] = useState(null);
  const [witnessHex, setWitnessHex] = useState('');
  const [covenantIdInput, setCovenantIdInput] = useState('');
  const [indexTxInput, setIndexTxInput] = useState('');
  const [pubkeyInput, setPubkeyInput] = useState('');
  const [signatureInput, setSignatureInput] = useState('');
  const [outpointInput, setOutpointInput] = useState('');
  const [nodeUrlInput, setNodeUrlInput] = useState('');
  const [walletAnswer, setWalletAnswer] = useState('');
  const [liveRead, setLiveRead] = useState(null);
  const [addressRecord, setAddressRecord] = useState(null);
  const [liveBusy, setLiveBusy] = useState(false);
  const [chessNote, setChessNote] = useState(null);
  const [chessBusy, setChessBusy] = useState(false);
  const [lineageNote, setLineageNote] = useState(null);
  const [lineageBusy, setLineageBusy] = useState(false);
  const [poolNote, setPoolNote] = useState(null);
  const [poolBusy, setPoolBusy] = useState(false);
  const [hashNote, setHashNote] = useState(null);
  const [hashBusy, setHashBusy] = useState(false);
  const [appendNote, setAppendNote] = useState(null);
  const [appendBusy, setAppendBusy] = useState(false);
  const [outpointNote, setOutpointNote] = useState(null);
  const [outpointBusy, setOutpointBusy] = useState(false);
  const [packNote, setPackNote] = useState(null);
  const [packBusy, setPackBusy] = useState(false);
  const [notNote, setNotNote] = useState(null);
  const [notBusy, setNotBusy] = useState(false);
  const [negateNote, setNegateNote] = useState(null);
  const [negateBusy, setNegateBusy] = useState(false);
  const [lockTimeNote, setLockTimeNote] = useState(null);
  const [lockTimeBusy, setLockTimeBusy] = useState(false);
  const [gasNote, setGasNote] = useState(null);
  const [gasBusy, setGasBusy] = useState(false);
  const [payloadNote, setPayloadNote] = useState(null);
  const [payloadBusy, setPayloadBusy] = useState(false);
  const [familyNote, setFamilyNote] = useState(null);
  const [familyBusy, setFamilyBusy] = useState(false);
  const [siblingNote, setSiblingNote] = useState(null);
  const [siblingBusy, setSiblingBusy] = useState(false);
  const [spendSignNote, setSpendSignNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [sigStatus, setSigStatus] = useState('The wallet has not signed. This page does not hold a key and does not submit.');
  const wallet = useWallet();
  const witness = agentWitness(entry);
  const [liveWitness, setLiveWitness] = useState(null);
  const sign = agentUnsigned(entry);
  const post = agentPost();
  const [livePost, setLivePost] = useState(null);
  const [studioLookup, setStudioLookup] = useState({ id: '', found: false });
  const languages = agentLanguages();
  const scale = agentScale();
  const call = agentCall({ step: 'witness', entry });
  const ceiling = compileCeiling();
  const chipGuard = compileChipGuard();
  const unwiredList = compileUnwired();
  const scriptSpellings = compileScriptSpellings();
  const named = namedCovenantId(covenantIdInput);
  const studioId = named.ok && named.send ? named.covenantId : '07'.repeat(32);
  const indexState = indexDecision({
    txId: indexTxInput,
    covenantId: named.ok && named.send ? named.covenantId : '07'.repeat(32),
  });
  const spendPreview = studioSpendPreview();
  const pagePreview = studioPagePreview();
  const studioState = studioButtonState({
    entry,
    covenantId: studioId,
    found: studioLookup.id === studioId && studioLookup.found === true,
    compiledEntries,
  });

  useEffect(() => {
    if (!Array.isArray(compiledEntries) || !compiledEntries.includes('ping') || entry.trim() !== 'ping') {
      setPingEngine(null);
      return undefined;
    }
    let cancelled = false;
    const indexedId = studioLookup.found === true && studioLookup.id === studioId ? studioId : '';
    const body = pingEngineBody(source, indexedId);
    fetch(apiUrl('/covenant/exec'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
      .then((response) => response.json())
      .then((data) => {
        if (!cancelled) setPingEngine(pingEngineReading(data));
      })
      .catch(() => {
        if (!cancelled) setPingEngine(pingEngineReading(null));
      });
    return () => {
      cancelled = true;
    };
  }, [compiledEntries, entry, source, studioLookup.found, studioLookup.id, studioId]);

  useEffect(() => {
    if (!named.ok || !named.send || named.covenantId === '07'.repeat(32)) {
      setStudioLookup({ id: '', found: false });
      return undefined;
    }
    let cancelled = false;
    lookupCovenantId(named.covenantId).then((result) => {
      if (!cancelled) setStudioLookup({ id: named.covenantId, found: result.found === true });
    });
    return () => {
      cancelled = true;
    };
  }, [named.ok, named.send, named.covenantId]);
  const owner = ownerSpendAttachment({
    pubkeyHex: pubkeyInput,
    signatureHex: signatureInput,
    outpointHex: outpointInput,
  });
  const node = ownerNodeUrl(nodeUrlInput);
  const sighashPath = entry.trim() !== 'keep' && entry.trim() !== 'lower' && witnessHex.trim() === '';
  const redeemRef = useRef('');
  if (liveWitness && liveWitness.loading !== true && typeof liveWitness.redeemHex === 'string' && liveWitness.redeemHex) {
    redeemRef.current = liveWitness.redeemHex;
  }
  const covenantCoin = covenantLock(redeemRef.current);
  const launch = launchSteps({
    coin: {
      ok: !!(liveRead && liveRead.ok === true),
      scriptMatches: !!(liveRead && liveRead.scriptMatches === true),
      outpointHex: liveRead && liveRead.ok === true ? liveRead.outpointHex : '',
      address: (liveRead && liveRead.address) || covenantCoin.address,
      empty: !!(liveRead && liveRead.empty === true),
      mismatch: !!(liveRead && liveRead.mismatch === true),
    },
    signatureMatches: !!(
      owner.ok
      && liveWitness
      && liveWitness.loading !== true
      && liveWitness.signatureMatches === true
      && liveWitness.simulationOutpoint === false
    ),
    signedOutpoint: owner.ok ? (owner.send.outpoint_hex || '') : '',
    submitReturned: false,
    submitTxId: '',
    record: addressRecord
      ? {
        seen: true,
        covenantField: addressRecord.covenantField === true,
        fields: Array.isArray(addressRecord.fields) ? addressRecord.fields : [],
      }
      : null,
  });
  const matchNote = sighashMatchNote({
    signatureMatches: !!(liveWitness && liveWitness.loading !== true && liveWitness.signatureMatches === true),
    coinLocked: launch.coinLocked,
  });
  const walletDigest = sighashPath && owner.ok && liveWitness && liveWitness.loading !== true
    ? communitySignJson({
      redeemHex: liveWitness.redeemHex,
      sighashHex: liveWitness.sighashHex,
      covenantId: liveWitness.covenantId,
      outpointHex: owner.send.outpoint_hex || '',
      inputAmount: 1000,
      lockTime: liveWitness.lockTime || 0,
      outputs: [{ amount: 1000, redeemHex: liveWitness.redeemHex }],
    })
    : null;

  useEffect(() => {
    const name = entry.trim();
    const amount = name === 'keep' || name === 'lower';
    const picked = namedCovenantId(covenantIdInput);
    if (!picked.ok) {
      setLiveWitness({
        loading: false,
        engineAccepted: false,
        broadcast: false,
        submitted: false,
        indexed: false,
        covenantId: '',
        sighashHex: '',
        reason: picked.reason,
      });
      return undefined;
    }
    const indexedId = studioLookup.found === true && studioLookup.id === studioId ? studioId : '';
    const claimIndexed = name === 'claim' && indexedId === CLAIM_COVENANT_ID;
    const fanout = name === 'fanout';
    const body = amount
      ? amountEngineBody(LINEAGE_SOURCE, name, indexedId)
      : claimIndexed
        ? claimEngineBody(chessTimeoutSource, indexedId)
        : fanout
          ? fanoutEngineBody(LINEAGE_SOURCE, indexedId)
          : {
        source,
        entry: name,
        witness_hex: witnessHex.trim(),
        constructor_args: [],
      };
    if (!amount && !claimIndexed && !fanout && !witnessHex.trim()) {
      body.tx_version = 1;
      body.lock_time = 0;
      const coinPlan = liveRead && liveRead.scriptMatches === true
        ? ownerCoinAmounts(liveRead.amountSompi)
        : { ok: false, inputAmount: 1000, outputAmount: 1000 };
      body.input_amount = coinPlan.inputAmount;
      body.outputs = [{ amount: coinPlan.outputAmount }];
      if (picked.send) body.covenant_id = picked.covenantId;
      const attached = covenantExecAttachment({
        pubkeyHex: pubkeyInput,
        signatureHex: signatureInput,
        outpointHex: outpointInput,
        nodeUrl: nodeUrlInput,
      });
      if (attached.ok) Object.assign(body, attached.send);
    }
    const controller = new AbortController();
    let cancelled = false;
    setLiveWitness({ loading: true, entry: name, redeemHex: redeemRef.current });
    fetch(apiUrl('/covenant/exec'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
      .then((response) => response.json())
      .then((data) => {
        if (!cancelled) setLiveWitness(data);
      })
      .catch((error) => {
        if (cancelled || error.name === 'AbortError') return;
        setLiveWitness({ engineAccepted: false, witnessHex: '', broadcast: false, submitted: false, reason: 'The covenant route did not answer.' });
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [entry, source, witnessHex, covenantIdInput, pubkeyInput, signatureInput, outpointInput, nodeUrlInput, liveRead, studioLookup.found, studioLookup.id, studioId]);

  useEffect(() => {
    const built = agentUnsigned(entry);
    const controller = new AbortController();
    fetch(apiUrl('/covenant/post'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(covenantPostBody({
        entry,
        scriptHex: built.ok ? AMOUNT_REDEEM_HEX : '00',
        witnessHex: built.witnessHex || '',
        sighashHex: built.sighashHex || '',
      })),
      signal: controller.signal,
    })
      .then((response) => response.json())
      .then((data) => setLivePost(data))
      .catch((error) => {
        if (error.name === 'AbortError') return;
        setLivePost({ submitted: false, broadcast: false, transactionId: null, reason: 'The post route did not answer.' });
      });
    return () => controller.abort();
  }, [entry]);

  async function askNamedSpend(kind) {
    const request = kind === 'lower' ? lowerSpendSignRequest() : keepSpendSignRequest();
    setNodeUrlInput('');
    if (!request.ok || !request.txJsonString) {
      setSpendSignNote(request.reason);
      return;
    }
    try {
      const signed = await wallet.signTransactionInputs(request.txJsonString, [0]);
      setSpendSignNote(spendSignOutcome({ kind, signed }).reason);
    } catch (error) {
      setSpendSignNote(namedSpendMiss(error).reason);
    }
  }

  async function askSign() {
    const built = agentUnsigned(entry);
    const request = built.ok
      ? amountSignJson(built.entry === 'lower' ? 900 : 1000)
      : communitySignJson({
        redeemHex: liveWitness && liveWitness.redeemHex,
        sighashHex: liveWitness && liveWitness.sighashHex,
        covenantId: liveWitness && liveWitness.covenantId,
        outpointHex: owner.send.outpoint_hex || '',
        inputAmount: 1000,
        lockTime: liveWitness && liveWitness.lockTime ? liveWitness.lockTime : 0,
        outputs: [{ amount: 1000, redeemHex: liveWitness && liveWitness.redeemHex }],
      });
    if (!built.ok) setNodeUrlInput('');
    if (!request.ok || !request.txJsonString) {
      setSigStatus(`${request.reason || 'The wallet digest did not build.'} This page does not hold a key and does not submit.`);
      return;
    }
    if (built.ok && request.sighashHex !== built.sighashHex) {
      setSigStatus('The wallet digest does not match the unsigned transaction. This page does not submit.');
      return;
    }
    try {
      const signed = await wallet.signTransactionInputs(request.txJsonString, [0]);
      const text = typeof signed === 'string' ? signed : JSON.stringify(signed || {});
      const fields = walletOwnerFields(signed);
      if (fields.ok) {
        setPubkeyInput(fields.pubkeyHex);
        setSignatureInput(fields.signatureHex);
        setNodeUrlInput('');
      }
      setSigStatus(text.includes('partialSigs')
        ? 'The wallet returned a signature. This page does not hold a key and does not submit it.'
        : 'The wallet answered. This page does not hold a key and does not submit.');
    } catch (error) {
      setSigStatus(namedSpendMiss(error).reason);
    }
  }

  async function readAddressRecord(address) {
    const response = await fetch(sameOriginUtxosUrl(address));
    if (!response.ok) throw new Error(`The address record returned HTTP ${response.status}.`);
    const body = await response.json();
    const rows = Array.isArray(body) ? body : [];
    return addressRecordFromUtxo(rows[0] || null);
  }

  async function readLiveCoin() {
    if (liveBusy) return;
    setLiveBusy(true);
    setNodeUrlInput('');
    try {
      const rows = await fetchAddressUtxos(MAINNET_TREASURY_ADDRESS, 'mainnet', undefined, { fallback: false });
      let lock = '';
      const redeem = liveWitness && liveWitness.redeemHex;
      if (typeof redeem === 'string' && redeem.length > 0) {
        try {
          lock = p2shScriptHex(hexToBytes(redeem));
        } catch {
          lock = '';
        }
      }
      const picked = selectLiveOutpoint(rows, lock);
      const mismatch = lock !== '' && picked.ok === true && picked.scriptMatches !== true;
      const read = {
        ...picked,
        address: MAINNET_TREASURY_ADDRESS,
        empty: false,
        mismatch,
      };
      if (mismatch) {
        read.ok = false;
        read.outpointHex = '';
        read.reason = 'This coin exists and its locking script is not this covenant. This page does not use that coin and does not submit.';
      }
      setLiveRead(read);
      setAddressRecord(await readAddressRecord(MAINNET_TREASURY_ADDRESS));
      if (read.ok && read.scriptMatches) setOutpointInput(read.outpointHex);
      setSigStatus(read.reason);
    } catch (error) {
      const message = error && error.message ? error.message : 'The coin read did not answer.';
      setLiveRead({
        ok: false,
        outpointHex: '',
        index: null,
        scriptMatches: false,
        reason: `${message} This page does not invent a coin and does not submit.`,
      });
      setSigStatus(`${message} This page does not invent a coin and does not submit.`);
    } finally {
      setLiveBusy(false);
    }
  }

  async function readCovenantCoin() {
    if (liveBusy) return;
    setLiveBusy(true);
    setNodeUrlInput('');
    const lock = covenantLock(redeemRef.current);
    if (!lock.ok) {
      setLiveRead({ ok: false, outpointHex: '', index: null, scriptMatches: false, address: '', reason: lock.reason });
      setSigStatus(lock.reason);
      setLiveBusy(false);
      return;
    }
    try {
      const rows = await fetchAddressUtxos(lock.address, 'mainnet', undefined, { fallback: false });
      setAddressRecord(rows.length === 0
        ? addressRecordFromUtxo(null)
        : await readAddressRecord(lock.address));
      const picked = selectLiveOutpoint(rows, lock.lockScript);
      const read = { ...picked, address: lock.address, empty: Array.isArray(rows) && rows.length === 0 };
      if (picked.ok && !picked.scriptMatches) {
        read.ok = false;
        read.outpointHex = '';
        read.empty = false;
        read.mismatch = true;
        read.reason = 'This coin exists and its locking script is not this covenant. This page does not use that coin and does not submit.';
      }
      setLiveRead(read);
      if (read.ok && read.scriptMatches) setOutpointInput(read.outpointHex);
      setSigStatus(read.reason);
    } catch (error) {
      const message = error && error.message ? error.message : 'The covenant coin read did not answer.';
      setLiveRead({
        ok: false,
        outpointHex: '',
        index: null,
        scriptMatches: false,
        address: lock.address,
        reason: `${message} This page does not invent a coin and does not submit.`,
      });
      setAddressRecord(addressRecordFromUtxo(null));
      setSigStatus(`${message} This page does not invent a coin and does not submit.`);
    } finally {
      setLiveBusy(false);
    }
  }

  async function checkSpellings() {
    if (spellingBusy) return;
    setSpellingBusy(true);
    try {
      const answers = [];
      for (const body of spellingCompileBodies()) {
        const response = await fetch(apiUrl('/compile'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source: body.source, constructor_args: body.constructor_args }),
        });
        const data = await response.json();
        answers.push(spellingAnswer(body.name, data));
      }
      setSpellingNote(spellingReading(answers));
    } catch {
      setSpellingNote(spellingReading(null));
    } finally {
      setSpellingBusy(false);
    }
  }

  async function checkChessMatch() {
    if (chessBusy) return;
    setChessBusy(true);
    setChessNote(null);
    try {
      const response = await fetch(apiUrl('/compile'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(chessMatchCompileBody(chessMatchSource)),
      });
      const data = await response.json();
      setChessNote(chessMatchReading(data));
    } catch {
      setChessNote(chessMatchReading(null));
    } finally {
      setChessBusy(false);
    }
  }

  async function checkLineage() {
    if (lineageBusy) return;
    setLineageBusy(true);
    setLineageNote(null);
    try {
      const response = await fetch(apiUrl('/compile'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(lineageCompileBody(LINEAGE_SOURCE)),
      });
      const data = await response.json();
      setLineageNote(lineageReading(data, LINEAGE_SOURCE));
    } catch {
      setLineageNote(lineageReading(null, LINEAGE_SOURCE));
    } finally {
      setLineageBusy(false);
    }
  }

  async function checkPoolRoute() {
    if (poolBusy) return;
    setPoolBusy(true);
    setPoolNote(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const [pairResponse, gateResponse] = await Promise.all([
        fetch(apiUrl('/compile'), { method: 'POST', headers, body: JSON.stringify(pairCompileBody()) }),
        fetch(apiUrl('/compile'), { method: 'POST', headers, body: JSON.stringify(gateCompileBody()) }),
      ]);
      const [pairData, gateData] = await Promise.all([pairResponse.json(), gateResponse.json()]);
      setPoolNote(poolRouteReading(pairData, gateData));
    } catch {
      setPoolNote(poolRouteReading(null, null));
    } finally {
      setPoolBusy(false);
    }
  }

  async function checkHashRules() {
    if (hashBusy) return;
    setHashBusy(true);
    setHashNote(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const bodies = hashRuleBodies();
      const names = ['blake2b', 'sha256', 'blake3', 'known'];
      const indexedId = studioLookup.found === true && studioLookup.id === studioId ? studioId : '';
      const responses = await Promise.all(names.map((name) => fetch(apiUrl('/compile'), {
        method: 'POST',
        headers,
        body: JSON.stringify(bodies[name]),
      })));
      const rows = await Promise.all(responses.map((response) => response.json()));
      const [blakeRow, shaRow, blake3Row, known] = rows;
      const spendBodies = [
        knownSpendBody(known, indexedId),
        knownSpendBody(known, indexedId, knownOtherImage()),
        hashSpendBody(blakeRow, 'blake2b', indexedId),
        hashSpendBody(shaRow, 'sha256', indexedId),
        hashSpendBody(blake3Row, 'blake3', indexedId),
        hashSpendBody(blakeRow, 'blake2b', indexedId, HASH_OTHER_PREIMAGE),
      ];
      const answered = await Promise.all(spendBodies.map((body) => (
        body
          ? fetch(apiUrl('/covenant/exec'), {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          }).then((response) => response.json())
          : Promise.resolve(null)
      )));
      setHashNote(hashRuleReading(
        blakeRow,
        shaRow,
        blake3Row,
        known,
        answered[0],
        answered[1],
        indexedId,
        answered[2],
        answered[3],
        answered[4],
        answered[5],
      ));
    } catch {
      setHashNote(hashRuleReading(null, null, null, null));
    } finally {
      setHashBusy(false);
    }
  }

  async function checkAppend() {
    if (appendBusy) return;
    setAppendBusy(true);
    setAppendNote(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const indexedId = studioLookup.found === true && studioLookup.id === studioId ? studioId : '';
      const compiled = await fetch(apiUrl('/compile'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ source: APPEND_SOURCE, constructor_args: [] }),
      }).then((response) => response.json());
      const matchBody = appendSpendBody(compiled, indexedId);
      const wrongBody = appendSpendBody(compiled, indexedId, appendWrongTag());
      const [matchRow, wrongRow] = matchBody && wrongBody
        ? await Promise.all([matchBody, wrongBody].map((body) => fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        }).then((response) => response.json())))
        : [null, null];
      setAppendNote(appendReading(compiled, matchRow, wrongRow, indexedId));
    } catch {
      setAppendNote(appendReading(null, null, null, ''));
    } finally {
      setAppendBusy(false);
    }
  }

  async function checkOutpoint() {
    if (outpointBusy) return;
    setOutpointBusy(true);
    setOutpointNote(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const indexedId = studioLookup.found === true && studioLookup.id === studioId ? studioId : '';
      const compiled = await fetch(apiUrl('/compile'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ source: OUTPOINT_SOURCE, constructor_args: [] }),
      }).then((response) => response.json());
      const matchBody = outpointSpendBody(compiled, indexedId);
      const wrongBody = outpointSpendBody(compiled, indexedId, outpointWrongTag());
      const [matchRow, wrongRow] = matchBody && wrongBody
        ? await Promise.all([matchBody, wrongBody].map((body) => fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        }).then((response) => response.json())))
        : [null, null];
      setOutpointNote(outpointReading(compiled, matchRow, wrongRow, indexedId));
    } catch {
      setOutpointNote(outpointReading(null, null, null, ''));
    } finally {
      setOutpointBusy(false);
    }
  }

  async function checkPack() {
    if (packBusy) return;
    setPackBusy(true);
    setPackNote(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const indexedId = studioLookup.found === true && studioLookup.id === studioId ? studioId : '';
      const compiled = await fetch(apiUrl('/compile'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ source: PACK_SOURCE, constructor_args: [] }),
      }).then((response) => response.json());
      const matchBody = packSpendBody(compiled, indexedId);
      const wrongBody = packSpendBody(compiled, indexedId, packWrongTag());
      const [matchRow, wrongRow] = matchBody && wrongBody
        ? await Promise.all([matchBody, wrongBody].map((body) => fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        }).then((response) => response.json())))
        : [null, null];
      setPackNote(packReading(compiled, matchRow, wrongRow, indexedId));
    } catch {
      setPackNote(packReading(null, null, null, ''));
    } finally {
      setPackBusy(false);
    }
  }

  async function checkNot() {
    if (notBusy) return;
    setNotBusy(true);
    setNotNote(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const indexedId = studioLookup.found === true && studioLookup.id === studioId ? studioId : '';
      const compiled = await fetch(apiUrl('/compile'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ source: NOT_SOURCE, constructor_args: [] }),
      }).then((response) => response.json());
      const matchBody = notSpendBody(compiled, indexedId);
      const wrongBody = notSpendBody(compiled, indexedId, notWrongTag());
      const [matchRow, wrongRow] = matchBody && wrongBody
        ? await Promise.all([matchBody, wrongBody].map((body) => fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        }).then((response) => response.json())))
        : [null, null];
      setNotNote(notReading(compiled, matchRow, wrongRow, indexedId));
    } catch {
      setNotNote(notReading(null, null, null, ''));
    } finally {
      setNotBusy(false);
    }
  }

  async function checkNegate() {
    if (negateBusy) return;
    setNegateBusy(true);
    setNegateNote(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const indexedId = studioLookup.found === true && studioLookup.id === studioId ? studioId : '';
      const compiled = await fetch(apiUrl('/compile'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ source: NEGATE_SOURCE, constructor_args: [] }),
      }).then((response) => response.json());
      const matchBody = negateSpendBody(compiled, indexedId);
      const wrongBody = negateSpendBody(compiled, indexedId, negateWrongTag());
      const [matchRow, wrongRow] = matchBody && wrongBody
        ? await Promise.all([matchBody, wrongBody].map((body) => fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        }).then((response) => response.json())))
        : [null, null];
      setNegateNote(negateReading(compiled, matchRow, wrongRow, indexedId));
    } catch {
      setNegateNote(negateReading(null, null, null, ''));
    } finally {
      setNegateBusy(false);
    }
  }

  async function checkLockTime() {
    if (lockTimeBusy) return;
    setLockTimeBusy(true);
    setLockTimeNote(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const indexedId = studioLookup.found === true && studioLookup.id === studioId ? studioId : '';
      const compiled = await fetch(apiUrl('/compile'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ source: LOCK_TIME_SOURCE, constructor_args: [] }),
      }).then((response) => response.json());
      const matchBody = lockTimeSpendBody(compiled, indexedId);
      const wrongBody = lockTimeSpendBody(compiled, indexedId, lockTimeWrongTag());
      const [matchRow, wrongRow] = matchBody && wrongBody
        ? await Promise.all([matchBody, wrongBody].map((body) => fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        }).then((response) => response.json())))
        : [null, null];
      setLockTimeNote(lockTimeReading(compiled, matchRow, wrongRow, indexedId));
    } catch {
      setLockTimeNote(lockTimeReading(null, null, null, ''));
    } finally {
      setLockTimeBusy(false);
    }
  }

  async function checkGas() {
    if (gasBusy) return;
    setGasBusy(true);
    setGasNote(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const indexedId = studioLookup.found === true && studioLookup.id === studioId ? studioId : '';
      const compiled = await fetch(apiUrl('/compile'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ source: GAS_SOURCE, constructor_args: [] }),
      }).then((response) => response.json());
      const matchBody = gasSpendBody(compiled, indexedId);
      const wrongBody = gasSpendBody(compiled, indexedId, gasWrongTag());
      const [matchRow, wrongRow] = matchBody && wrongBody
        ? await Promise.all([matchBody, wrongBody].map((body) => fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        }).then((response) => response.json())))
        : [null, null];
      setGasNote(gasReading(compiled, matchRow, wrongRow, indexedId));
    } catch {
      setGasNote(gasReading(null, null, null, ''));
    } finally {
      setGasBusy(false);
    }
  }

  async function checkPayload() {
    if (payloadBusy) return;
    setPayloadBusy(true);
    setPayloadNote(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const indexedId = studioLookup.found === true && studioLookup.id === studioId ? studioId : '';
      const compiled = await fetch(apiUrl('/compile'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ source: PAYLOAD_SOURCE, constructor_args: [] }),
      }).then((response) => response.json());
      const matchBody = payloadSpendBody(compiled, indexedId);
      const wrongBody = payloadSpendBody(compiled, indexedId, payloadWrongTag());
      const [matchRow, wrongRow] = matchBody && wrongBody
        ? await Promise.all([matchBody, wrongBody].map((body) => fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        }).then((response) => response.json())))
        : [null, null];
      setPayloadNote(payloadReading(compiled, matchRow, wrongRow, indexedId));
    } catch {
      setPayloadNote(payloadReading(null, null, null, ''));
    } finally {
      setPayloadBusy(false);
    }
  }

  async function checkFamily() {
    if (familyBusy) return;
    setFamilyBusy(true);
    setFamilyNote(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const indexedId = studioLookup.found === true && studioLookup.id === studioId ? studioId : '';
      const bodies = familyCompileBodies();
      const [entries, one, four, five, limitOne, limitExtra, nine, thousand, over, seeRow] = await Promise.all([
        Promise.all(Object.entries(bodies).map(async ([name, body]) => {
          const response = await fetch(apiUrl('/compile'), {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
          });
          return [name, await response.json()];
        })),
        fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(outputBoundSpendBody(1, indexedId)),
        }).then((response) => response.json()),
        fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(outputBoundSpendBody(4, indexedId)),
        }).then((response) => response.json()),
        fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(outputBoundSpendBody(5, indexedId)),
        }).then((response) => response.json()),
        fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(inputBoundSpendBody(indexedId)),
        }).then((response) => response.json()),
        fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(inputBoundSpendBody(indexedId, true)),
        }).then((response) => response.json()),
        fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(conserveSpendBody(900, indexedId)),
        }).then((response) => response.json()),
        fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(conserveSpendBody(1000, indexedId)),
        }).then((response) => response.json()),
        fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(conserveSpendBody(1001, indexedId)),
        }).then((response) => response.json()),
        fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(namedSeeSpendBody(indexedId)),
        }).then((response) => response.json()),
      ]);
      setFamilyNote(familyCheckReading(Object.fromEntries(entries), one, four, five, indexedId, limitOne, limitExtra, nine, thousand, over, seeRow));
    } catch {
      setFamilyNote(familyCheckReading(null, null, null, null, '', null, null, null, null, null, null));
    } finally {
      setFamilyBusy(false);
    }
  }

  async function checkSibling() {
    if (siblingBusy) return;
    setSiblingBusy(true);
    setSiblingNote(null);
    try {
      const headers = { 'Content-Type': 'application/json' };
      const indexedId = studioLookup.found === true && studioLookup.id === studioId ? studioId : '';
      const [aloneResponse, touchResponse] = await Promise.all(['alone', 'touch'].map(async (name) => {
        const response = await fetch(apiUrl('/covenant/exec'), {
          method: 'POST',
          headers,
          body: JSON.stringify(siblingWitnessBody(name, indexedId)),
        });
        return response.json();
      }));
      setSiblingNote(siblingWitnessReport(aloneResponse, touchResponse, indexedId));
    } catch {
      setSiblingNote(siblingWitnessReport(null, null));
    } finally {
      setSiblingBusy(false);
    }
  }

  function applyWalletAnswer(value) {
    setWalletAnswer(value);
    const outcome = walletAnswerOutcome(value);
    if (!outcome.ok) {
      if (String(value || '').trim()) {
        setPubkeyInput('');
        setSignatureInput('');
        setSigStatus(outcome.reason);
      }
      return;
    }
    setPubkeyInput(outcome.pubkeyHex);
    setSignatureInput(outcome.signatureHex);
    setNodeUrlInput('');
    setSigStatus(outcome.reason);
  }

  async function compile() {
    if (busy) return;
    setBusy(true);
    setCompileStatus('Compiling.');
    try {
      const response = await fetch(apiUrl('/compile'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source, constructor_args: [] }),
      });
      const data = await response.json();
      const hex = typeof data.script_hex === 'string' ? data.script_hex.replace(/\s+/g, '') : '';
      if (data.success === true && hex && data.exec_verified !== true) {
        const namedEntries = entryNamesFromAbi(data.abi);
        setCompiledEntries(namedEntries.ok ? namedEntries.entries : null);
        setCompileStatus(`The pinned compiler returned ${hex.length / 2} bytes. Verification is unchecked. This page does not fund this script and does not broadcast it.`);
        setLaneReading(compileLaneReading(hex));
      } else {
        setCompiledEntries(null);
        setCompileStatus(data.compiler_message || data.error || 'The compiler did not return a redeem script.');
        setLaneReading(compileLaneReading(''));
      }
    } catch {
      setCompiledEntries(null);
      setCompileStatus('The compiler did not answer.');
      setLaneReading(compileLaneReading(''));
    } finally {
      setBusy(false);
    }
  }

  const entryName = entry.trim();
  const amountLive = (entryName === 'keep' || entryName === 'lower' || entryName === 'claim' || entryName === 'fanout') && liveWitness && liveWitness.loading !== true
    ? liveWitness
    : null;
  const studioEngineAccepted = entryName === 'ping'
    ? !!(pingEngine && pingEngine.engineAccepted === true)
    : !!(amountLive && amountLive.engineAccepted === true);
  const studioEngineId = entryName === 'ping'
    ? (pingEngine && pingEngine.covenantId ? pingEngine.covenantId : '')
    : (amountLive && typeof amountLive.covenantId === 'string' ? amountLive.covenantId : '');
  const studioSubmitted = entryName === 'ping'
    ? (pingEngine ? pingEngine.submitted === true : studioState.submitted)
    : (amountLive ? amountLive.submitted === true : studioState.submitted);
  const studioReason = entryName === 'ping' && pingEngine
    ? pingEngine.reason
    : amountLive && amountLive.engineAccepted === true && typeof amountLive.reason === 'string'
      ? amountLive.reason
      : studioState.reason;
  const studioView = {
    enabled: studioState.enabled,
    publishes: studioState.publishes,
    broadcast: amountLive ? amountLive.broadcast === true : studioState.broadcast,
    submitted: studioSubmitted,
    indexed: studioState.indexed,
    compiled: studioState.compiled === true,
    compiledEntries: studioState.compiledEntries || [],
    entryInContract: studioState.entryInContract === true,
    witnessHex: studioState.witnessHex || (pingEngine && pingEngine.witnessHex) || (amountLive && amountLive.witnessHex) || '',
    engineAccepted: studioEngineAccepted,
    engineCovenantId: studioEngineId,
    redeemBytes: amountLive && Number.isInteger(amountLive.redeemBytes) ? amountLive.redeemBytes : undefined,
    outputCount: amountLive && Number.isInteger(amountLive.outputCount) ? amountLive.outputCount : undefined,
    reason: studioReason,
  };

  return (
    <section id="agent-covenant" className="mt-8 min-w-0 max-w-full rounded-2xl border border-white/10 p-4 light:border-slate-200" data-testid="agent-covenant" data-posts="false" data-holds-key="false">
      <h2 className="text-[1.35rem] font-semibold tracking-tight text-white light:text-slate-900">Checks</h2>
      <p className="mt-2 text-[14px] leading-6 text-[#E7E9EE] light:text-slate-700" data-testid="launch-still-open">
        {communityReadinessLead(72)} A built chess game is not part of that number. Four compiles or covenant checks can run at once. One visitor can hold three. The fourth stays open for someone else. A fifth waits, then the compiler is busy, and that call does not submit. One indexed covenant stays in this process for two seconds. A missing id is not kept. Forty page loads at once returned the live page. Five addresses compiled at once. Each returned 18 bytes, verification stayed unchecked, and none of those responses submitted. This machine and a second machine each checked the not rule at the same time. Each returned 18 bytes. The local engine accepted each one. Verification stayed unchecked, and neither of those calls submitted. Twenty-four public reads of the indexed covenant returned the same transaction at once. A burst of thirty-two was not all served. Those reads still share one node. A second machine read that same transaction eight times a minute for sixty minutes. Each returned. Those eight reads shared one cache key. For sixty minutes, once each minute, this machine loaded the Build page twenty times and read the indexed covenant eight times. Each of those returned. A missing id stayed not found. That hour was still one machine. For sixty minutes, once each minute, a second machine loaded the Build page twenty times and read the indexed covenant eight times. Each of those returned. A missing id stayed not found. A second machine loaded the public pages forty times at once. Each returned the live page. A saved Studio page stays on this device. Copy page off this device writes a layout file. That file can leave. There is no account. A page that was not copied is still lost when this browser storage is cleared. A compiled script does not fund. Funding a hashlock or an HTLC sends the secret in the prepare request. The script stores the hash. A compile is not engine verification. Touch on one input stays a VerifyError. Named see on one input stays a VerifyError. The node entry has no separate state bytes. The covenant page shows the 32-byte hash from the locking script. The stored 20-byte field is not that hash. The locked amount is the coin at the address beside it. A continuation lock is not attributed to the indexed address. When the coin sits at a continuation lock, the page does not call the indexed script verified against that coin. The refund path names its block count from the redeem. When that script opens the coin and the coin age is known, the page shows how many of those blocks are still left. When a verified script checks absolute lock time at a DAA score the index label does not name, the release block names that score. The Kaspa ATH 2026 script checks DAA 627,366,316, DAA 633,414,316, and DAA 660,198,316. When a verified redeem is one key and the published page says the rules are written into the covenant script, the page says that key can spend the coin at any time. Ticket prices, a reveal bond, and a draw are not in that script. The Kaspa New Year Raffle 2027 redeem is one key. Entry move has no tested witness. Kind int and kind bytes still fail, and there is no token button. Pools do not route. The 710-byte program stays one entry.
      </p>
      <p className="mt-2 text-[14px] leading-6 text-[#E7E9EE] light:text-slate-700">
        These checks sit on the Script step. Compile is POST /api/compile. A button below asks the local engine only when this page already has that witness. Any other entry stays refused until the caller supplies a witness or an output list. Version 1 commits the covenant id. Version 0 does not. The wallet is asked only when its digest matches, and that request does not hold a key. A Studio button stays off until the covenant id is indexed. Entry move stays off on the default source because that source names ping. The address record shows a covenant id only when the node entry has one, and an authorizing input only when the creating output has a binding.
      </p>
      <h3 className="mt-4 text-[15px] font-semibold text-white light:text-slate-900">What a check does</h3>
      <p className="mt-2 text-[14px] leading-6 text-[#E7E9EE] light:text-slate-700" data-testid="agent-mainnet-roundtrip">
        Paste indexed covenant id c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8 when a check should use that row. It resolves to transaction b33958b97a87128feb27231dfbf1650b3fdc8aaf5fa794121fa2f443768dde7f. The buttons under this note are the engine answer. Touch on one input stays a VerifyError and returns that id. This page does not add a second covenant input. OutputBound accepts one output and four outputs, and five outputs stay a VerifyError. InputBound accepts one covenant input. Extra covenant inputs are refused before the engine. Conserve is posted as entry conserve, not keep, so it is not the 710-byte program. A named output of 900 or 1000 is accepted. A named output of 1001 stays a VerifyError. The 710-byte program stays one entry. Named see needs two covenant inputs, and input 0 must be the amount-state lock. This page posts one input, and that input lock is this contract's redeem. It returned VerifyError and echoed that covenant id. The redeem is 65 bytes. This page does not add a second covenant input. Check the hash rules compiles BLAKE2b, SHA-256, BLAKE3, and known bytes. Those redeems are short. Known bytes posts the 32-byte image the script names, then the compiler tag. A different image stays a VerifyError. BLAKE2b, SHA-256, and BLAKE3 post the public preimage 636f766578, the bytes of covex. A different preimage stays a VerifyError. Check append posts the compiler tag for a one-item append. A different tag stays a refusal. Check outpoint posts the compiler tag for a script that reads the first input outpoint id. That id is 32 bytes. A different tag stays a refusal. Check pack posts the compiler tag for a script that packs the number 5 into 2 bytes. A different tag stays a refusal. Check the not rule posts the compiler tag for a script that requires 1 is not 0. A different tag stays a refusal. Check negate posts the compiler tag for a script that requires negative 1 equals negative 1. A different tag stays a refusal. Check lock time posts the compiler tag for a script that reads the transaction lock time. The posted lock time is 0. A different tag stays a refusal. Check gas posts the compiler tag for a script that reads the transaction gas field. That field is at least 0. A different tag stays a refusal. Check payload length posts the compiler tag for a script that reads how many bytes the payload carries. That length is at least 0. A different tag stays a refusal. Verification stays unchecked. This page does not fund them. Studio is the interface for a covenant saved on this device. With none saved, it returns to Build. Check KCC-20 can compile the reference with kind byte. It does not offer a token button. This page does not send a node url.
      </p>
      <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-launch-steps">{show(launchReadout(launch, matchNote))}</pre>
      <h3 className="mt-4 text-[15px] font-semibold text-white light:text-slate-900">Address record</h3>
      <pre className="mt-2 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-address-record">{show(addressRecord || { covenantField: false, fields: [], reason: 'The address has not been read. This page does not invent a covenant field.' })}</pre>
      <label className="mt-4 block text-[12px] font-semibold text-white light:text-slate-900">
        Source
        <textarea
          className="mt-1 min-h-32 w-full rounded-lg border border-white/10 bg-black/30 px-2 py-1.5 font-mono text-[12px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
          value={source}
          spellCheck="false"
          onChange={(event) => { setSource(event.target.value); setCompiledEntries(null); setPingEngine(null); setCompileStatus(''); setLaneReading(compileLaneReading('')); }}
        />
      </label>
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full bg-[#49eacb] px-4 text-[13px] font-bold text-[#04120e]"
        disabled={busy}
        onClick={compile}
      >
        Compile
      </button>
      <h3 className="mt-4 text-[15px] font-semibold text-white light:text-slate-900">Compile ceiling</h3>
      <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-compile-ceiling">{show(ceiling)}</pre>
      <h3 className="mt-4 text-[15px] font-semibold text-white light:text-slate-900">This compile</h3>
      <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-compile-lanes">{show(laneReading)}</pre>
      <h3 className="mt-4 text-[15px] font-semibold text-white light:text-slate-900">Unwired bytes</h3>
      <pre className="mt-3 max-h-64 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-compile-unwired">{show(unwiredList)}</pre>
      <h3 className="mt-4 text-[15px] font-semibold text-white light:text-slate-900">Chip list</h3>
      <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-chip-guard">{show(chipGuard)}</pre>
      <h3 className="mt-4 text-[15px] font-semibold text-white light:text-slate-900">Script spellings</h3>
      <pre className="mt-3 max-h-64 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-compile-script">{show(scriptSpellings)}</pre>
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        disabled={spellingBusy}
        onClick={checkSpellings}
      >
        Check abs, min, max, and nop
      </button>
      <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="spelling-check">{show(spellingNote)}</pre>
      {compileStatus ? <p className="mt-2 text-[14px] leading-6 text-[#E7E9EE] light:text-slate-700" data-testid="agent-compile">{compileStatus}</p> : null}
      <label className="mt-4 block text-[12px] font-semibold text-white light:text-slate-900">
        Entry
        <input
          className="mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-black/30 px-2 text-[14px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
          value={entry}
          onChange={(event) => setEntry(event.target.value)}
        />
      </label>
      <label className="mt-4 block text-[12px] font-semibold text-white light:text-slate-900">
        Witness hex
        <input
          className="mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-black/30 px-2 font-mono text-[12px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
          value={witnessHex}
          spellCheck="false"
          placeholder="Leave this empty. This page does not invent a witness."
          onChange={(event) => setWitnessHex(event.target.value)}
        />
      </label>
      <h3 className="mt-4 text-[15px] font-semibold text-white light:text-slate-900">Call</h3>
      <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-call">{show(call)}</pre>
      <h3 className="mt-4 text-[15px] font-semibold text-white light:text-slate-900">Witness</h3>
      <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-witness">{show(liveWitness || witness)}</pre>
      <label className="mt-4 block text-[12px] font-semibold text-white light:text-slate-900">
        Covenant id
        <input
          className="mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-black/30 px-2 font-mono text-[12px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
          value={covenantIdInput}
          spellCheck="false"
          placeholder="64 hex characters. Empty uses the local simulation id."
          data-testid="agent-covenant-id"
          onChange={(event) => setCovenantIdInput(event.target.value)}
        />
      </label>
      <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-named-id">{show({
        covenantId: !named.ok
          ? ''
          : (liveWitness && liveWitness.loading !== true && typeof liveWitness.covenantId === 'string'
            ? liveWitness.covenantId
            : (named.send ? named.covenantId : '07'.repeat(32))),
        sighashHex: named.ok && liveWitness && liveWitness.loading !== true && typeof liveWitness.sighashHex === 'string'
          ? liveWitness.sighashHex
          : '',
        submitted: named.ok && liveWitness ? liveWitness.submitted === true : false,
        indexed: named.ok && liveWitness ? liveWitness.indexed === true : false,
        simulationOutpoint: named.ok && liveWitness && liveWitness.loading !== true
          ? liveWitness.simulationOutpoint === true
          : true,
        reason: named.ok
          ? 'There is no submit control. This page does not submit.'
          : named.reason,
      })}</pre>
      <label className="mt-4 block text-[12px] font-semibold text-white light:text-slate-900">
        Owner pubkey
        <input
          className="mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-black/30 px-2 font-mono text-[12px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
          value={pubkeyInput}
          spellCheck="false"
          placeholder="32-byte x-only key. Empty skips the signature check."
          data-testid="agent-owner-pubkey"
          onChange={(event) => setPubkeyInput(event.target.value)}
        />
      </label>
      <label className="mt-4 block text-[12px] font-semibold text-white light:text-slate-900">
        Owner signature
        <input
          className="mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-black/30 px-2 font-mono text-[12px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
          value={signatureInput}
          spellCheck="false"
          placeholder="64-byte signature of the sighash above."
          data-testid="agent-owner-signature"
          onChange={(event) => setSignatureInput(event.target.value)}
        />
      </label>
      <label className="mt-4 block text-[12px] font-semibold text-white light:text-slate-900">
        Outpoint
        <input
          className="mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-black/30 px-2 font-mono text-[12px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
          value={outpointInput}
          spellCheck="false"
          placeholder="32 bytes. Empty or 32 bytes of 04 is the local simulation id."
          data-testid="agent-owner-outpoint"
          onChange={(event) => setOutpointInput(event.target.value)}
        />
      </label>
      <label className="mt-4 block text-[12px] font-semibold text-white light:text-slate-900">
        Node url
        <input
          className="mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-black/30 px-2 font-mono text-[12px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
          value={nodeUrlInput}
          spellCheck="false"
          placeholder="Empty. This page does not send a node url."
          data-testid="agent-node-url"
          onChange={(event) => setNodeUrlInput(event.target.value)}
        />
      </label>
      <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-owner-sig">{show({
        covenantId: owner.ok && liveWitness && liveWitness.loading !== true && typeof liveWitness.covenantId === 'string'
          ? liveWitness.covenantId
          : (named.send ? named.covenantId : '07'.repeat(32)),
        simulationCovenantId: owner.ok && liveWitness && liveWitness.loading !== true
          ? (liveWitness.simulationCovenantId === true || liveWitness.covenantId === '07'.repeat(32))
          : !named.send,
        sighashHex: owner.ok && liveWitness && liveWitness.loading !== true && typeof liveWitness.sighashHex === 'string'
          ? liveWitness.sighashHex
          : '',
        signatureMatches: owner.ok && liveWitness && liveWitness.loading !== true
          ? liveWitness.signatureMatches === true
          : false,
        maySubmit: owner.ok && liveWitness && liveWitness.loading !== true
          ? liveWitness.maySubmit === true
          : false,
        submitted: owner.ok && liveWitness ? liveWitness.submitted === true : false,
        indexed: owner.ok && liveWitness ? liveWitness.indexed === true : false,
        simulationOutpoint: owner.ok && liveWitness && liveWitness.loading !== true && typeof liveWitness.simulationOutpoint === 'boolean'
          ? liveWitness.simulationOutpoint
          : owner.simulationOutpoint,
        walletDigestMatches: walletDigest ? walletDigest.ok === true : false,
        covenantAddress: covenantCoin.ok ? covenantCoin.address : '',
        covenantField: addressRecord ? addressRecord.covenantField === true : false,
        addressFields: addressRecord ? addressRecord.fields : [],
        addressReason: addressRecord ? addressRecord.reason : '',
        liveCoin: !!(liveRead && liveRead.ok && liveRead.scriptMatches && owner.send.outpoint_hex === liveRead.outpointHex),
        scriptMatches: !!(liveRead && liveRead.ok && liveRead.scriptMatches && owner.send.outpoint_hex === liveRead.outpointHex),
        nodeUrlSent: sighashPath && owner.ok && node.send,
        reason: !node.ok
          ? node.reason
          : (owner.ok && liveWitness && liveWitness.loading !== true && liveWitness.simulationOutpoint === false && typeof liveWitness.reason === 'string'
            ? liveWitness.reason
            : owner.reason),
      })}</pre>
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        onClick={readLiveCoin}
        disabled={liveBusy}
      >
        Read a live coin
      </button>
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        onClick={readCovenantCoin}
        disabled={liveBusy}
      >
        Read this covenant coin
      </button>
      <h3 className="mt-4 text-[15px] font-semibold text-white light:text-slate-900">Signature request</h3>
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        onClick={askSign}
      >
        Ask the wallet to sign this sighash
      </button>
      <label className="mt-4 block text-[12px] font-semibold text-white light:text-slate-900">
        Wallet answer
        <textarea
          className="mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-black/30 px-2 font-mono text-[12px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
          value={walletAnswer}
          spellCheck="false"
          placeholder="Paste the wallet answer. This page does not hold a key. The node url is cleared."
          data-testid="agent-wallet-answer"
          onChange={(event) => applyWalletAnswer(event.target.value)}
        />
      </label>
      <p className="mt-2 text-[14px] leading-6 text-[#E7E9EE] light:text-slate-700" data-testid="agent-sign-status">{sigStatus}</p>
      {matchNote.shown ? (
        <p className="mt-2 text-[14px] leading-6 text-[#E7E9EE] light:text-slate-700" data-testid="agent-sighash-match">{matchNote.reason}</p>
      ) : null}
      <pre className="mt-2 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-sign">{show(sign)}</pre>
      <h3 className="mt-4 text-[15px] font-semibold text-white light:text-slate-900">Post</h3>
      <pre className="mt-2 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-post">{show(livePost || post)}</pre>
      <h3 className="mt-4 text-[15px] font-semibold text-white light:text-slate-900">Argent and KCC-20</h3>
      <pre className="mt-2 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-languages">{show(languages)}</pre>
      <h3 className="mt-4 text-[15px] font-semibold text-white light:text-slate-900">Compiler checks</h3>
      <pre className="mt-2 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-scale">{show(scale)}</pre>
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        disabled={chessBusy}
        onClick={checkChessMatch}
      >
        Check ChessMatch
      </button>
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        disabled={lineageBusy}
        onClick={checkLineage}
      >
        Check the 710-byte program
      </button>
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        disabled={poolBusy}
        onClick={checkPoolRoute}
      >
        Check pair and input count
      </button>
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        disabled={hashBusy}
        onClick={checkHashRules}
      >
        Check the hash rules
      </button>
      {hashNote ? (
        <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="hash-rule-check">{JSON.stringify(hashNote, null, 2)}</pre>
      ) : null}
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        disabled={appendBusy}
        onClick={checkAppend}
      >
        Check append
      </button>
      {appendNote ? (
        <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="append-check">{JSON.stringify(appendNote, null, 2)}</pre>
      ) : null}
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        disabled={outpointBusy}
        onClick={checkOutpoint}
      >
        Check outpoint
      </button>
      {outpointNote ? (
        <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="outpoint-check">{JSON.stringify(outpointNote, null, 2)}</pre>
      ) : null}
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        disabled={packBusy}
        onClick={checkPack}
      >
        Check pack
      </button>
      {packNote ? (
        <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="pack-check">{JSON.stringify(packNote, null, 2)}</pre>
      ) : null}
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        disabled={notBusy}
        onClick={checkNot}
      >
        Check the not rule
      </button>
      {notNote ? (
        <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="not-check">{JSON.stringify(notNote, null, 2)}</pre>
      ) : null}
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        disabled={negateBusy}
        onClick={checkNegate}
      >
        Check negate
      </button>
      {negateNote ? (
        <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="negate-check">{JSON.stringify(negateNote, null, 2)}</pre>
      ) : null}
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        disabled={lockTimeBusy}
        onClick={checkLockTime}
      >
        Check lock time
      </button>
      {lockTimeNote ? (
        <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="lock-time-check">{JSON.stringify(lockTimeNote, null, 2)}</pre>
      ) : null}
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        disabled={gasBusy}
        onClick={checkGas}
      >
        Check gas
      </button>
      {gasNote ? (
        <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="gas-check">{JSON.stringify(gasNote, null, 2)}</pre>
      ) : null}
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        disabled={payloadBusy}
        onClick={checkPayload}
      >
        Check payload length
      </button>
      {payloadNote ? (
        <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="payload-check">{JSON.stringify(payloadNote, null, 2)}</pre>
      ) : null}
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        disabled={familyBusy}
        onClick={checkFamily}
      >
        Check the other family programs
      </button>
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        disabled={siblingBusy}
        onClick={checkSibling}
      >
        Check the sibling witnesses
      </button>
      {siblingNote ? (
        <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="sibling-witness-check">{JSON.stringify(siblingNote, null, 2)}</pre>
      ) : null}
      {familyNote ? (
        <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="family-program-check">{JSON.stringify(familyNote, null, 2)}</pre>
      ) : null}
      {poolNote ? (
        <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="pool-route-check">{JSON.stringify(poolNote, null, 2)}</pre>
      ) : null}
      {lineageNote ? (
        <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="lineage-check">{JSON.stringify(lineageNote, null, 2)}</pre>
      ) : null}
      {chessNote ? (
        <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="chess-match-check">{JSON.stringify(chessNote, null, 2)}</pre>
      ) : null}
      <label className="mt-4 block text-[12px] font-semibold text-white light:text-slate-900">
        Transaction id
        <input
          className="mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-black/30 px-2 font-mono text-[12px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
          value={indexTxInput}
          spellCheck="false"
          placeholder="Paste a transaction id. This page does not write a row."
          data-testid="agent-index-tx"
          onChange={(event) => setIndexTxInput(event.target.value)}
        />
      </label>
      <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-index">{show(indexState)}</pre>
      <h3 className="mt-4 text-[15px] font-semibold text-white light:text-slate-900">Studio button</h3>
      <p className="mt-2 text-[14px] leading-6 text-[#E7E9EE] light:text-slate-700">
        This readout is the spend control for the entry above. It stays off until that entry is in the compiled contract and the covenant id is indexed. Open Studio from the compile card when you want the interface for a saved covenant.
      </p>
      <pre className="mt-2 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-studio">{show(studioView)}</pre>
      <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="agent-studio-spend">{show(spendPreview)}</pre>
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        onClick={() => askNamedSpend('keep')}
      >
        Ask the wallet to sign the keep spend
      </button>
      <button
        type="button"
        className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
        onClick={() => askNamedSpend('lower')}
      >
        Ask the wallet to sign the lower spend
      </button>
      {spendSignNote ? <p className="mt-2 text-[14px] leading-6 text-[#E7E9EE] light:text-slate-700" data-testid="agent-spend-sign">{spendSignNote}</p> : null}
      <iframe
        className="mt-3 h-48 w-full rounded-xl border border-white/10 bg-black light:border-slate-200"
        title="Amount page preview"
        sandbox=""
        srcDoc={pagePreview.html}
        data-testid="agent-studio-page"
      />
    </section>
  );
}
