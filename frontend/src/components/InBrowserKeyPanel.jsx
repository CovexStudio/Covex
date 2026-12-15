// InBrowserKeyPanel.jsx - the phone path that actually signs.
//
// WHY THIS EXISTS. Every covenant-signing wallet in the roster is a desktop browser
// extension, so for a long time the connect drawer's answer to a phone was prose: read this
// paragraph, then go find a laptop. That was wrong twice over. It was wrong as advice,
// because the in-browser key signer works on a phone now (the kaspa-wasm bootstrap resolves
// and derives an address in a mobile viewport), and it was wrong as design, because the one
// working option was the only one not offered as an option.
//
// So the drawer offers it as a row like any other wallet, and this panel is what opens
// behind that row. It is deliberately NOT a second key system: it renders the SAME
// GenerateWalletSection the wallet modal uses, and its import form calls the same
// deriveFromMnemonic / deriveFromPrivateKey / connectDevMode the rest of the app does. One
// key system and one custody story.
//
// THE CUSTODY STORY, and why it is stated this bluntly. A key generated or imported here
// lives only in this page's memory until reload or close. That is a genuinely weaker posture than an
// extension holding the key behind its own lock, and MultisigCosignPanel already says so to
// co-signers in exactly these terms. Saying it softly here would be the same overclaim the
// wallet layer refuses everywhere else, and this surface has the higher duty: it is where
// somebody chooses the posture, not where they are reminded of one they already chose.

import { useCallback, useState } from 'react';
import { useWallet, deriveFromMnemonic, deriveFromPrivateKey } from './WalletContext';
import { GenerateWalletSection } from './DevWalletModal.jsx';
import { AlertTriangle, KeyRound, ShieldCheck, ChevronDown } from '../lib/routeIcons.js';

// The trade-off, in the codebase's own voice. Exported so the claims it makes can be
// asserted without a DOM, the same way NetworkMismatchNotice and CovenantSignerExplainer are.
export function InBrowserKeyCustodyNotice() {
  return (
    <details className="browser-key-custody">
      <summary>
        <AlertTriangle size={14} aria-hidden="true" />
        <span>Understand temporary key storage</span>
        <ChevronDown className="browser-key-custody-chevron" size={14} aria-hidden="true" />
      </summary>
      <div>
        <p>
          The key is generated or imported here and held only in this page&apos;s memory until reload
          or close. It is never written to browser storage. That is a weaker custody posture than a
          hardware-backed wallet extension, which keeps its key behind its own lock.
        </p>
        <p>
          It is the right choice for a covenant you are creating on a phone. It is not the right
          place for life savings. Save the recovery phrase or private key before funding. Reloading
          or closing this page discards the live key, and Covex cannot recover it or the funds.
        </p>
      </div>
    </details>
  );
}

