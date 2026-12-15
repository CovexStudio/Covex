import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useWallet } from './WalletContext';
import EventChrome from './EventChrome.jsx';
import { apiUrl } from '../lib/apiBase';
import { fetchNowDaa } from '../lib/composer/nowDaa.js';
import { projectedTipDaa, absoluteProgress } from '../lib/liveTrackers.js';
import LiveTrackersBar from './LiveTrackersBar.jsx';
import { hexToBytes } from '../lib/redeemer/covenantRedeemer.js';
import { encodeKaspaAddress, ADDRESS_VERSION } from '../lib/multiparty/kaspaAddress.js';
import { fundingKeyXonly, intendedDeployRedeemHex } from '../lib/redeemer/intendedDeployRedeem';
import { buildMakerRedeem, nextSwitchAddress } from '../lib/studio/makers';
import { DAA_PER_DAY, deadmanRedeemHex } from '../lib/studio/deadmanScript';
import { AMOUNT_CHIPS, DAY_CHIPS } from '../lib/lockRooms.js';
import { covenantProfile } from '../lib/covenantProfile.js';
import { liveLockRecord, publishLiveLock } from '../lib/covenantReuse.js';
import { payerFromClick } from '../lib/walletClick.js';

const TICK = 'switch-hall';

function addressFromXonly(hex) {
  try {
    const h = String(hex || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(h)) return '';
    return encodeKaspaAddress(hexToBytes(h), { version: ADDRESS_VERSION.PUBKEY });
  } catch {
    return '';
  }
}

function parseKas(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+(\.\d{1,8})?$/.test(text)) throw new Error('Amount is in KAS, with at most 8 decimal places.');
  const [whole, frac = ''] = text.split('.');
  const sompi = BigInt(whole) * 100000000n + BigInt((frac + '00000000').slice(0, 8));
  if (sompi < 10_000_000n) throw new Error('Send at least 0.1 KAS.');
  return Number(sompi) / 1e8;
}

function parseLockDaa({ mode, days, daa, tip }) {
  if (mode === 'daa') {
    const score = Number(String(daa || '').replace(/[^\d]/g, ''));
    if (!Number.isSafeInteger(score) || score <= 0) throw new Error('Type the DAA score the heir waits for.');
    if (Number.isSafeInteger(tip) && tip > 0 && score <= tip) {
      throw new Error('The heir score must be after the live DAA tip.');
    }
    return score;
  }
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > 3650) {
    throw new Error('The window is 1 to 3650 whole days, or type a DAA score.');
  }
  if (!Number.isSafeInteger(tip) || tip <= 0) throw new Error('Wait for the live DAA tip, then arm the switch.');
  return tip + n * DAA_PER_DAY;
}

