// ClaimForm.jsx. The lookup and proof behind Build's small
// "Made a covenant elsewhere? Claim it" section. Moved out of the retired Claim page
// with the same proof: a signature from a key the script names, or
// the SilverScript source that recompiles to the exact script on chain. Covex reads the chain and
// checks the proof; nothing moves on Kaspa. When the claim is proved (or is already yours),
// onClaimed gets it and Build carries on exactly as after a compile and a funding.
import { useLayoutEffect, useEffect, useMemo, useRef, useState } from 'react';
import { useWallet } from './WalletContext';
import { extractSpec } from '../lib/covenantSpec/extract.js';
import { challenge, compileSource, ctorValuesFromChain, eventRecord, eventSources, lookupTarget, prove, resolveClaimInput } from '../lib/claim/claimApi.js';
import { ctorArgsFrom, ctorValuesFromRecord, fieldLabel, humanize, kasOf, plainText, middle, namedKeys, scriptHashOf, typeLabel, xonlyOfAddress, claimInputHint, parseClaimInput } from '../lib/claim/claimModel.js';
import { boundedApproval } from '../lib/approvalWindow.js';
import { claimPoint } from '../lib/claim/claimOutput.js';
import { checkClaimReceipt, claimChoices, handoffMatches, sameClaimPoint, sameClaimTarget, selectClaimCoin } from '../lib/claim/selectClaimCoin.js';
import { ChainId } from './ChainId.jsx';
import '../sites/covenantSite.css';
import '../pages/claimCovenant.css';

