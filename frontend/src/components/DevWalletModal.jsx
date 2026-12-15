import { useState, useCallback, useEffect, useRef } from 'react';
import { useWallet, NETWORK_LABELS, getCurrentNetwork, onNetworkChange, deriveFromMnemonic, deriveFromPrivateKey, loadKaspaWasm, walletDisabledReason } from './WalletContext';
import { wasmLoadOutcome } from '../lib/walletProviderCore';
import { rosterAction } from '../lib/mobileWallet.js';
import { useDialog } from '../lib/useDialog';
import { isMainnet as isMainnetNetwork } from '../lib/network';
import { Key, Terminal, X, AlertTriangle, KeyRound, Wallet, ShieldCheck, ArrowRight, Check, Smartphone, Download } from '../lib/routeIcons.js';
import { Button } from './ui/Button';

// ── Standalone Dev Wallet Modal ──
// Covex is mainnet-only, so this always presents the mainnet connect flow (real wallet
// extensions + a non-custodial in-browser wallet generator). Keys are derived locally via
// kaspa-wasm and never leave the browser.

let _wasmModule = null;

async function ensureWasm() {
  if (_wasmModule) return _wasmModule;
  const wasm = await loadKaspaWasm();
  _wasmModule = wasm;
  return _wasmModule;
}

function generateRandomMnemonic() {
  return ensureWasm().then((wasm) => {
    const { Mnemonic } = wasm;
    const mnemonic = Mnemonic.random(24);
    const phrase = mnemonic.phrase;
    mnemonic.free();
    return phrase;
  });
}