export default function SwitchHall({
  chrome = false,
  visitor = false,
  covenant = null,
  profile = null,
  pageId = '',
}) {
  const {
    address, canSignCovenant, covenantSignReason, prepareWalletWindow,
    signCovenantDeploy, signCovenantSpend, connect, signMessage,
  } = useWallet();
  const liveProfile = profile || covenantProfile(covenant || {});
  const params = liveProfile?.params || {};
  const pageTx = String(covenant?.tx_id || '').split(':')[0];
  const pageKind = covenant?.redeem_kind || '';
  const pageRedeem = covenant?.redeem_script_hex || '';
  const heirFromScript = addressFromXonly(params.heir);
  const lockFromScript = Number(params.lockDaa || String(pageKind).split(':')[1] || 0);

  const [heir, setHeir] = useState(heirFromScript);
  const [stake, setStake] = useState('1');
  const [days, setDays] = useState('7');
  const [daa, setDaa] = useState(lockFromScript > 0 ? String(lockFromScript) : '');
  const [mode, setMode] = useState('days');
  const [status, setStatus] = useState('');
  const [txid, setTxid] = useState('');
  const [busy, setBusy] = useState('');
  const [receipt, setReceipt] = useState(null);
  const [tipReading, setTipReading] = useState(null);
  const [clockMs, setClockMs] = useState(() => Date.now());

  useEffect(() => {
    if (heirFromScript && !heir) setHeir(heirFromScript);
  }, [heirFromScript, heir]);

  useEffect(() => {
    let liveFlag = true;
    const pull = async () => {
      const reading = await fetchNowDaa('mainnet');
      if (liveFlag && reading.state === 'live') setTipReading(reading);
    };
    pull();
    const iv = setInterval(pull, 2000);
    const clock = setInterval(() => setClockMs(Date.now()), 250);
    return () => {
      liveFlag = false;
      clearInterval(iv);
      clearInterval(clock);
    };
  }, []);

  const tip = projectedTipDaa(tipReading?.nowDaa, tipReading?.fetchedAtMs, clockMs)
    ?? (Number.isFinite(tipReading?.nowDaa) ? tipReading.nowDaa : null);
  const tipNow = Number.isFinite(Number(tip)) ? Math.floor(Number(tip)) : 0;
  const lockedKas = Number(covenant?.current_balance_kas);
  const live = Boolean(pageTx && pageRedeem && Number.isFinite(lockedKas) && lockedKas > 0);
  const heirReady = Boolean(live && tipNow > 0 && lockFromScript > 0 && tipNow >= lockFromScript);
  const liveProgress = lockFromScript
    ? absoluteProgress({ tipDaa: tipNow || null, lockDaa: lockFromScript })
    : null;
  const previewDaa = (() => {
    try {
      return parseLockDaa({ mode, days, daa, tip: tipNow });
    } catch {
      return null;
    }
  })();

  function openWallet() {
    if (typeof prepareWalletWindow !== 'function' || prepareWalletWindow()) return true;
    setStatus('Allow pop-ups for covex.studio, then press the button again.');
    return false;
  }

  async function payerFor(action) {
    try {
      return await payerFromClick({
        address,
        canSignCovenant,
        covenantSignReason,
        prepareWalletWindow,
        connect,
        action,
      });
    } catch (error) {
      setStatus(error?.message || 'The wallet did not open.');
      return '';
    }
  }

  async function connectNow() {
    if (!openWallet()) return;
    try {
      await connect('CovexWeb');
    } catch (error) {
      setStatus(error?.message || 'The wallet did not open.');
    }
  }

  async function shareLiveLock(record, signer = address) {
    if (!pageId || typeof signMessage !== 'function' || !signer) return;
    await publishLiveLock({
      covenantId: pageId,
      address: signer,
      signMessage,
      prepareWalletWindow,
      liveLock: liveLockRecord(record),
    });
  }

  async function armSwitch(payer = address) {
    setStatus('Preparing the switch.');
    setTxid('');
    const owner = fundingKeyXonly(payer);
      const stakeKas = parseKas(stake);
      const lockDaa = parseLockDaa({ mode, days, daa, tip: tipNow });
      const built = buildMakerRedeem({
        maker: 'switch',
        ownerXonly: owner,
        counterparty: heir,
        days: 1,
        tipDaa: tipNow,
        absoluteLockDaa: lockDaa,
        network: 'mainnet',
      });
      const redeemHex = intendedDeployRedeemHex(built.redeem, owner);
      const prep = await fetch(apiUrl('/covenant/p2sh/prepare-deploy'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          network: 'mainnet',
          deployer_addr: payer,
          stake_kas: stakeKas,
          redeem: built.redeem,
        }),
      }).then((row) => row.json());
      if (!prep.success) throw new Error(prep.error || 'The switch could not be prepared.');
      const signed = await signCovenantDeploy(prep, {
        signerXonly: prep.signer_xonly || owner,
        intendedRedeemHex: redeemHex,
        deployerAddress: payer,
        stakeSompi: Math.round(stakeKas * 1e8),
      });
      const submitted = await fetch(apiUrl('/covenant/p2sh/submit-deploy'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: prep.session_id, signatures: signed.signatures }),
      }).then((row) => row.json());
      if (!submitted.success) throw new Error(submitted.error || 'The switch was not broadcast.');
      const id = String(submitted.deploy_tx_id || '').split(':')[0];
      setTxid(id);
      setStatus(`Armed. DAA ${built.lockDaa}. The script pays the full locked amount to you or the heir.`);
      try {
        await shareLiveLock({
          txId: id,
          address: submitted.p2sh_address || '',
          redeemHex,
          redeemKind: String(prep.redeem_kind || `deadman:${built.lockDaa}`),
        }, payer);
        setStatus(`Armed. DAA ${built.lockDaa}. This page now follows the new switch.`);
      } catch { /* the coin is live even if the page update is later */ }
  }

  async function spend({ branch, destination, approved = false, payer = address }) {
    const owner = fundingKeyXonly(payer);
    if (!pageTx || !pageRedeem || !pageKind) {
      throw new Error('This page needs the live switch coin.');
    }
    if (!/^kaspa:[a-z0-9]+$/i.test(destination)) {
      throw new Error('The destination must be a kaspa address.');
    }
    if (!approved) {
      setReceipt({ branch, destination });
      setStatus('Review this spend, then sign. The script still decides whether Kaspa allows it.');
      return;
    }
    const prep = await fetch(apiUrl('/covenant/p2sh/prepare-spend'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        network: 'mainnet',
        deploy_tx_id: pageTx,
        destination_addr: destination,
        redeem_script_hex: pageRedeem,
        redeem_kind: pageKind,
        branch,
      }),
    }).then((row) => row.json());
    if (!prep.success) throw new Error(prep.error || 'The spend could not be prepared.');
    const signed = await signCovenantSpend(prep.spend_plan, {
      intendedDest: destination,
      signerXonly: owner,
    });
    const signature = signed.signatures?.[0]?.signature_hex;
    if (!signature) throw new Error('The wallet did not return a signature.');
    const submitted = await fetch(apiUrl('/covenant/p2sh/submit-signed'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: prep.session_id,
        signature_hex: signature,
        signatures: [{ signer_xonly: owner, signature_hex: signature }],
      }),
    }).then((row) => row.json());
    if (!submitted.success) throw new Error(submitted.error || 'The spend was not broadcast.');
    setReceipt(null);
    setTxid(String(submitted.spend_tx_id || submitted.txid || ''));
    setStatus(`Submitted. ${submitted.spend_tx_id || submitted.txid || ''}`);
  }

  async function renewSwitch(payer = address) {
    const owner = fundingKeyXonly(payer);
    if (!pageTx || !pageRedeem) throw new Error('This page needs the live switch coin.');
    const lockDaa = parseLockDaa({ mode, days, daa, tip: tipNow });
    const built = buildMakerRedeem({
      maker: 'switch',
      ownerXonly: owner,
      counterparty: heir || heirFromScript,
      days: 1,
      tipDaa: tipNow,
      absoluteLockDaa: lockDaa,
      network: 'mainnet',
    });
    const destination = nextSwitchAddress(owner, built.counterparty, built.lockDaa);
    const nextHex = deadmanRedeemHex(owner, built.counterparty, built.lockDaa);
    const prep = await fetch(apiUrl('/covenant/p2sh/prepare-spend'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        network: 'mainnet',
        deploy_tx_id: pageTx,
        destination_addr: destination,
        redeem_script_hex: pageRedeem,
        redeem_kind: pageKind,
        branch: 'owner',
      }),
    }).then((row) => row.json());
    if (!prep.success) throw new Error(prep.error || 'The restart could not be prepared.');
    const signed = await signCovenantSpend(prep.spend_plan, {
      intendedDest: destination,
      signerXonly: owner,
    });
    const submitted = await fetch(apiUrl('/covenant/p2sh/submit-signed'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session_id: prep.session_id,
        signature_hex: signed.signatures?.[0]?.signature_hex,
        signatures: signed.signatures,
        next_redeem_hex: nextHex,
      }),
    }).then((row) => row.json());
    if (!submitted.success) throw new Error(submitted.error || 'The restart was not broadcast.');
    const nextId = String(submitted.spend_tx_id || submitted.txid || '');
    setTxid(nextId);
    setStatus(`Restarted. Next score ${built.lockDaa}.`);
    try {
      await shareLiveLock({
        txId: nextId,
        address: destination,
        redeemHex: nextHex,
        redeemKind: `deadman:${built.lockDaa}`,
      }, payer);
      setStatus(`Restarted. Next score ${built.lockDaa}. This page follows the new window.`);
    } catch { /* the restart coin is live even if the page update is later */ }
  }

  async function run(action) {
    if (busy) return;
    const needs = action === 'arm' ? 'arm a switch'
      : action === 'renew' ? 'restart this switch'
        : action === 'owner' ? 'move this coin'
          : action === 'heir' ? 'take this coin as the heir'
            : 'sign';
    const payer = action === 'confirm' ? address : await payerFor(needs);
    if (!payer) return;
    setBusy(action);
    setStatus('');
    try {
      if (action === 'arm') await armSwitch(payer);
      else if (action === 'renew') await renewSwitch(payer);
      else if (action === 'owner') await spend({ branch: 'owner', destination: payer, payer });
      else if (action === 'heir') await spend({ branch: 'heir', destination: payer, payer });
      else if (action === 'confirm' && receipt) await spend({ ...receipt, approved: true, payer });
    } catch (error) {
      setStatus(error?.message || 'The switch did not move.');
    } finally {
      setBusy('');
    }
  }

  const mint = 'rk-btn rk-btn-gold';
  const line = 'rk-btn rk-btn-line';

  return (
    <div className={`raffle-king ${TICK}`}>
      {chrome ? (
        <EventChrome
          covenant={covenant}
          emptyCoin={!live}
          lockedKas={live ? lockedKas : null}
        />
      ) : null}

      <section className="raffle-king-hero">
        <img src="/event-photos/quiet-chair.jpg" alt="" />
        <div className="raffle-king-hero-veil" />
        <div className="raffle-king-copy">
          <p className="raffle-king-kicker" data-live={live ? 'yes' : 'no'}>
            {live ? 'Armed switch' : "Deadman's Switch"}
          </p>
          <h1>Stay present, or the <span className="text-kaspa-green light:text-teal-700">heir</span> takes it.</h1>
          <p className="raffle-king-lede">
            You choose the amount, the wait, and the heir. Your key can move the coin any time.
            After the DAA score, the heir key can take it. The script pays the locked amount in full.
            A network fee comes from a spare coin in your wallet.
          </p>
          <div className="rk-actions" style={{ marginTop: '1.25rem' }}>
            {!address ? (
              <button type="button" className={mint} onClick={connectNow}>Connect Covex Wallet</button>
            ) : (
              <button type="button" className={mint} disabled={!!busy} onClick={() => run('arm')}>
                Arm a switch
              </button>
            )}
            <a className={line} href="#dm-board" style={{ display: 'inline-flex', alignItems: 'center' }}>
              Open the board
            </a>
          </div>
        </div>
      </section>

      <div className="raffle-king-stage" id="dm-board">
        <img className="raffle-king-stage-photo" src="/event-photos/quiet-chair.jpg" alt="" />
        <div className="raffle-king-meters">
          <div className="raffle-king-meter">
            <p>Locked now</p>
            <strong>{live ? `${lockedKas.toFixed(2)} KAS` : 'none'}</strong>
          </div>
          <div className="raffle-king-meter" data-live-daa="1">
            <p>DAA tip</p>
            <strong>{tipNow > 0 ? tipNow.toLocaleString() : '...'}</strong>
          </div>
          <div className="raffle-king-meter">
            <p>Heir score</p>
            <strong>{lockFromScript > 0 ? lockFromScript.toLocaleString() : 'set below'}</strong>
          </div>
          <div className="raffle-king-meter">
            <p>Heir path</p>
            <strong>{heirReady ? 'Open' : live ? 'Waiting' : 'Unarmed'}</strong>
          </div>
        </div>
        <LiveTrackersBar
          lockedKas={live ? lockedKas : null}
          lockedVerified={live}
          tipDaa={tipNow || null}
          progress={liveProgress}
        />

        <div className="raffle-king-booths">
          <div className="rk-booth">
            <h2>Arm a switch</h2>
            <p className="lede">
              Amount, wait, and heir are yours. Chips are shortcuts. Type any KAS amount and either a day count or a DAA score.
              {previewDaa ? ` This window lands at DAA ${previewDaa.toLocaleString()}.` : ''}
            </p>
            <label className="rk-hint" htmlFor="dm-heir">Heir address</label>
            <input
              id="dm-heir"
              value={heir}
              onChange={(e) => setHeir(e.target.value)}
              placeholder="kaspa:q..."
              autoComplete="off"
              spellCheck={false}
            />
            <p className="rk-hint">Amount (KAS)</p>
            <div className="rk-actions">
              {AMOUNT_CHIPS.map((chip) => (
                <button key={chip} type="button" className={stake === chip ? mint : line} onClick={() => setStake(chip)}>
                  {chip}
                </button>
              ))}
            </div>
            <input value={stake} onChange={(e) => setStake(e.target.value)} inputMode="decimal" />
            <div className="rk-actions" style={{ marginTop: '0.75rem' }}>
              <button type="button" className={mode === 'days' ? mint : line} onClick={() => setMode('days')}>Wait in days</button>
              <button type="button" className={mode === 'daa' ? mint : line} onClick={() => setMode('daa')}>Wait at a DAA score</button>
            </div>
            {mode === 'days' ? (
              <>
                <div className="rk-actions">
                  {DAY_CHIPS.map((chip) => (
                    <button key={chip} type="button" className={String(days) === chip ? mint : line} onClick={() => setDays(chip)}>
                      {chip}d
                    </button>
                  ))}
                </div>
                <input value={days} onChange={(e) => { setMode('days'); setDays(e.target.value); }} inputMode="numeric" />
              </>
            ) : (
              <input
                value={daa}
                onChange={(e) => { setMode('daa'); setDaa(e.target.value.replace(/[^\d]/g, '')); }}
                placeholder={tipNow ? String(tipNow + DAA_PER_DAY) : 'DAA score'}
                inputMode="numeric"
              />
            )}
            <div className="rk-actions">
              <button type="button" className={mint} disabled={!!busy} onClick={() => run('arm')}>
                {busy === 'arm' ? 'Waiting for the wallet' : 'Arm this amount'}
              </button>
            </div>
          </div>

          <div className="rk-booth">
            <h2>This live coin</h2>
            <p className="lede">
              {live
                ? `Owner can move it now. Heir can take it ${heirReady ? 'now' : `after DAA ${lockFromScript.toLocaleString()}`}. Restart writes a new score from the fields on the left.`
                : 'Arm a switch to put a coin on this board.'}
            </p>
            <div className="rk-actions">
              <button type="button" className={mint} disabled={!!busy || !live} onClick={() => run('renew')}>
                {busy === 'renew' ? 'Waiting for the wallet' : "I'm still here"}
              </button>
              <button type="button" className={line} disabled={!!busy || !live} onClick={() => run('owner')}>
                Send it to my wallet
              </button>
              <button type="button" className={line} disabled={!!busy || !live} onClick={() => run('heir')}>
                Take it as the heir
              </button>
            </div>
            {heirFromScript ? <p className="rk-hint">Heir on this coin: {heirFromScript}</p> : null}
          </div>
        </div>

        {receipt ? (
          <div className="rk-booth" style={{ marginTop: '1rem' }} data-lock-receipt="1">
            <h2>Review</h2>
            <p className="lede">Sign a spend to your wallet. The script still decides whether Kaspa allows it.</p>
            <p className="rk-addr">{receipt.destination}</p>
            <div className="rk-actions">
              <button type="button" className={mint} disabled={!!busy} onClick={() => run('confirm')}>
                {busy === 'confirm' ? 'Waiting for the wallet' : 'Review in your wallet'}
              </button>
              <button type="button" className={line} disabled={!!busy} onClick={() => { setReceipt(null); setStatus(''); }}>
                Back
              </button>
            </div>
          </div>
        ) : null}

        {status ? <p className="rk-status" role="status">{status}</p> : null}
        {txid ? (
          <p className="rk-addr">
            <Link to={`/covenant/${txid}`}>{txid}</Link>
          </p>
        ) : null}
      </div>
    </div>
  );
}
