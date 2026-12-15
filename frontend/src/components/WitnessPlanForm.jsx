import { useContext, useEffect, useMemo, useState } from 'react';
import { planSiteSpend, SITE_PROOF_SENTENCE } from '../lib/covenantRail.js';
import { schnorrXonlyHexFromAddress } from '../lib/multiparty/kaspaAddress.js';
import { WalletContext } from './WalletContext.jsx';
import SiteSpendSubmit from './SiteSpendSubmit.jsx';
import { ChainId } from './ChainId.jsx';

let fieldSeq = 0;
const nextId = () => {
  fieldSeq += 1;
  return `p${fieldSeq}`;
};

function emptyField(kind) {
  return { id: nextId(), label: kind === 'signature' ? 'Signature' : 'Witness', kind };
}

function emptyOutput(scriptHex = '') {
  return { id: nextId(), label: 'Output', scriptHex, amountSompi: '' };
}

const inputClass = 'mt-1 h-11 w-full rounded-xl border border-white/10 bg-[#10131a] px-3 text-[16px] text-[#f7f8fa]';
const chipClass = 'inline-flex min-h-11 items-center justify-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa]';

/**
 * The witness a visitor names for one P2SH redeem.
 * Covex Wallet signs the signature slots. This form does not invent a
 * signature, a preimage, or a proof.
 */