const openWallet = () => { if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer')); };

function Mono({ value, kind = 'id' }) {
  if (!value) return 'None';
  return <ChainId value={value} kind={kind} />;
}

function WalletLine({ address, keys }) {
  if (!address) {
    return (
      <div className="cl-wallet-line">
        <p className="cs-fine">Connect the wallet that holds a key this covenant names. Your wallet signs a one time challenge. Nothing is sent and no KAS moves.</p>
        <button type="button" className="cs-btn cs-btn-solid cs-btn-sm" onClick={openWallet}>Connect Covex Wallet</button>
      </div>
    );
  }
  const x = xonlyOfAddress(address);
  const hit = keys.some((k) => k.xonly_hex === x);
  return (
    <div className={`cl-wallet-line ${hit ? 'cl-ok' : 'cl-warn'}`} role="status">
      <p className="cs-fine">{hit ? 'Your connected wallet holds one of the keys this script names.' : 'Your connected wallet is not one of the keys this script names.'} <ChainId value={address} kind="address" /></p>
      {!hit ? <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={openWallet}>Switch wallet</button> : null}
    </div>
  );
}

function SourceForm({ target, record, onVerified, verified, redeemHint, handoff }) {
  const [source, setSource] = useState('');
  const [fromFile, setFromFile] = useState(false);
  const [values, setValues] = useState({});
  const [state, setState] = useState({ busy: false, error: '', note: '' });
  const spec = useMemo(() => { try { return source.trim() ? extractSpec(source) : null; } catch { return null; } }, [source]);
  const params = spec?.params || [];
  const revision = useRef(null);
  const invalidate = () => {
    revision.current = Symbol();
    onVerified(null);
    setState({ busy: false, error: '', note: '' });
  };
  useEffect(() => {
    const read = revision.current;
    if (record?.kind && !source && !handoff?.source) {
      (async () => {
        const [list, row] = await Promise.all([eventSources(record.kind), record.ctor ? null : eventRecord(record.covenant_id)]);
        if (read !== revision.current || !list.length) return;
        const ctor = record.ctor || (row ? { ...(row.state || {}), ...(row.ctor_values || {}) } : null);
        const rh = target?.redeem_hex;
        // Pick the version whose code, with the values read from the chain, gives this exact script.
        for (const got of list) {
          if (read !== revision.current) return;
          let sp;
          try { sp = extractSpec(got.source); } catch { continue; }
          let vals = ctorValuesFromRecord(sp.params, ctor);
          if (rh) { try { vals = { ...vals, ...(await ctorValuesFromChain(got.source, sp, rh)) }; } catch { /* keep record values */ } }
          if (read !== revision.current) return;
          let match;
          try { const out = await compileSource(got.source, ctorArgsFrom(sp.params, vals)); match = out.hash === target.script_hash; } catch { match = false; }
          if (match || got === list[list.length - 1]) {
            if (read !== revision.current) return;
            setFromFile(true);
            setSource(got.source);
            setValues(vals);
            setState((x) => ({ ...x, note: match ? 'The source on file for this event and the values in its script are filled in. Check the source to confirm.' : 'A source on file for this event is filled in. Its values did not all come from the chain, so check them.' }));
            return;
          }
        }
      })().catch(() => {});
    }
    return () => { revision.current = Symbol(); };
  }, [record]); // eslint-disable-line react-hooks/exhaustive-deps
  // Build handed over the covenant it just created: its source and the values read from its own script.
  useEffect(() => {
    if (!handoff?.source || source || !target || handoff.script_hash !== target.script_hash) return;
    const read = revision.current;
    (async () => {
      let sp;
      try { sp = extractSpec(handoff.source); } catch { return; }
      setSource(handoff.source);
      setFromFile(true);
      let values;
      try { values = await ctorValuesFromChain(handoff.source, sp, handoff.redeem_hex); } catch { /* typed by hand then */ }
      if (read !== revision.current) return;
      if (values) setValues(values);
      setState((x) => ({ ...x, note: 'Filled in from Build. Check the source to confirm it recompiles to this covenant.' }));
    })();
  }, [handoff, target]); // eslint-disable-line react-hooks/exhaustive-deps
  const redeem = target?.redeem_hex || redeemHint || '';
  const fromChain = async () => {
    invalidate();
    const read = revision.current;
    setState({ busy: true, error: '', note: '' });
    try {
      const got = await ctorValuesFromChain(source, spec, redeem);
      if (read !== revision.current) return;
      const n = Object.keys(got).length;
      setValues((v) => ({ ...v, ...got }));
      onVerified(null);
      setState({ busy: false, error: n ? '' : 'The values could not be read from this script. Type them in.', note: n ? `Read ${n} of ${params.length} values from the script on chain. Check them, then check the source.` : '' });
    } catch (e) {
      if (read !== revision.current) return;
      setState({ busy: false, error: String(e.message || e), note: '' });
    }
  };
  const check = async () => {
    invalidate();
    const read = revision.current;
    setState({ busy: true, error: '', note: '' });
    try {
      const args = ctorArgsFrom(params, values);
      const out = await compileSource(source, args);
      if (read !== revision.current) return;
      if (out.hash !== target.script_hash || scriptHashOf(out.redeemHex) !== target.script_hash) {
        setState({ busy: false, error: `This compiles to a different covenant (${middle(out.hash, 8, 6)}), not the one at this address (${middle(target.script_hash, 8, 6)}). Check every constructor value and the exact source.`, note: '' });
        onVerified(null);
        return;
      }
      setState({ busy: false, error: '', note: '' });
      onVerified({ source, constructor_args: args, redeemHex: out.redeemHex, spec });
    } catch (e) {
      if (read !== revision.current) return;
      setState({ busy: false, error: String(e.message || e), note: '' });
      onVerified(null);
    }
  };
  return (
    <div className="cl-source" style={{ gridAutoColumns: 'minmax(0, 1fr)' }}>
      {fromFile ? (
        <div className="cl-field">
          <span className="cl-field-label">SilverScript source</span>
          <div className="cl-row cl-srcfile">
            <span className="cs-fine">The source on file for this event, {source.length.toLocaleString('en-US')} characters.</span>
            <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => { try { const u = URL.createObjectURL(new Blob([source], { type: 'text/plain' })); const el = document.createElement('a'); el.href = u; el.download = `${String(spec?.contract || 'covenant').toLowerCase()}.sil`; document.body.appendChild(el); el.click(); el.remove(); setTimeout(() => URL.revokeObjectURL(u), 2000); } catch { /* ignore */ } }}>Download source</button>
            <button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" onClick={() => { setFromFile(false); setSource(''); setValues({}); invalidate(); }}>Use a different source</button>
          </div>
        </div>
      ) : (
      <label className="cl-field">
        <span className="cl-field-label">SilverScript source</span>
        <textarea className="cl-input cl-code" rows={10} spellCheck={false} value={source} onChange={(e) => { setSource(e.target.value); invalidate(); }} placeholder={'pragma silverscript ^0.1.0;\ncontract MyCovenant(...) { ... }'} aria-label="SilverScript source" />
      </label>
      )}
      {state.note ? <p className="cs-fine">{state.note}</p> : null}
      {source.trim() && !spec ? <p className="cs-error" role="alert">No contract header was found in this source.</p> : null}
      {params.length ? (
        <fieldset className="cl-ctor">
          <legend className="cl-field-label">Constructor values, as they were at deploy</legend>
          {params.map((p) => (
            <label key={p.name} className="cl-field">
              <span className="cl-field-label">{fieldLabel(p.name)} <span className="cl-type">{typeLabel(p.type)}</span></span>
              <input className="cl-input cs-mono" value={values[p.name] ?? ''} onChange={(e) => { setValues((v) => ({ ...v, [p.name]: e.target.value })); invalidate(); }} inputMode={p.type === 'int' ? 'numeric' : 'text'} placeholder={p.type === 'int' ? '0' : p.type === 'bool' ? 'true or false' : '64 hex characters or kaspa:q...'} autoComplete="off" spellCheck={false} />
            </label>
          ))}
        </fieldset>
      ) : null}
      <div className="cl-row">
        {redeem && params.length ? <button type="button" className="cs-btn cs-btn-ghost" onClick={fromChain} disabled={!spec || state.busy}>Read the values from the chain</button> : null}
        <button type="button" className="cs-btn cs-btn-ghost" onClick={check} disabled={!spec || state.busy}>{state.busy ? 'Compiling on the pinned silverc' : 'Check the source'}</button>
        {verified ? <span className="cs-badge" role="status">Recompiles to this covenant exactly</span> : null}
      </div>
      {state.error ? <p className="cs-error" role="alert">{plainText(state.error)}</p> : null}
    </div>
  );
}