// Import an existing wallet. Same two derivations the wallet modal uses, and the result goes
// through connectDevMode like every other in-browser key, so nothing here is a private path.
function ImportExistingKey({ connectDevMode, network, onConnected }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState('mnemonic');
  const [phrase, setPhrase] = useState('');
  const [hexKey, setHexKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const submit = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      let live;
      if (mode === 'hex') {
        const trimmed = hexKey.trim();
        if (!trimmed) throw new Error('Enter a 64-character hex private key');
        const { privateKeyHex, address } = await deriveFromPrivateKey(trimmed, network);
        // hexKey is carried alongside so connectDevMode can tell a wallet the user brought
        // from a hardcoded fixture, which stays blocked on Kaspa.
        live = await connectDevMode({ hexKey: trimmed, privateKeyHex, address });
      } else {
        const trimmed = phrase.trim();
        if (!trimmed) throw new Error('Enter your recovery phrase');
        const { privateKeyHex, address } = await deriveFromMnemonic(trimmed, network);
        live = await connectDevMode({ phrase: trimmed, privateKeyHex, address });
      }
      // Only a real connection closes the drawer. connectDevMode refuses (and says why in the
      // drawer's own error row) when the one-time acknowledgment is declined, and closing on
      // that would tell someone their key is live when it is not.
      if (live === false) return;
      onConnected?.();
    } catch (e) {
      setError(e?.message || 'Could not derive a wallet from that input');
    } finally {
      setBusy(false);
    }
  }, [mode, phrase, hexKey, network, connectDevMode, onConnected]);

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="browser-key-import-trigger"
      >
        <KeyRound size={13} className="shrink-0" /> I already have a phrase or key
        <ChevronDown size={13} className="shrink-0" />
      </button>
    );
  }

  return (
    <div className="browser-key-import">
      <div className="browser-key-import-title">Import an existing wallet</div>
      <div className="browser-key-import-tabs">
        <button
          onClick={() => { setMode('mnemonic'); setError(null); }}
          className={`flex-1 py-2 text-[11px] font-semibold transition-colors ${mode === 'mnemonic' ? 'bg-[#49EACB]/15 text-[#49EACB]' : 'text-gray-300 light:text-slate-500'}`}
        >Recovery phrase</button>
        <button
          onClick={() => { setMode('hex'); setError(null); }}
          className={`flex-1 py-2 text-[11px] font-semibold transition-colors ${mode === 'hex' ? 'bg-[#49EACB]/15 text-[#49EACB]' : 'text-gray-300 light:text-slate-500'}`}
        >Hex key</button>
      </div>

      {mode === 'mnemonic' ? (
        <textarea
          value={phrase}
          onChange={(e) => { setPhrase(e.target.value); setError(null); }}
          rows={3}
          placeholder="12 to 24 recovery words from another Kaspa wallet"
          className="w-full px-3 py-2 text-xs font-mono bg-black/50 light:bg-white border border-gray-700 light:border-slate-300 rounded-xl text-gray-200 light:text-slate-900 placeholder:text-gray-500 light:placeholder:text-slate-500 focus:outline-none focus:border-[#49EACB] transition-colors"
          spellCheck={false}
          autoCapitalize="none"
          autoCorrect="off"
        />
      ) : (
        <input
          type="password"
          value={hexKey}
          onChange={(e) => { setHexKey(e.target.value); setError(null); }}
          placeholder="64 hex characters (32 bytes)"
          className="w-full px-3 py-2 text-xs font-mono bg-black/50 light:bg-white border border-gray-700 light:border-slate-300 rounded-xl text-gray-200 light:text-slate-900 placeholder:text-gray-500 light:placeholder:text-slate-500 focus:outline-none focus:border-[#49EACB] transition-colors"
          spellCheck={false}
        />
      )}

      {error && <p className="text-[11px] text-red-300 light:text-red-700 leading-snug">{error}</p>}

      <button
        onClick={submit}
        disabled={busy}
        className="w-full py-2.5 min-h-[44px] rounded-xl bg-[#49EACB]/15 border border-[#49EACB]/40 text-[12px] font-bold text-[#49EACB] hover:bg-[#49EACB]/25 disabled:opacity-50 transition-colors"
      >
        {busy ? 'Deriving locally...' : 'Use this wallet'}
      </button>
      <p className="text-[10px] text-gray-500 light:text-slate-500 leading-relaxed">
        Derived in this browser through the Kaspa WASM module. Nothing you type here is sent to
        Covex or to any server.
      </p>
    </div>
  );
}

/**
 * The panel the drawer's in-browser key row expands into.
 *
 * @param {() => void} [onConnected] called once a key is live, so the drawer can close.
 */
export default function InBrowserKeyPanel({ onConnected }) {
  const { connectDevMode, appNetwork } = useWallet();

  return (
    <div className="browser-key-panel">
      {/* No kicker: the row that opens this panel already names it, and the drawer group above
          that already says "Sign on this phone". A third heading in 40 vertical pixels reads as
          a new section rather than the body of the row you just tapped. */}
      <p className="browser-key-intro">
        <ShieldCheck size={14} className="text-[#49EACB] shrink-0 mt-0.5" />
        <span>
          Create or import a temporary key for covenant signing in this tab. Reloading this page
          discards it. To keep a wallet after reload, use{' '}
          <a href="https://wallet.covex.studio" target="_blank" rel="noreferrer">Covex Wallet</a>.
        </span>
      </p>

      <InBrowserKeyCustodyNotice />

      <GenerateWalletSection connectDevMode={connectDevMode} onConnected={onConnected} />
      <ImportExistingKey
        connectDevMode={connectDevMode}
        network={appNetwork}
        onConnected={onConnected}
      />
    </div>
  );
}