export default function DevWalletModal({ isOpen, onClose }) {
  const walletCtx = useWallet();
  const { connectDevMode, disconnect, isDevMode, address: currentAddr } = walletCtx;
  const [network, setNetwork] = useState(() => getCurrentNetwork());
  const [tab, setTab] = useState('mnemonic');
  const [mnemonic, setMnemonic] = useState('');
  const [hexKey, setHexKey] = useState('');
  const [deriving, setDeriving] = useState(false);
  const [error, setError] = useState(null);
  const [derivedAddr, setDerivedAddr] = useState(null);
  const [isWasmReady, setIsWasmReady] = useState(false);
  // Honest kaspa-wasm load state: loadKaspaWasm RESOLVES null on failure (it never rejects),
  // so readiness must come from wasmLoadOutcome. The old then-handler declared ready
  // unconditionally, even when the module was null, and a real failure showed
  // "Loading WASM..." forever with no way out.
  const [wasmError, setWasmError] = useState(null);
  const wasmLoadAttempted = useRef(false);
  const titleId = 'dev-wallet-modal-title';
  const dialogRef = useDialog({ open: isOpen, onClose });

  // Listen for network changes while modal is open
  useEffect(() => {
    if (!isOpen) return;
    return onNetworkChange(setNetwork);
  }, [isOpen]);

  // Shared by the open-effect and the Retry button: re-attempts the EXISTING loader
  // (loadKaspaWasm clears its cached promise on failure, so calling again retries for real).
  const attemptWasmLoad = useCallback(() => {
    ensureWasm()
      .then((wasm) => {
        const outcome = wasmLoadOutcome(wasm);
        setIsWasmReady(outcome.ready);
        setWasmError(outcome.error);
      })
      .catch(() => {
        const outcome = wasmLoadOutcome(null);
        setIsWasmReady(outcome.ready);
        setWasmError(outcome.error);
      });
  }, []);

  useEffect(() => {
    if (!isOpen) return undefined;
    if (!wasmLoadAttempted.current) {
      wasmLoadAttempted.current = true;
      attemptWasmLoad();
    }
    // Reset on close (cleanup runs at the open -> closed transition, exactly when the
    // old close-effect fired; the modal renders null while closed so the values are
    // unobservable until the next open re-attempts the load).
    return () => {
      wasmLoadAttempted.current = false;
      setIsWasmReady(false);
      setWasmError(null);
    };
  }, [isOpen, attemptWasmLoad]);

  const handleDerive = useCallback(async () => {
    setError(null);
    setDerivedAddr(null);
    setDeriving(true);

    const isMainLocal = isMainnetNetwork(network);
    if (isMainLocal) {
      setError('Dev mode (mnemonic or hex) is disabled on Kaspa with real funds. Connect using a real wallet extension instead.');
      setDeriving(false);
      return;
    }

    try {
      let result;
      if (tab === 'mnemonic') {
        const trimmed = mnemonic.trim();
        if (!trimmed) throw new Error('Enter a recovery phrase');
        result = await deriveFromMnemonic(trimmed, network);  // normalized to mainnet inside
      } else {
        const trimmed = hexKey.trim();
        if (!trimmed) throw new Error('Enter a 64-character hex private key');
        result = await deriveFromPrivateKey(trimmed, network);
      }

      setDerivedAddr(result.address);
      connectDevMode({
        phrase: tab === 'mnemonic' ? mnemonic.trim() : undefined,
        hexKey: tab === 'hex' ? hexKey.trim() : undefined,
        privateKeyHex: result.privateKeyHex,
        address: result.address,
      });
    } catch (err) {
      console.error('Dev derivation error:', err);
      setError(err.message || 'Derivation failed');
    } finally {
      setDeriving(false);
    }
  }, [tab, mnemonic, hexKey, connectDevMode, network]);

  const handleGenerate = useCallback(async () => {
    setError(null);
    setDerivedAddr(null);
    setDeriving(true);
    try {
      const phrase = await generateRandomMnemonic();
      setMnemonic(phrase);
      setTab('mnemonic');
    } catch (err) {
      setError(err.message || 'Failed to generate wallet');
    } finally {
      setDeriving(false);
    }
  }, []);

  const handleDisconnect = useCallback(() => {
    disconnect();
    onClose();
  }, [disconnect, onClose]);

  if (!isOpen) return null;

  const isConnected = isDevMode && currentAddr;
  const netLabel = NETWORK_LABELS[network] || network;
  const isMainnet = isMainnetNetwork(network);

  // Tailwind v4 only emits classes that appear as literal strings, so dynamic
  // bg-${accentColor}-* interpolation renders blank. Use full literal class
  // strings per network instead.
  const A = isMainnet
    ? {
        tile: 'bg-red-600/20 border-red-600/30',
        icon: 'text-red-400',
        sub: 'text-red-500/80',
        netDot: 'bg-red-400',
        netBox: 'bg-red-500/[0.06] border-red-500/20 light:bg-red-50 light:border-red-200',
        strong: 'text-red-400 light:text-red-600',
        tabActive: 'bg-red-600/20 text-red-400 border-red-500',
        loadBox: 'bg-red-600/[0.04] border-red-600/20 light:bg-red-50 light:border-red-200',
        spinner: 'border-red-500/30 border-t-red-400',
        loadText: 'text-red-400 light:text-red-600',
        loadSub: 'text-red-500/60 light:text-red-500',
        derivedBox: 'bg-red-500/[0.04] border-red-500/20 light:bg-red-50 light:border-red-200',
        derivedLabel: 'text-red-400/60 light:text-red-500',
        derivedAddr: 'text-red-400 light:text-red-600',
        deriveBtn: 'bg-red-600 hover:bg-red-500',
      }
    : {
        tile: 'bg-yellow-600/20 border-yellow-600/30',
        icon: 'text-yellow-400',
        sub: 'text-yellow-500/80',
        netDot: 'bg-yellow-400',
        netBox: 'bg-yellow-500/[0.06] border-yellow-500/20 light:bg-yellow-50 light:border-yellow-200',
        strong: 'text-yellow-400 light:text-yellow-600',
        tabActive: 'bg-yellow-600/20 text-yellow-400 border-yellow-500',
        loadBox: 'bg-yellow-600/[0.04] border-yellow-600/20 light:bg-yellow-50 light:border-yellow-200',
        spinner: 'border-yellow-500/30 border-t-yellow-400',
        loadText: 'text-yellow-400 light:text-yellow-600',
        loadSub: 'text-yellow-500/60 light:text-yellow-500',
        derivedBox: 'bg-yellow-500/[0.04] border-yellow-500/20 light:bg-yellow-50 light:border-yellow-200',
        derivedLabel: 'text-yellow-400/60 light:text-yellow-600',
        derivedAddr: 'text-yellow-400 light:text-yellow-600',
        deriveBtn: 'bg-yellow-600 hover:bg-yellow-500',
      };

  if (isMainnet) {
    return <MainnetWalletModal walletContext={walletCtx} onClose={onClose} />;
  }

  if (isConnected) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label={`Dev wallet connected (${netLabel})`}
          className="w-full max-w-sm rounded-2xl border border-emerald-500/30 bg-[#0a0a0c] light:bg-white p-6 outline-none"
          onClick={e => e.stopPropagation()}
        >
          <div className="text-center">
            
            <div className="text-emerald-400 light:text-emerald-600 text-sm font-mono mb-1">Dev Mode Active ({netLabel})</div>
            <p className="text-xs font-mono text-white light:text-slate-900 break-all mb-4">{currentAddr}</p>
            <button onClick={handleDisconnect} className="w-full px-4 py-2.5 bg-red-600/10 border border-red-600/30 text-red-400 light:text-red-600 hover:bg-red-600/20 text-sm font-bold rounded-xl">
              Disconnect Dev Wallet
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-[999999] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-md bg-[#0a0a0a] light:bg-white border border-[#1f1f1f] light:border-slate-200 rounded-2xl shadow-ambient overflow-hidden animate-in zoom-in-95 duration-200 outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex justify-between items-center p-5 border-b border-[#1f1f1f] light:border-slate-200 bg-[#0d0d0d] light:bg-slate-50">
          <div className="flex items-center gap-2.5">
            <div className={`w-9 h-9 rounded-xl ${A.tile} border flex items-center justify-center`}>
              <Key size={18} className={A.icon} />
            </div>
            <div>
              <h3 id={titleId} className="text-base font-bold text-white light:text-slate-900">{netLabel} Dev Wallet</h3>
              <p className={`text-[10px] ${A.sub} font-mono uppercase tracking-wider`}>
                Isolated, Kaspa WASM, No Extensions
              </p>
            </div>
          </div>
          <button onClick={onClose} aria-label="Close" className="text-gray-300 light:text-slate-500 hover:text-white light:hover:text-slate-900 transition-colors">
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Network indicator */}
          <div className={`flex items-center gap-2 px-3 py-2 rounded-xl border ${A.netBox}`}>
            
            <span className="text-xs text-gray-200 light:text-slate-600">Keys will be derived for <strong className={A.strong}>{netLabel}</strong></span>
          </div>

          {!isWasmReady && !wasmError && !isConnected && (
            <div className={`p-4 rounded-xl border ${A.loadBox} flex items-center gap-3`}>
              <span className={`inline-block w-5 h-5 border-2 ${A.spinner} rounded-full animate-spin`} />
              <div>
                <p className={`text-sm ${A.loadText} font-semibold`}>Loading WASM...</p>
                <p className={`text-[10px] ${A.loadSub}`}>
                  Initializing kaspa-wasm cryptographic module (~11MB)
                </p>
              </div>
            </div>
          )}

          {wasmError && !isConnected && (
            <div className="p-4 rounded-xl border bg-red-500/[0.06] border-red-500/25 light:bg-red-50 light:border-red-200">
              <div className="flex items-start gap-2">
                <AlertTriangle size={15} className="text-red-400 shrink-0 mt-0.5" />
                <div className="flex-1">
                  <p className="text-sm text-red-300 light:text-red-700 font-semibold">WASM failed to load</p>
                  <p className="text-[11px] text-red-300/80 light:text-red-600 mt-0.5 leading-relaxed">{wasmError}</p>
                </div>
              </div>
              <button
                onClick={() => { setWasmError(null); attemptWasmLoad(); }}
                className="mt-3 w-full px-4 py-2 bg-red-600/10 border border-red-600/30 text-red-400 light:text-red-600 hover:bg-red-600/20 text-xs font-bold rounded-xl transition-all"
              >
                Retry loading WASM
              </button>
            </div>
          )}

          {isConnected && (
            <div className="p-4 rounded-xl bg-emerald-500/[0.06] light:bg-emerald-50 border border-emerald-500/30 light:border-emerald-200">
              <div className="flex items-center gap-2 mb-2">
                
                <span className="text-xs text-emerald-400 light:text-emerald-600 font-mono uppercase tracking-wider">Dev Mode Active</span>
              </div>
              <p className="text-sm font-mono text-white light:text-slate-900 break-all">{currentAddr}</p>
              <p className="text-[10px] text-emerald-400/50 light:text-emerald-600/70 mt-1">{netLabel}, Signing with locally-derived key</p>
              <button
                onClick={handleDisconnect}
                className="mt-3 w-full px-4 py-2 bg-red-600/10 border border-red-600/30 text-red-400 light:text-red-600 hover:bg-red-600/20 text-sm font-bold rounded-xl transition-all"
              >
                Disconnect Dev Wallet
              </button>
            </div>
          )}

          {!isConnected && (
            <>
              <div className="flex rounded-xl bg-[#111] light:bg-slate-100 border border-[#1f1f1f] light:border-slate-200 overflow-hidden">
                <button
                  onClick={() => { setTab('mnemonic'); setError(null); }}
                  disabled={!isWasmReady}
                  className={`flex-1 px-3 py-2 text-xs font-semibold transition-all ${
                    tab === 'mnemonic'
                      ? `${A.tabActive} border-b-2`
                      : 'text-gray-300 light:text-slate-500 hover:text-gray-300 light:hover:text-slate-700'
                  } disabled:opacity-40 disabled:cursor-not-allowed`}
                >
                  <Terminal size={12} className="inline mr-1" />
                  Mnemonic
                </button>
                <button
                  onClick={() => { setTab('hex'); setError(null); }}
                  disabled={!isWasmReady}
                  className={`flex-1 px-3 py-2 text-xs font-semibold transition-all ${
                    tab === 'hex'
                      ? `${A.tabActive} border-b-2`
                      : 'text-gray-300 light:text-slate-500 hover:text-gray-300 light:hover:text-slate-700'
                  } disabled:opacity-40 disabled:cursor-not-allowed`}
                >
                  <Key size={12} className="inline mr-1" />
                  Hex Key
                </button>
              </div>

              {tab === 'mnemonic' && (
                <button
                  onClick={handleGenerate}
                  disabled={!isWasmReady || deriving}
                  className="w-full px-4 py-2 bg-[#49EACB]/[0.06] border border-[#49EACB]/20 text-[#49EACB] hover:bg-[#49EACB]/[0.12] text-xs font-semibold rounded-xl transition-all duration-200 disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {deriving ? (
                    <span className="inline-block w-3.5 h-3.5 border-2 border-[#49EACB]/30 border-t-[#49EACB] rounded-full animate-spin" />
                  ) : (
                    <KeyRound size={14} />
                  )}
                  Generate New Wallet
                </button>
              )}

              {tab === 'mnemonic' && (
                <textarea
                  value={mnemonic}
                  onChange={(e) => { setMnemonic(e.target.value); setError(null); }}
                  rows={3}
                  placeholder="witch collapse practice feed shame open despair creek road again ice least"
                  disabled={!isWasmReady}
                  className="w-full px-3 py-2.5 text-xs font-mono bg-black/50 light:bg-white border border-gray-700 light:border-slate-300 rounded-xl text-gray-200 light:text-slate-900 placeholder:text-gray-500 light:placeholder:text-slate-500 focus:outline-none focus:border-yellow-500 transition-all disabled:opacity-30 disabled:cursor-not-allowed"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                />
              )}

              {tab === 'hex' && (
                <textarea
                  value={hexKey}
                  onChange={(e) => { setHexKey(e.target.value); setError(null); }}
                  rows={2}
                  placeholder="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
                  disabled={!isWasmReady}
                  className="w-full px-3 py-2.5 text-xs font-mono bg-black/50 light:bg-white border border-gray-700 light:border-slate-300 rounded-xl text-gray-200 light:text-slate-900 placeholder:text-gray-500 light:placeholder:text-slate-500 focus:outline-none focus:border-yellow-500 transition-all disabled:opacity-30 disabled:cursor-not-allowed"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                />
              )}

              {error && (
                <div className="p-3 rounded-xl bg-red-500/[0.06] light:bg-red-50 border border-red-500/20 light:border-red-200 flex items-start gap-2">
                  <AlertTriangle size={14} className="text-red-400 shrink-0 mt-0.5" />
                  <p className="text-xs text-red-300 light:text-red-700">{error}</p>
                </div>
              )}

              {derivedAddr && !error && (
                <div className={`p-3 rounded-xl border ${A.derivedBox}`}>
                  <p className={`text-[10px] ${A.derivedLabel} uppercase tracking-wider`}>Derived Address ({netLabel})</p>
                  <p className={`text-sm font-mono ${A.derivedAddr} break-all mt-1`}>{derivedAddr}</p>
                </div>
              )}

              <button
                onClick={handleDerive}
                disabled={!isWasmReady || deriving || (tab === 'mnemonic' ? !mnemonic.trim() : !hexKey.trim())}
                className={`w-full px-5 py-3 ${A.deriveBtn} text-black font-bold rounded-xl transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2`}
              >
                {deriving ? (
                  <>
                    <span className="inline-block w-4 h-4 border-2 border-black/30 border-t-black rounded-full animate-spin" />
                    Deriving Keys...
                  </>
                ) : !isWasmReady ? (
                  wasmError ? (
                    <>WASM unavailable - retry above</>
                  ) : (
                    <>
                      <span className="inline-block w-4 h-4 border-2 border-black/30 border-t-black rounded-full animate-spin" />
                      Loading WASM...
                    </>
                  )
                ) : (
                  <>
                    <Terminal size={16} />
                    Connect {netLabel} Dev Wallet
                  </>
                )}
              </button>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 pb-5">
          <p className="text-[10px] text-gray-200 light:text-slate-500 text-center leading-relaxed">
            Keys are derived locally via kaspa-wasm. Never leaves your browser.
            For covenant testing only, no real funds. {netLabel}.
          </p>
        </div>
      </div>
    </div>
  );
}