const outputList = { display: 'flex', flexDirection: 'column', minWidth: 0 };
const outputButton = { ...outputList, appearance: 'none', width: '100%', alignItems: 'stretch', overflowWrap: 'anywhere' };
const outputLine = { display: 'block', marginTop: 5, overflowWrap: 'anywhere' };
const outputText = coin => coin.tx_id + ':' + coin.index;

function Found({ data, onReset, choices, onChoose, submitted }) {
  const coins = data.coins || [];
  return (
    <section className="cs-panel cl-found" aria-label="What Covex read from the chain">
      <div className="cs-panel-head"><h3 className="cl-block-title">What Covex read from the chain</h3><button type="button" className="cs-btn cs-btn-ghost cs-btn-sm" disabled={submitted} onClick={onReset}>Change</button></div>
      {choices.length > 1 || (choices.length === 1 && !data.outpoint) ? (
        <div className="cl-choose" style={outputList} role="group" aria-label="Choose the output to claim">
          <h4 className="cl-block-title">Choose the output to claim</h4>
          <p className="cs-fine">This address has several outputs. Match the transaction ID, output index and amount to your receipt.</p>
          {choices.map(coin => (
            <button type="button" className="cl-pick" key={outputText(coin)} aria-pressed={sameClaimPoint(coin, data.outpoint)}
              style={{ ...outputButton, borderColor: sameClaimPoint(coin, data.outpoint) ? 'var(--cs-accent)' : undefined }}
              disabled={submitted} onClick={() => onChoose(coin)}>
              <span className="cl-pick-kas" style={{ display: 'block' }}>{sameClaimPoint(coin, data.outpoint) ? 'Selected · ' : ''}{kasOf(coin.value_sompi)}</span>
              <span className="cs-mono cl-pick-addr" style={outputLine}>{outputText(coin)}</span>
            </button>
          ))}
        </div>
      ) : null}
      <dl className="cl-kv">
        <div><dt>Covenant address</dt><dd><Mono value={data.address} kind="address" /></dd></div>
        {data.outpoint && choices.length === 1 ? <>
          <div><dt>Selected output</dt><dd><span className="cs-mono" style={{ overflowWrap: 'anywhere' }}>{outputText(data.outpoint)}</span></dd></div>
          <div><dt>Amount at this output</dt><dd><strong>{kasOf(data.selected_coin.value_sompi)}</strong></dd></div>
        </> : null}
        {data.outpoint && data.covenant_id ? <div><dt>Covenant ID</dt><dd><Mono value={data.covenant_id} /></dd></div> : null}
        <div><dt>Total at this address</dt><dd><strong>{kasOf(data.balance_sompi)}</strong> in {coins.length} {coins.length === 1 ? 'coin' : 'coins'}</dd></div>
        <div><dt>Script hash</dt><dd><Mono value={data.script_hash} kind="script" /></dd></div>
        <div><dt>Script</dt><dd>{data.redeem_hex ? `${(data.redeem_hex.length / 2).toLocaleString('en-US')} bytes, matches the address` : 'Not revealed on chain yet. Paste it or its source below.'}</dd></div>
        {data.redeem_hex ? <div><dt>Keys it names</dt><dd>{(data.named_keys || []).length ? data.named_keys.map((k) => <span key={k.xonly_hex} className="cl-keychip"><ChainId value={k.xonly_hex} kind="pubkey" /></span>) : 'None. Prove it with its source.'}</dd></div> : null}
        {data.outpoint && data.covex_record?.kind ? <div><dt>Covex record</dt><dd>Recorded on Covex as a {humanize(data.covex_record.kind)} event</dd></div> : null}
      </dl>
      <p className="cs-fine">Read just now from the Covex Kaspa node. Reading and claiming never send KAS.</p>
    </section>
  );
}