export default function WitnessPlanForm({
  redeemHex,
  address = '',
  lockScriptHex = '',
  showProof = false,
  planTestId = 'witness-plan',
  addressTestId = 'witness-address',
  proofTestId = 'script-witness-proof',
}) {
  const wallet = useContext(WalletContext);
  const script = String(redeemHex || '').trim();
  const lock = String(address || '');
  const [fields, setFields] = useState([]);
  const [outputs, setOutputs] = useState([]);
  const [values, setValues] = useState({});
  const [inputSompi, setInputSompi] = useState('');
  const [feeSompi, setFeeSompi] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    setFields([]);
    setOutputs([]);
    setValues({});
    setInputSompi('');
    setFeeSompi('');
    setNotice('');
  }, [script]);

  const started = fields.length > 0 || outputs.length > 0 || inputSompi !== '' || feeSompi !== '';
  const preview = useMemo(() => {
    if (!started) return { ok: false, error: '' };
    try {
      return {
        ok: true,
        plan: planSiteSpend({
          redeemHex: script,
          fields,
          values,
          outputs,
          inputSompi,
          feeSompi,
        }),
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }, [started, script, fields, values, outputs, inputSompi, feeSompi]);

  function copyAddress() {
    const text = lock;
    if (!text) return;
    const write = navigator.clipboard?.writeText;
    if (typeof write !== 'function') {
      setNotice('Select the address and copy it.');
      return;
    }
    write.call(navigator.clipboard, text).then(
      () => setNotice('Address copied.'),
      () => setNotice('Select the address and copy it.'),
    );
  }

  function payThisWallet() {
    if (typeof wallet?.prepareWalletWindow === 'function' && !wallet.prepareWalletWindow()) {
      setNotice('Allow pop-ups for covex.studio, then press Pay this wallet again.');
      return;
    }
    void (async () => {
      try {
        let payer = String(wallet?.address || '').trim();
        if (!payer) {
          if (typeof wallet?.connect !== 'function') {
            throw new Error('Connect Covex Wallet, then press Pay this wallet again.');
          }
          const result = await wallet.connect('CovexWeb');
          if (result && result.success === false) throw new Error(result.error || 'The wallet did not open.');
          payer = String(result?.address || wallet?.address || '').trim();
        }
        const xonly = schnorrXonlyHexFromAddress(payer);
        if (!xonly) {
          throw new Error('Connect the schnorr key in your wallet. This page can only fill a public-key output for that key.');
        }
        setOutputs((rows) => {
          if (rows.length >= 8) return rows;
          return [...rows, emptyOutput(`20${xonly}ac`)];
        });
        setNotice('This output pays the key in your wallet. The script still has to accept it. Enter the amount in sompi.');
      } catch (error) {
        setNotice(error?.message || 'The wallet did not provide a key.');
      }
    })();
  }

  return (
    <div className="space-y-4">
      {showProof ? (
        <p className="text-[15px] leading-relaxed text-[#c8c8cc]" data-testid={proofTestId}>
          {SITE_PROOF_SENTENCE}
        </p>
      ) : null}

      {lock ? (
        <div className="rounded-2xl border border-white/[0.08] bg-black/25 p-4">
          <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#49eacb]">Lock address</p>
          <div className="mt-2" data-testid={addressTestId}><ChainId value={lock} kind="address" /></div>
        </div>
      ) : null}

      <div className="rounded-2xl border border-white/[0.08] bg-black/25 p-4">
        <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#49eacb]">Witness</p>
        <p className="mt-2 text-[15px] leading-relaxed text-[#c8c8cc]">
          Add each push the script reads, first to last. A signature slot is filled by the key in your wallet.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={chipClass} onClick={() => setFields((rows) => (rows.length >= 12 ? rows : [...rows, emptyField('data')]))}>Add witness data</button>
          <button type="button" className={chipClass} onClick={() => setFields((rows) => (rows.length >= 12 ? rows : [...rows, emptyField('signature')]))}>Add signature</button>
          {showProof ? (
            <button type="button" className={chipClass} onClick={() => setFields((rows) => (rows.length >= 12 ? rows : [...rows, { ...emptyField('data'), label: 'Prover bytes' }]))}>Add prover bytes</button>
          ) : null}
        </div>
        <div className="mt-3 space-y-3">
          {fields.map((field) => (
            <div key={field.id} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <label className="text-[13px] text-[#9aa3ad]">
                {field.kind === 'signature' ? 'Signature label' : 'Data label'}
                <input className={inputClass} value={field.label} onChange={(event) => setFields((rows) => rows.map((row) => (row.id === field.id ? { ...row, label: event.target.value } : row)))} />
              </label>
              {field.kind === 'data' ? (
                <label className="text-[13px] text-[#9aa3ad]">
                  Hex pushed first-to-last
                  <input className={`${inputClass} font-mono`} value={values[field.id] || ''} spellCheck={false} onChange={(event) => setValues((prev) => ({ ...prev, [field.id]: event.target.value }))} />
                </label>
              ) : (
                <p className="text-[13px] leading-5 text-[#9aa3ad]">The wallet replaces this 65-byte slot. These zeros are not a signature.</p>
              )}
              <button
                type="button"
                className={chipClass}
                aria-label={field.kind === 'signature' ? 'Remove signature' : 'Remove witness data'}
                onClick={() => {
                  setFields((rows) => rows.filter((row) => row.id !== field.id));
                  setValues((prev) => {
                    const next = { ...prev };
                    delete next[field.id];
                    return next;
                  });
                }}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-2xl border border-white/[0.08] bg-black/25 p-4">
        <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-[#49eacb]">Outputs</p>
        <p className="mt-2 text-[15px] leading-relaxed text-[#c8c8cc]">
          Name each output this spend pays. The amounts plus the fee equal the locked coin.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={chipClass} onClick={() => setOutputs((rows) => (rows.length >= 8 ? rows : [...rows, emptyOutput()]))}>Add output</button>
          <button type="button" className="inline-flex min-h-11 items-center justify-center rounded-full bg-[#49eacb] px-4 text-[13px] font-semibold text-[#04120f]" data-testid="witness-pay-wallet" onClick={payThisWallet}>Pay this wallet</button>
        </div>
        <div className="mt-3 space-y-3">
          {outputs.map((row) => (
            <div key={row.id} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <label className="text-[13px] text-[#9aa3ad]">
                Output script hex
                <input className={`${inputClass} font-mono`} value={row.scriptHex} spellCheck={false} onChange={(event) => setOutputs((rows) => rows.map((item) => (item.id === row.id ? { ...item, scriptHex: event.target.value } : item)))} />
              </label>
              <label className="text-[13px] text-[#9aa3ad]">
                Amount in sompi
                <input className={`${inputClass} font-mono`} value={row.amountSompi} inputMode="numeric" onChange={(event) => setOutputs((rows) => rows.map((item) => (item.id === row.id ? { ...item, amountSompi: event.target.value } : item)))} />
              </label>
              <button
                type="button"
                className={chipClass}
                aria-label="Remove output"
                onClick={() => setOutputs((rows) => rows.filter((item) => item.id !== row.id))}
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-[13px] text-[#9aa3ad]">
          Locked coin in sompi
          <input className={`${inputClass} font-mono`} value={inputSompi} inputMode="numeric" onChange={(event) => setInputSompi(event.target.value)} />
        </label>
        <label className="text-[13px] text-[#9aa3ad]">
          Network fee in sompi
          <input className={`${inputClass} font-mono`} value={feeSompi} inputMode="numeric" onChange={(event) => setFeeSompi(event.target.value)} />
        </label>
      </div>

      {preview.ok ? (
        <p className="text-[15px] leading-relaxed text-[#f7f8fa]" data-testid={planTestId}>
          The spend pays {preview.plan.outputs.length} {preview.plan.outputs.length === 1 ? 'output' : 'outputs'} and carries {preview.plan.signatureSlots.length} signature {preview.plan.signatureSlots.length === 1 ? 'slot' : 'slots'}.
          {preview.plan.signatureSlots.length
            ? ' The key in your wallet signs a slot when that slot is that key. A different key, a preimage, or a proof does not pass on this page.'
            : ' This page submits the witness you named.'}
        </p>
      ) : started && preview.error ? (
        <p className="text-[15px] leading-relaxed text-[#f7f8fa]" data-testid={planTestId}>{preview.error}</p>
      ) : (
        <p className="text-[15px] leading-relaxed text-[#c8c8cc]">
          Add the witness this script expects, then name the outputs. The plan appears once those fields are filled.
        </p>
      )}
      {notice ? <p className="text-[13px] leading-relaxed text-[#f7f8fa]" data-testid="witness-plan-notice">{notice}</p> : null}
      <SiteSpendSubmit
        address={lock}
        lockScriptHex={lockScriptHex}
        plan={preview.ok ? preview.plan : null}
      />
    </div>
  );
}