// ── Trustless in-app wallet generator (client-side keygen; key never leaves the browser) ──
// EXPORTED so the connect drawer's phone path can render this exact component rather than
// growing a second keygen. There is one in-browser key system in the app and this is it:
// Mnemonic.random(24) -> deriveFromMnemonic -> connectDevMode, all client-side.
export function GenerateWalletSection({ connectDevMode, onConnected }) {
  const [phase, setPhase] = useState('idle'); // idle | generated
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [phrase, setPhrase] = useState('');
  const [address, setAddress] = useState('');
  const [pk, setPk] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [copied, setCopied] = useState(null);
  const [ack1, setAck1] = useState(false);
  const [ack2, setAck2] = useState(false);

  const generate = useCallback(async () => {
    setErr(null); setBusy(true);
    try {
      const ph = await generateRandomMnemonic();               // Mnemonic.random(24), client-side
      const { privateKeyHex, address } = await deriveFromMnemonic(ph, 'mainnet'); // derived locally
      setPhrase(ph); setAddress(address); setPk(privateKeyHex); setPhase('generated');
    } catch (e) { setErr(e.message || 'Generation failed'); }
    finally { setBusy(false); }
  }, []);

  const copy = async (text, which) => {
    try { await navigator.clipboard.writeText(text); setCopied(which); setTimeout(() => setCopied(null), 1400); } catch { /* non-fatal: clipboard permission denied - the copy badge just never flashes */ }
  };

  const useThis = async () => {
    if (!ack1 || !ack2) return;
    const live = await connectDevMode({ phrase, privateKeyHex: pk, address }); // memory-only; never POSTed
    // Awaited, and only a true result dismisses the surface this renders in. connectDevMode
    // refuses when the one-time acknowledgment is declined; the old fire-and-forget call closed
    // the modal (and, since this section moved into the connect drawer, the drawer) on that
    // refusal, so the phrase just written down looked connected and was not.
    if (live === false) return;
    onConnected?.();
  };

  if (phase === 'idle') {
    return (
      <div className="browser-key-generate">
        <div className="browser-key-generate-title"><KeyRound size={15} aria-hidden="true" /> Create a new key</div>
        <p>A new Kaspa wallet starts at 0 KAS. Save its recovery phrase before funding it.</p>
        <Button onClick={generate} disabled={busy} className="browser-key-primary">
          {busy ? <span className="inline-block w-4 h-4 border-2 border-black/30 border-t-black rounded-full animate-spin" /> : <KeyRound size={15} />} Generate a new wallet
        </Button>
        {err && <p className="browser-key-error">{err}</p>}
      </div>
    );
  }

  return (
    <div className="browser-key-generated">
      <div className="browser-key-generated-title"><ShieldCheck size={15} aria-hidden="true" /> Your new wallet</div>

      <div>
        <div className="flex items-center justify-between mb-1">
          <span className="browser-key-label">Recovery phrase (24 words)</span>
          <button onClick={() => copy(phrase, 'phrase')} className="browser-key-text-button">{copied === 'phrase' ? 'Copied' : 'Copy'}</button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-1 text-[11px] font-mono">
          {phrase.split(' ').map((w, i) => (
            <div key={i} className="browser-key-word"><span>{i + 1}</span>{w}</div>
          ))}
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between mb-1">
          <span className="browser-key-label">Your address</span>
          <button onClick={() => copy(address, 'addr')} className="browser-key-text-button">{copied === 'addr' ? 'Copied' : 'Copy'}</button>
        </div>
        <p className="browser-key-address">{address}</p>
      </div>

      <div className="browser-key-advanced">
        <button onClick={() => setShowKey(v => !v)}>{showKey ? 'Hide' : 'Show'} private key (advanced)</button>
        {showKey && <button onClick={() => copy(pk, 'pk')}>{copied === 'pk' ? 'Copied' : 'Copy key'}</button>}
      </div>
      {showKey && <p className="browser-key-private">{pk}</p>}

      <div className="browser-key-danger">
        <p>Save your recovery phrase offline now. Anyone with it can spend your funds. Covex cannot recover it, and clearing this browser without the phrase loses the funds forever.</p>
      </div>

      <label className="browser-key-ack"><input type="checkbox" checked={ack1} onChange={e => setAck1(e.target.checked)} /> I have saved my recovery phrase somewhere safe and offline.</label>
      <label className="browser-key-ack"><input type="checkbox" checked={ack2} onChange={e => setAck2(e.target.checked)} /> I understand Covex cannot recover a lost phrase, and that browser-generated wallets are best for getting started (use a hardware wallet or extension for large amounts).</label>

      <Button onClick={useThis} disabled={!ack1 || !ack2} className="browser-key-primary">Use this wallet</Button>
      <p className="browser-key-footnote">Generated in this browser. The key stays in page memory and is discarded on reload or close. It is never sent to Covex.</p>
    </div>
  );
}