function ClaimedElsewhere({ claim }) {
  return (
    <section className="cs-panel cl-state" role="status" aria-label="Already claimed">
      <h3 className="cl-block-title">Already claimed</h3>
      <p className="cs-panel-lede">A wallet proved this covenant with a {claim.proof === 'key' ? 'key the script names' : 'matching source'}: <span className="cs-mono">{middle(claim.claimer_address, 12, 6)}</span>.</p>
      {claim.proof === 'source' && claim.provisional ? <p className="cs-fine">It was proved with its source only. A wallet that signs with one of the keys this script names can take the claim over below.</p> : null}
    </section>
  );
}

export default function ClaimForm({ initialQuery = '', handoff = null, onClaimed = null } = {}) {
  const walletCtx = useWallet();
  const { address } = walletCtx;
  const signMessage = walletCtx.signClaimMessage || walletCtx.signMessage;
  const [input, setInput] = useState(initialQuery || '');
  const [phase, setPhase] = useState('find'); // find | choose | prove
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [candidates, setCandidates] = useState([]);
  const [reading, setReading] = useState(null);
  const [redeemPaste, setRedeemPaste] = useState('');
  const [method, setMethod] = useState('key');
  const [verified, setVerified] = useState(null);
  const inputRef = useRef(null);
  const pending = useRef(null);
  const selected = reading?.selected;
  const data = selected || reading?.raw;
  const sourceHandoff = handoffMatches(handoff, selected, address) ? handoff : null;
  const redeemHex = data?.redeem_hex || (redeemPaste && scriptHashOf(redeemPaste) === data?.script_hash ? redeemPaste.trim().toLowerCase().replace(/^0x/, '') : '');
  const keys = useMemo(() => redeemHex ? namedKeys(redeemHex) : [], [redeemHex]);
  const walletX = xonlyOfAddress(address);
  const walletHolds = keys.some((k) => k.xonly_hex === walletX);
  const mine = !!(data?.claim && address && data.claim.claimer_address === address);
  const existingPoint = claimPoint(data?.claim?.latest_coin || data?.claim?.coin_at_claim);
  const otherOutput = selected && !!data?.claim && (
    (data.claim.covenant_id && data.claim.covenant_id !== selected.covenant_id) ||
    (existingPoint && !sameClaimPoint(existingPoint, selected.outpoint))
  );

  // The wallet can change while a node read, challenge or approval is pending.
  // Keep the user's output visible but discard authority from the previous session.
  const stop = () => {
    pending.current?.controller.abort();
    pending.current = null;
  };
  useLayoutEffect(() => () => stop(), []);
  useLayoutEffect(() => {
    if (!pending.current?.approval) return;
    const sent = pending.current.submitted;
    stop();
    setBusy('');
    setError(sent ? 'Wallet changed while the proof was being checked. Review your claims before trying again.' :
      'Wallet changed. Review the selected output and sign again with the correct wallet.');
  }, [address, walletCtx.activeWalletId, walletCtx.appNetwork, walletCtx.networkMismatch]);

  const choose = (raw, choices, coin) => {
    stop();
    const target = coin ? selectClaimCoin(raw, coin) : null;
    setReading({ raw, choices, selected: target });
    setVerified(null);
    setBusy('');
    setPhase('prove');
    setError(raw.on_chain ? '' : 'The node shows no unspent coin at this address. It may be spent already, or not confirmed yet.');
    const own = target?.claim && address && target.claim.claimer_address === address && !target.claim.source_sha256;
    setMethod(own ? 'source' : target?.redeem_hex && namedKeys(target.redeem_hex).length ? 'key' :
      target?.covex_record?.kind || target?.redeem_hex ? 'source' : 'key');
  };

  const find = async (raw, candidate = null) => {
    stop();
    const attempt = { controller: new AbortController() };
    pending.current = attempt;
    const q = String(raw ?? input).trim();
    setInput(q);
    setError(''); setReading(null); setVerified(null); setRedeemPaste('');
    setBusy('Looking it up');
    try {
      const results = candidate ? [candidate] : await resolveClaimInput(q);
      if (attempt !== pending.current) return;
      if (!results.length) throw new Error('No matching covenant output was found. Check the transaction and output index.');
      if (results.length > 1) { setCandidates(results); setPhase('choose'); return; }
      const [match] = results;
      setBusy('Reading the coin from the Covex node');
      const lookup = await lookupTarget(match.address);
      if (attempt !== pending.current) return;
      const explicit = !!candidate || parseClaimInput(q).kind === 'outpoint';
      const { choices, initial } = claimChoices(lookup, match, explicit);
      setRedeemPaste(match.redeem || '');
      choose(lookup, choices, initial);
    } catch (e) {
      if (attempt === pending.current) { setError(String(e.message || e)); setPhase(candidate ? 'choose' : 'find'); }
    } finally {
      if (attempt === pending.current) { pending.current = null; setBusy(''); }
    }
  };

  useEffect(() => {
    if (!initialQuery) return undefined;
    const run = setTimeout(() => find(initialQuery), 0);
    return () => clearTimeout(run);
  }, [initialQuery]); // eslint-disable-line react-hooks/exhaustive-deps

  const reset = (focus = true) => {
    stop();
    setPhase('find'); setReading(null); setVerified(null); setError(''); setCandidates([]); setBusy(''); setRedeemPaste('');
    if (focus) setTimeout(() => inputRef.current?.focus(), 0);
  };

  const takeover = !!(selected?.claim && selected.claim.proof === 'source' && selected.claim.provisional && !mine);
  const addSource = !!(selected?.claim && mine && !selected.claim.source_sha256);
  const showProve = !!selected && !otherOutput && (!selected.claim || takeover || addSource);
  const proofMethod = addSource ? 'source' : takeover ? 'key' : method;

  const sign = async () => {
    if (pending.current || !showProve) return;
    setError('');
    if (!address) { openWallet(); return; }
    if (walletCtx.networkMismatch || (walletCtx.appNetwork && !['mainnet', 'mainnet-1'].includes(walletCtx.appNetwork))) {
      setError('Connect a Kaspa mainnet wallet before claiming.'); return;
    }
    if (typeof signMessage !== 'function') { setError('This wallet cannot sign a message. Connect a wallet.'); return; }
    const useSource = proofMethod === 'source';
    if (useSource && !verified) { setError('Check the source first. It has to recompile to this covenant.'); return; }
    if (!useSource && !redeemHex) { setError('Paste the redeem script first, or prove the covenant with its source.'); return; }
    if (!useSource && !walletHolds) { setError('The connected wallet is not one of the keys this script names. Connect that wallet, or prove it with the source.'); return; }
    const attempt = { approval: true, controller: new AbortController() };
    const { signal } = attempt.controller;
    pending.current = attempt;
    try {
      if (walletCtx.prepareWalletWindow?.() === false) throw new Error('Allow the wallet window and try claiming again.');
      setBusy('Checking the selected output');
      const fresh = await lookupTarget(data.address);
      signal.throwIfAborted();
      if (!sameClaimTarget(selected, selectClaimCoin(fresh, selected.outpoint))) {
        throw new Error('The output or claim changed. Find it again before signing.');
      }
      setBusy('Getting a one time challenge');
      const ch = await challenge(data.script_hash, 'output', selected.outpoint);
      signal.throwIfAborted();
      setBusy('Waiting for your wallet to sign');
      attempt.signing = true;
      const reply = await boundedApproval(() => signMessage(ch.message, null, signal), 120000, 'Approval expired. Review the output and try again.', signal);
      signal.throwIfAborted();
      attempt.signing = false;
      const signature = typeof reply === 'string' ? reply : reply?.signature;
      if (!signature || typeof signature !== 'string') throw new Error('The wallet did not sign.');
      setBusy('Checking the proof');
      const name = data.covex_record?.kind ? humanize(data.covex_record.kind).replace(/^./, c => c.toUpperCase()) : '';
      const body = {
        target: data.address, signer_address: address, signature, nonce: ch.nonce, outpoint: selected.outpoint,
        site: { name, description: '', listed: false },
        ...(useSource ? { source: verified.source, constructor_args: verified.constructor_args } : { redeem_hex: redeemHex }),
        ...(selected.covenant_id ? { covenant_id: selected.covenant_id } : {}),
        ...(sourceHandoff?.genesis_tx_id ? { genesis_tx_id: sourceHandoff.genesis_tx_id } : {}),
      };
      attempt.submitted = true;
      const r = await boundedApproval(() => prove(body), 20000,
        'The proof result is unknown. Check your claims before trying again.', signal);
      signal.throwIfAborted();
      if (r.ok !== true) throw new Error(r.error || 'The proof was refused. Find the covenant again to refresh its status.');
      checkClaimReceipt(r.claim, selected, address);
      if (onClaimed) onClaimed(r.claim, selected);
    } catch (e) {
      if (attempt !== pending.current) return;
      const m = attempt.submitted && (e instanceof TypeError || e.name === 'AbortError')
        ? 'The proof result is unknown. Check your claims before trying again.' : String(e.message || e);
      setError(attempt.signing && /reject|denied|cancel/i.test(m) ? 'You cancelled the signature in the wallet. Nothing was claimed.' : m);
    } finally {
      if (attempt === pending.current) { stop(); setBusy(''); }
    }
  };

  return (
    <div className="cs-site cl-page cl-embed" style={{ '--cs-accent': '#49EACB' }}>
      <div className="cl-main">
        {phase === 'find' || phase === 'choose' ? (
          <section className="cl-find" aria-label="Find the covenant">
            <form className="cl-hero-find" onSubmit={(e) => { e.preventDefault(); find(); }}>
              <label className="cl-hero-field">
                <span className="sr-only">Covenant address, transaction id, covenant id or script hex</span>
                <input ref={inputRef} className="cl-hero-input cs-mono" value={input} onChange={(e) => { reset(false); setInput(e.target.value); }} placeholder="kaspa:p... or hex" autoComplete="off" autoCapitalize="off" spellCheck={false} aria-describedby="cl-find-help" data-testid="build-claim-input" />
                <button type="submit" className="cl-hero-go" disabled={!!busy || !input.trim()}>{busy ? 'Reading' : 'Find it'}</button>
              </label>
            </form>
            <p id="cl-find-help" className="cl-hero-hint">{claimInputHint(input)}</p>
            {busy ? <p className="cl-pending" role="status"><span className="cl-spin" aria-hidden="true" />{busy}</p> : null}
            {error ? <p className="cs-error" role="alert">{error}</p> : null}
            {phase === 'choose' ? (
              <div className="cl-choose" style={outputList} role="group" aria-label="Pick the covenant output">
                <h3 className="cl-block-title">That transaction has {candidates.length} covenant outputs</h3>
                {candidates.map(c => (
                  <button key={c.outpoint ? outputText(c.outpoint) : c.address} type="button" className="cl-pick"
                    style={outputButton} onClick={() => find(input, c)}>
                    <span className="cs-mono" style={{ overflowWrap: 'anywhere' }}>{c.outpoint ? outputText(c.outpoint) : c.address}</span>
                    <span className="cl-pick-kind" style={outputLine}>{c.why} · {middle(c.address, 14, 8)}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </section>
        ) : null}

        {phase === 'prove' && data ? (
          <div className="cl-grid">
            <Found data={data} onReset={() => reset()} choices={reading.choices} submitted={busy === 'Checking the proof'}
              onChoose={coin => { if (!sameClaimPoint(coin, selected?.outpoint)) choose(reading.raw, reading.choices, coin); }} />
            <div className="cl-col">
              {otherOutput ? <p className="cs-error" role="alert">The existing claim points to another output. Choose that output or refresh the lookup.</p> : null}
              {selected && !otherOutput && data.claim && !mine ? <ClaimedElsewhere claim={data.claim} /> : null}
              {selected && !otherOutput && mine && data.claim?.source_sha256 ? (
                <section className="cs-panel" aria-label="Continue with your claim">
                  <p className="cs-panel-lede">Your wallet already claimed this covenant. Bring it into Build and continue.</p>
                  <button type="button" className="cs-btn cs-btn-solid cs-btn-wide" data-testid="build-claim-continue" onClick={() => onClaimed && onClaimed(data.claim, data)}>Bring it into Build</button>
                </section>
              ) : null}
              {error ? <p className="cs-error" role="alert">{error}</p> : null}
              {showProve ? (
                <section className="cs-panel" aria-label="Prove it is yours">
                  <h3 className="cl-block-title">{addSource ? 'Add its source' : 'Prove it is yours'}</h3>
                  {addSource ? <p className="cs-fine">Your wallet claimed it with a key. Add the source that recompiles to this script, so Build can compile it and you can continue to deploy.</p> : null}
                  <fieldset disabled={!!busy} style={{ border: 0, margin: 0, padding: 0, minWidth: 0, display: 'grid', gridAutoColumns: 'minmax(0, 1fr)', gap: 12 }}>
                  <div className="cl-tabs" role="tablist" aria-label="Proof">
                    {!addSource ? <button type="button" role="tab" aria-selected={proofMethod === 'key'} className={`cl-tab${proofMethod === 'key' ? ' cl-tab-on' : ''}`} onClick={() => { setMethod('key'); setVerified(null); }}>Sign with its key</button> : null}
                    {!takeover ? <button type="button" role="tab" aria-selected={proofMethod === 'source'} className={`cl-tab${proofMethod === 'source' ? ' cl-tab-on' : ''}`} onClick={() => setMethod('source')}>Prove with its source</button> : null}
                  </div>
                  {proofMethod === 'key' ? (
                    <div className="cl-method" style={{ gridAutoColumns: 'minmax(0, 1fr)' }}>
                      <p className="cs-panel-lede">If the script names your key, one signature proves it. The wallet signs a one time message from Covex, not a transaction. Build then asks for its source to compile it.</p>
                      {!data.redeem_hex ? (
                        <label className="cl-field">
                          <span className="cl-field-label">Redeem script hex</span>
                          <textarea className="cl-input cl-code" rows={4} value={redeemPaste} onChange={(e) => setRedeemPaste(e.target.value)} spellCheck={false} placeholder="The script this address commits to" aria-label="Redeem script hex" />
                          {redeemPaste && !redeemHex ? <span className="cs-error" role="alert">This script does not hash to this address.</span> : null}
                          {redeemHex ? <span className="cs-badge">Matches the address</span> : null}
                        </label>
                      ) : null}
                      {redeemHex && !keys.length ? <p className="cs-fine">This script names no key, so it can only be proved with its source.</p> : null}
                      {redeemHex && keys.length ? <WalletLine address={address} keys={keys} /> : null}
                    </div>
                  ) : (
                    <div className="cl-method" style={{ gridAutoColumns: 'minmax(0, 1fr)' }}>
                      <p className="cs-panel-lede">Paste the SilverScript and the constructor values it was deployed with. They compile on the pinned silverc and must give this exact script. {keys.length && !addSource ? 'A key holder can take over a provisional source claim.' : ''}</p>
                      <SourceForm target={data} record={data.covex_record} verified={verified} onVerified={setVerified} redeemHint={redeemHex} key={outputText(selected.outpoint)} handoff={sourceHandoff} />
                      {address ? <div className="cl-wallet-line"><p className="cs-fine">Signing wallet <ChainId value={address} kind="address" /></p></div> : null}
                      {!address ? <div className="cl-wallet-line"><p className="cs-fine">Your wallet signs the claim so Covex knows who made it.</p><button type="button" className="cs-btn cs-btn-solid cs-btn-sm" onClick={openWallet}>Connect Covex Wallet</button></div> : null}
                    </div>
                  )}
                  </fieldset>
                  <p className="cs-fine" data-testid="claim-selection">
                    {addSource ? 'Add source to' : takeover ? 'Take over' : 'Claim'} output {selected.outpoint.index} · {kasOf(selected.selected_coin.value_sompi)}
                    <br /><span className="cs-mono" style={{ overflowWrap: 'anywhere' }}>{outputText(selected.outpoint)}</span>
                  </p>
                  <button type="button" className="cs-btn cs-btn-solid cs-btn-wide" data-testid="build-claim-sign" onClick={sign} disabled={!!busy || (proofMethod === 'source' ? !verified : !redeemHex || !keys.length)}>{busy || (!address ? 'Connect wallet to sign' : addSource ? 'Sign and add the source' : takeover ? 'Sign to take over the claim' : 'Sign the claim')}</button>
                  {busy ? <p className="cl-pending" role="status"><span className="cl-spin" aria-hidden="true" />{busy}</p> : null}
                  <p className="cs-fine">Signing proves the covenant is yours. It does not move a coin or change the script.</p>
                </section>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