// ── Mainnet Wallet Modal - real wallet extensions + trustless in-app wallet generation ──
function MainnetWalletModal({ walletContext, onClose }) {
  const { wallets, connect, connecting, error, clearError, connectDevMode } = walletContext;
  const [showAll, setShowAll] = useState(false);
  const titleId = 'mainnet-wallet-modal-title';
  const dialogRef = useDialog({ open: true, onClose });
  // Re-detect periodically so a wallet extension that injects a moment after the modal opens
  // shows up as "Installed" without the user having to reopen.
  const [, setTick] = useState(0);
  useEffect(() => {
    const iv = setInterval(() => setTick((t) => t + 1), 400);
    const stop = setTimeout(() => clearInterval(iv), 8000);
    return () => { clearInterval(iv); clearTimeout(stop); };
  }, []);

  const isDet = (w) => !!(w.detect && w.detect());
  const detected = wallets.filter(isDet);
  const others = wallets.filter((w) => !isDet(w)).sort((a, b) => (b.recommended ? 1 : 0) - (a.recommended ? 1 : 0));

  // Single source of truth: every tap goes through the unified connect(). It decides one-click
  // connect (provider present) vs mobile open-app deep-link vs install, and never bounces
  // straight to download. connect() resolves a result object and never throws; failures
  // surface in the modal's error state, so close only on a REAL connection.
  const handleConnect = async (wallet) => {
    const res = await connect(wallet.id);
    if (res?.success) onClose();
  };

  const WalletRow = ({ wallet, primary }) => {
    const det = isDet(wallet);
    const action = rosterAction(wallet);
    // A roster entry this build cannot finish renders as a ROW here too, not a button. This
    // modal lists the same roster as the connect drawer, and on a phone that includes the
    // WalletConnect entry: left as a button it wore a download affordance for something no
    // download makes usable, and only said why AFTER a tap. connect() would still refuse it
    // with this exact string, so the two surfaces cannot drift; this just stops the tap.
    if (action.kind === 'disabled') {
      const reason = walletDisabledReason(wallet.id);
      return (
        <div className="w-full flex items-start gap-3 p-3.5 rounded-xl border border-white/[0.07] light:border-slate-200 bg-white/[0.02] light:bg-slate-50 opacity-80">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 overflow-hidden bg-black/40 light:bg-white border border-white/[0.06] light:border-slate-200">
            {wallet.logo ? (
              <img src={wallet.logo} alt={wallet.name} className="w-8 h-8 object-contain rounded" loading="lazy" decoding="async" onError={(e) => { e.target.style.display = 'none'; }} />
            ) : (
              <Wallet size={18} className="text-gray-400 light:text-slate-600" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-gray-300 light:text-slate-700 font-medium text-sm flex items-center gap-2 flex-wrap">
              <span className="truncate">{wallet.name}</span>
              <span className="text-[10px] uppercase tracking-wider bg-white/[0.04] light:bg-slate-100 text-gray-400 light:text-slate-600 border border-white/10 light:border-slate-200 px-1.5 py-0.5 rounded shrink-0">Not available yet</span>
            </div>
            <div className="text-xs text-gray-500 light:text-slate-500 mt-0.5">{wallet.sub}</div>
            {reason && <p className="mt-1 text-[11px] text-gray-500 light:text-slate-500 leading-snug">{reason}</p>}
          </div>
        </div>
      );
    }
    if (action.kind === 'hint') {
      return (
        <div className="w-full flex items-start gap-3 p-3.5 rounded-xl border border-white/[0.07] light:border-slate-200 bg-white/[0.02] light:bg-slate-50 opacity-80" data-wallet-id={wallet.id} data-wallet-action="hint">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 overflow-hidden bg-black/40 light:bg-white border border-white/[0.06] light:border-slate-200">
            {wallet.logo ? (
              <img src={wallet.logo} alt="" className="w-8 h-8 object-contain rounded" loading="lazy" decoding="async" onError={(e) => { e.target.style.display = 'none'; }} />
            ) : (
              <Wallet size={18} className="text-gray-400 light:text-slate-600" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-gray-300 light:text-slate-700 font-medium text-sm">{wallet.name}</div>
            <p className="mt-1 text-[11px] text-gray-500 light:text-slate-500 leading-snug">{action.label}</p>
          </div>
        </div>
      );
    }
    const isOpen = action.kind === 'open';
    return (
      <button
        onClick={() => handleConnect(wallet)}
        disabled={connecting}
        className={`w-full flex items-center gap-3 p-3.5 rounded-xl border transition-all group disabled:opacity-50 text-left motion-safe:hover:-translate-y-px ${
          primary
            ? 'border-kaspa-green/40 bg-kaspa-green/[0.07] light:bg-kaspa-green/[0.1] hover:border-kaspa-green/60 hover:bg-kaspa-green/[0.12]'
            : 'border-white/[0.07] light:border-slate-200 bg-white/[0.02] light:bg-slate-50 hover:border-white/20 light:hover:border-slate-300 hover:bg-white/[0.04] light:hover:bg-white'
        }`}
      >
        <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 overflow-hidden bg-black/40 light:bg-white border border-white/[0.06] light:border-slate-200">
          {wallet.logo ? (
            <img src={wallet.logo} alt={wallet.name} className="w-8 h-8 object-contain rounded" loading="lazy" decoding="async" onError={(e) => { e.target.style.display = 'none'; }} />
          ) : (
            <Wallet size={18} className="text-gray-400 light:text-slate-600" />
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-white light:text-slate-900 font-semibold text-sm flex items-center gap-2">
            {wallet.name}
            {det && <span className="inline-flex items-center gap-0.5 text-[10px] uppercase tracking-wide bg-kaspa-green/15 text-kaspa-green light:text-[#0d9488] border border-kaspa-green/30 px-1.5 py-0.5 rounded-full shrink-0 font-bold"><Check size={9} /> Installed</span>}
            {!det && wallet.recommended && <span className="text-[10px] uppercase tracking-wide bg-white/[0.06] light:bg-slate-100 text-gray-300 light:text-slate-600 px-1.5 py-0.5 rounded-full shrink-0 font-semibold">Recommended</span>}
          </div>
          <div className="text-xs text-gray-400 light:text-slate-500 mt-0.5">{det ? 'Tap to connect' : isOpen ? action.label : (wallet.sub || 'Install')}</div>
        </div>
        {det
          ? <ArrowRight size={16} className="text-kaspa-green shrink-0 group-hover:translate-x-0.5 transition-transform" />
          : isOpen
            ? <Smartphone size={15} className="text-kaspa-green shrink-0" />
            : <Download size={14} className="text-gray-500 light:text-slate-600 group-hover:text-gray-300 transition-colors shrink-0" />}
      </button>
    );
  };

  return (
    <div className="fixed inset-0 z-[999999] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-md rounded-3xl border border-white/10 light:border-slate-200 bg-[#0a0a0c] light:bg-white shadow-ambient overflow-hidden max-h-[90vh] overflow-y-auto overscroll-contain outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 p-5 border-b border-white/[0.06] light:border-slate-200 bg-white/[0.015] light:bg-slate-50/80">
          <div className="flex min-w-0 items-center gap-3">
            <div className="w-10 h-10 shrink-0 rounded-2xl bg-kaspa-green/10 border border-kaspa-green/25 flex items-center justify-center shadow-[0_0_24px_rgba(73,234,203,0.08)]">
              <Wallet size={18} className="text-kaspa-green" />
            </div>
            <div className="min-w-0">
              <h3 id={titleId} className="text-base font-bold tracking-tight text-white light:text-slate-900">Wallet access</h3>
              <p className="text-[11px] text-gray-400 light:text-slate-500 truncate">Connect or create on this device</p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close wallet panel"
            title="Back"
            className="group inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 light:border-slate-200 bg-white/[0.04] light:bg-white text-xs font-semibold text-gray-200 light:text-slate-600 hover:border-kaspa-green/40 hover:bg-kaspa-green/[0.07] hover:text-kaspa-green focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kaspa-green/60 transition-colors"
          >
            <ArrowRight size={16} className="transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <section aria-label="Wallet connection overview" className="rounded-2xl border border-white/[0.07] light:border-slate-200 bg-gradient-to-br from-white/[0.045] to-transparent light:from-slate-50 light:to-white p-4">
            <div className="flex items-start gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-kaspa-green/20 bg-kaspa-green/[0.08]">
                <ShieldCheck size={16} className="text-kaspa-green" aria-hidden="true" />
              </span>
              <div>
                <h4 className="text-sm font-semibold text-white light:text-slate-900">Choose how to approve actions</h4>
                <p className="mt-1 text-[12px] leading-relaxed text-gray-400 light:text-slate-600">Connect a wallet already on this device, install a compatible extension, or create a local wallet below.</p>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <span className="inline-flex items-center rounded-full border border-white/10 light:border-slate-200 bg-white/[0.03] light:bg-white px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-gray-400 light:text-slate-600">Non-custodial</span>
            </div>
          </section>

          {/* Installed wallets - one-click, surfaced first */}
          {detected.length > 0 && (
            <div className="space-y-2">
              <div className="text-[10px] uppercase tracking-widest text-kaspa-green/80 light:text-[#0d9488] font-bold flex items-center gap-1.5"><Check size={11} /> Ready on this device</div>
              {detected.map((w) => <WalletRow key={w.id} wallet={w} primary />)}
            </div>
          )}

          {detected.length === 0 && (
            <div className="p-3 rounded-xl bg-white/[0.03] light:bg-slate-50 border border-white/[0.07] light:border-slate-200 text-xs text-gray-300 light:text-slate-600 leading-relaxed flex items-start gap-2">
              <ShieldCheck size={15} className="text-kaspa-green shrink-0 mt-0.5" />
              <span>No Kaspa wallet detected yet. Pick one below to install it (one click), or create a new wallet right here. Kaspa uses real KAS - your keys never leave your wallet.</span>
            </div>
          )}

          {/* Other / installable wallets */}
          {others.length > 0 && (
            <div className="space-y-2">
              <div className="text-[10px] uppercase tracking-widest text-gray-400 light:text-slate-500 font-bold">{detected.length ? 'Add another wallet' : 'Wallet extensions'}</div>
              {(showAll ? others : others.slice(0, detected.length ? 3 : 5)).map((w) => <WalletRow key={w.id} wallet={w} />)}
              {others.length > (detected.length ? 3 : 5) && (
                <button onClick={() => setShowAll((s) => !s)} className="w-full text-center text-[11px] font-semibold text-kaspa-green light:text-[#0d9488] hover:text-kaspa-green/80 py-1.5">
                  {showAll ? 'Show fewer' : `Show ${others.length - (detected.length ? 3 : 5)} more wallets`}
                </button>
              )}
            </div>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-red-500/[0.06] light:bg-red-50 border border-red-500/20 light:border-red-200 flex items-start gap-2">
              <AlertTriangle size={14} className="text-red-400 shrink-0 mt-0.5" />
              <div className="min-w-0 flex-1">
                <p className="text-xs text-red-300 light:text-red-700 break-words">{error}</p>
                <div className="mt-2 flex items-center gap-3 flex-wrap">
                  <button
                    onClick={() => {
                      clearError();
                      onClose();
                      if (typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('covex:open-wallet-drawer'));
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-kaspa-green/15 hover:bg-kaspa-green/25 border border-kaspa-green/30 text-[11px] font-bold text-kaspa-green light:text-[#0d9488] transition-colors"
                  >
                    <Wallet size={11} /> Open the wallet connector
                    <ArrowRight size={11} />
                  </button>
                  <button onClick={clearError} className="text-[10px] text-red-400/70 light:text-red-500 hover:text-red-300">Dismiss</button>
                </div>
              </div>
            </div>
          )}

          {connecting && (
            <div className="p-3 rounded-xl bg-kaspa-green/[0.05] light:bg-kaspa-green/[0.1] border border-kaspa-green/20 text-center flex items-center justify-center gap-2">
              <span className="inline-block w-4 h-4 border-2 border-kaspa-green/30 border-t-kaspa-green rounded-full animate-spin" />
              <p className="text-sm text-kaspa-green light:text-[#0d9488]">Approve the connection in your wallet...</p>
            </div>
          )}

          <div className="flex items-center gap-3 py-1">
            <div className="flex-1 h-px bg-white/10 light:bg-slate-200" />
            <span className="text-[10px] uppercase tracking-widest text-gray-500 light:text-slate-600">Create a wallet in this browser</span>
            <div className="flex-1 h-px bg-white/10 light:bg-slate-200" />
          </div>
          <GenerateWalletSection connectDevMode={connectDevMode} onConnected={onClose} />
        </div>

        <div className="p-5 border-t border-white/[0.06] light:border-slate-200">
          <p className="text-[10px] text-gray-500 light:text-slate-600 text-center leading-relaxed">
            Non-custodial. Covex never holds your keys or funds. Activity on Kaspa uses real KAS from your own wallet.
          </p>
        </div>
      </div>
    </div>
  );
}
