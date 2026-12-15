import { useCallback, useEffect, useState } from 'react';
import CovenantPageDesigner from './CovenantPageDesigner.jsx';
import { CONSERVE_SOURCE, GATE_SOURCE, INPUT_BOUND_SOURCE, LINEAGE_SOURCE, NAMED_SOURCE, OUTPUT_BOUND_SOURCE, PAIR_SOURCE, SIBLING_SOURCE } from '../lib/covenantCatalog.js';
import { CONSERVE_ENTRY, FAMILY_LIMITS, GATE_ENTRY, INPUT_BOUND_ENTRY, NAMED_ENTRY, OUTPUT_BOUND_ENTRY, PAIR_ENTRY, SIBLING_ENTRIES, inspectFamily } from '../lib/covenantFamily.js';
import { describeContinuation } from '../lib/covenantFamilySpend.js';
import { describeFamilySpend } from '../lib/covenantSpendBytes.js';
import { unsignedAmountTx } from '../lib/covenantTx.js';
import { decideTestnetPost } from '../lib/testnetPost.js';
import { amountSignJson } from '../lib/amountSignRequest.js';
import { preparePageButton } from '../lib/covenantPageDesign.js';
import { kcc20CompareBodies, kcc20CompareReading, kcc20Status } from '../lib/kcc20Status.js';
import { apiUrl } from '../lib/apiBase.js';
import kcc20Source from '../lib/fixtures/kcc20/KCC20.sil?raw';
import { familyRoutes } from '../lib/covenantRoutes.js';
import { exportProject, importProject } from '../lib/covenantProjectFile.js';
import { listVersions, saveVersion } from '../lib/covenantVersions.js';
import { LOCAL_COVENANT_ID, lookupCovenantId } from '../lib/covenantWatch.js';
import { fetchUtxoWatch } from '../lib/covenantStateWatch.js';
import { splitContract } from '../lib/covenantWorkers.js';

const EMPTY = 'pragma silverscript ^0.1.0;\n\ncontract Extra() {\n    entry spend() {\n        require(true);\n    }\n}\n';

const SHAPES = [
  { id: 'keep', label: 'Keep 1000', inputAmounts: [1000], outputAmounts: [1000] },
  { id: 'lower', label: 'Lower to 900', inputAmounts: [1000], outputAmounts: [900] },
  { id: 'split', label: 'Split 400 and 600', inputAmounts: [1000], outputAmounts: [400, 600] },
  { id: 'merge', label: 'Merge 500 and 500', inputAmounts: [500, 500], outputAmounts: [1000] },
];

/**
 * Several SilverScript sources on one bench. Opening one loads it into the
 * editor. Nothing here deploys a family or connects a second wallet.
 */
export default function CovenantFamily({ onOpen }) {
  const [contracts, setContracts] = useState(() => [
    { id: 'amount-state', title: 'Amount state', source: LINEAGE_SOURCE },
    { id: 'sibling', title: 'Sibling check', source: SIBLING_SOURCE },
    { id: 'gate', title: 'Three-input check', source: GATE_SOURCE },
    { id: 'named', title: 'Named lock', source: NAMED_SOURCE },
    { id: 'pair', title: 'Two named locks', source: PAIR_SOURCE },
    { id: 'output-bound', title: 'Output count from the amount program', source: OUTPUT_BOUND_SOURCE },
    { id: 'input-bound', title: 'Input count from the amount program', source: INPUT_BOUND_SOURCE },
    { id: 'conserve', title: 'Sum check from the amount program', source: CONSERVE_SOURCE },
  ]);
  const [nextAmount, setNextAmount] = useState('900');
  const [shapeId, setShapeId] = useState('lower');
  const [fileNote, setFileNote] = useState('');
  const [versions, setVersions] = useState([]);
  const [watchId, setWatchId] = useState(LOCAL_COVENANT_ID);
  const [watchNote, setWatchNote] = useState('The local id is not a live UTXO. Look up asks the Covex index.');
  const [outputAddress, setOutputAddress] = useState('');
  const [outputNote, setOutputNote] = useState('Read outputs matches a locking script. It is not a covenant state field from the node.');
  const [designAt, setDesignAt] = useState(0);
  const [pageDesign, setPageDesign] = useState(null);
  const [kccNote, setKccNote] = useState(null);
  const [kccBusy, setKccBusy] = useState(false);
  const rememberPage = useCallback((next) => { setPageDesign(next); }, []);
  const workers = splitContract(SIBLING_SOURCE);
  const report = inspectFamily(contracts);
  const routes = familyRoutes(contracts);
  const continuation = describeContinuation({ fromAmount: 1000, toAmount: Number(nextAmount) });
  const shape = SHAPES.find((row) => row.id === shapeId) || SHAPES[1];
  const spend = describeFamilySpend(shape);
  const unsigned = unsignedAmountTx(shape.id === 'keep' ? 1000 : shape.id === 'lower' ? 900 : shape.outputAmounts[0]);
  const post = decideTestnetPost();
  const signRequest = amountSignJson(shape.id === 'keep' ? 1000 : shape.id === 'lower' ? 900 : shape.outputAmounts[0]);
  const pageButton = preparePageButton({ entry: 'keep', covenantId: LOCAL_COVENANT_ID, index: {} });
  const kcc20 = kcc20Status();

  async function checkKcc20() {
    if (kccBusy) return;
    setKccBusy(true);
    setKccNote(null);
    try {
      const bodies = kcc20CompareBodies(kcc20Source);
      const posted = await Promise.all(['byte', 'int', 'bytes'].map(async (name) => {
        const response = await fetch(apiUrl('/compile'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodies[name]),
        });
        return response.json();
      }));
      setKccNote(kcc20CompareReading(posted[0], posted[1], posted[2]));
    } catch {
      setKccNote(kcc20CompareReading(null, null, null));
    } finally {
      setKccBusy(false);
    }
  }

  useEffect(() => {
    setVersions(listVersions());
  }, []);

  function addContract() {
    setContracts((rows) => [
      ...rows,
      { id: `extra-${rows.length}`, title: 'Added contract', source: EMPTY },
    ]);
  }

  function updateSource(id, source) {
    setContracts((rows) => rows.map((row) => (row.id === id ? { ...row, source } : row)));
  }

  function saveOnThisDevice() {
    const saved = saveVersion(exportProject(contracts, pageDesign));
    setFileNote(saved.ok ? '' : saved.error);
    setVersions(saved.versions);
  }

  function restoreVersion(text) {
    const loaded = importProject(text);
    if (!loaded.ok) {
      setFileNote(loaded.error);
      return;
    }
    setFileNote('');
    setContracts(loaded.contracts.map((row, index) => ({
      id: `version-${index}`,
      title: row.title,
      source: row.source,
    })));
  }

  function saveProject() {
    const blob = new Blob([exportProject(contracts, pageDesign)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'covenant-family.json';
    link.click();
    URL.revokeObjectURL(url);
  }

  function loadProject(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    file.text().then((text) => {
      const loaded = importProject(text);
      if (!loaded.ok) {
        setFileNote(loaded.error);
        return;
      }
      setFileNote('');
      setContracts(loaded.contracts.map((row, index) => ({
        id: `imported-${index}`,
        title: row.title,
        source: row.source,
      })));
      if (loaded.page) setPageDesign(loaded.page);
    });
  }

  return (
    <section id="covenant-family" aria-label="Covenant family" className="mt-8 rounded-2xl border border-white/15 bg-[#10141c] p-4 light:border-slate-200 light:bg-white sm:p-5">
      <h2 className="text-[1.2rem] font-black tracking-tight text-white light:text-slate-900">Covenant family</h2>
      <p className="mt-2 text-[14px] leading-6 text-[#E7E9EE] light:text-slate-700">
        Keep more than one SilverScript contract on this bench. A state program is marked when the source reads or writes covenant state. Sharing a covenant id happens in the spend that creates the next output. This bench does not assign that id, does not deploy the family, and does not fund it.
      </p>
      <ul className="mt-4 space-y-4">
        {contracts.map((row, index) => {
          const info = report.contracts[index];
          return (
            <li key={row.id} className="rounded-xl border border-white/10 p-3 light:border-slate-200" data-family-contract={info.name}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-[15px] font-semibold text-white light:text-slate-900">{row.title}</h3>
                <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[#49eacb] light:text-emerald-800">{info.role}</p>
              </div>
              <p className="mt-2 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700">{info.note}</p>
              <ul className="mt-2 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700">
                {(routes[index]?.entries || []).map((entry) => (
                  <li key={entry.name}>
                    Entry {entry.name}({entry.params.map((param) => param.name).join(', ') || 'no arguments'})
                  </li>
                ))}
              </ul>
              {info.knownSibling ? (
                <ul className="mt-2 space-y-1 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700" data-testid="sibling-entries">
                  {SIBLING_ENTRIES.map((entry) => (
                    <li key={entry.name}>
                      Witness for {entry.name}: {entry.witness}. {entry.note}
                    </li>
                  ))}
                  <li>These witness bytes are a description. This page does not submit them.</li>
                </ul>
              ) : null}
              {info.knownGate ? (
                <ul className="mt-2 space-y-1 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700" data-testid="gate-entry">
                  <li>
                    Witness for {GATE_ENTRY.name}: {GATE_ENTRY.witness}. {GATE_ENTRY.note}
                  </li>
                  <li>These witness bytes are a description. This page does not submit them.</li>
                </ul>
              ) : null}
              {info.knownNamed ? (
                <ul className="mt-2 space-y-1 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700" data-testid="named-entry">
                  <li>
                    Witness for {NAMED_ENTRY.name}: {NAMED_ENTRY.witness}. {NAMED_ENTRY.note}
                  </li>
                  <li>These witness bytes are a description. This page does not submit them.</li>
                </ul>
              ) : null}
              {info.knownPair ? (
                <ul className="mt-2 space-y-1 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700" data-testid="pair-entry">
                  <li>
                    Witness for {PAIR_ENTRY.name}: {PAIR_ENTRY.witness}. {PAIR_ENTRY.note}
                  </li>
                  <li>These witness bytes are a description. This page does not submit them.</li>
                </ul>
              ) : null}
              {info.knownBound ? (
                <ul className="mt-2 space-y-1 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700" data-testid="bound-entry">
                  <li>
                    Witness for {OUTPUT_BOUND_ENTRY.name}: {OUTPUT_BOUND_ENTRY.witness}. {OUTPUT_BOUND_ENTRY.note}
                  </li>
                  <li>These witness bytes are a description. This page does not submit them.</li>
                </ul>
              ) : null}
              {info.knownInput ? (
                <ul className="mt-2 space-y-1 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700" data-testid="input-entry">
                  <li>
                    Witness for {INPUT_BOUND_ENTRY.name}: {INPUT_BOUND_ENTRY.witness}. {INPUT_BOUND_ENTRY.note}
                  </li>
                  <li>These witness bytes are a description. This page does not submit them.</li>
                </ul>
              ) : null}
              {info.knownConserve ? (
                <ul className="mt-2 space-y-1 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700" data-testid="conserve-entry">
                  <li>
                    Witness for {CONSERVE_ENTRY.name}: {CONSERVE_ENTRY.witness}. {CONSERVE_ENTRY.note}
                  </li>
                  <li>These witness bytes are a description. This page does not submit them.</li>
                </ul>
              ) : null}
              <label className="mt-3 block text-[12px] font-semibold text-white light:text-slate-900">
                Source
                <textarea
                  className="mt-1 min-h-28 w-full rounded-lg border border-white/10 bg-black/30 px-2 py-1.5 font-mono text-[12px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
                  value={row.source}
                  onChange={(event) => updateSource(row.id, event.target.value)}
                  spellCheck="false"
                />
              </label>
              <button
                type="button"
                className="mt-3 inline-flex min-h-11 items-center rounded-full border border-[#49eacb]/50 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
                onClick={() => onOpen?.(row.source)}
              >
                Open in the editor
              </button>
            </li>
          );
        })}
      </ul>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-full bg-[#49eacb] px-4 text-[13px] font-bold text-[#04120e]"
          onClick={addContract}
        >
          Add a contract
        </button>
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
          onClick={saveProject}
        >
          Save project file
        </button>
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
          onClick={saveOnThisDevice}
        >
          Save version
        </button>
        <label className="inline-flex min-h-11 cursor-pointer items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900">
          Load project file
          <input className="sr-only" type="file" accept="application/json,.json" onChange={loadProject} />
        </label>
      </div>
      {fileNote ? <p className="mt-2 text-[13px] text-[#E7E9EE] light:text-slate-700">{fileNote}</p> : null}
      <div className="mt-6 rounded-xl border border-white/10 p-3 light:border-slate-200" data-testid="family-workers">
        <h3 className="text-[15px] font-semibold text-white light:text-slate-900">Sibling workers</h3>
        <p className="mt-2 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700">
          Each Sibling entry is its own contract. The touch worker is 35 bytes, tag e84db6b0, and a local engine run accepted it beside the amount-state input. The alone worker is 35 bytes, tag bbff5f2b, and a local engine run accepted it only as the sole input. This page does not build that transaction.
        </p>
        {workers.ok ? workers.workers.map((worker) => (
          <button
            key={worker.name}
            type="button"
            className="mt-3 mr-2 inline-flex min-h-11 items-center rounded-full border border-[#49eacb]/50 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
            onClick={() => onOpen?.(worker.source)}
          >
            Open {worker.name} worker
          </button>
        )) : <p className="mt-2 text-[13px] text-[#E7E9EE] light:text-slate-700">{workers.error}</p>}
      </div>
      <div className="mt-6 rounded-xl border border-white/10 p-3 light:border-slate-200" data-testid="family-versions">
        <h3 className="text-[15px] font-semibold text-white light:text-slate-900">Versions on this device</h3>
        {versions.length === 0 ? (
          <p className="mt-2 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700">No saved version yet.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {versions.map((row) => (
              <li key={row.savedAt}>
                <button
                  type="button"
                  className="inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
                  onClick={() => restoreVersion(row.text)}
                >
                  Restore {row.savedAt}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="mt-6 rounded-xl border border-white/10 p-3 light:border-slate-200" data-testid="family-watch">
        <h3 className="text-[15px] font-semibold text-white light:text-slate-900">Index lookup</h3>
        <label className="mt-3 block text-[12px] font-semibold text-white light:text-slate-900">
          Covenant id
          <input
            className="mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-black/30 px-2 font-mono text-[13px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
            value={watchId}
            spellCheck="false"
            onChange={(event) => setWatchId(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="mt-3 inline-flex min-h-11 items-center rounded-full bg-[#49eacb] px-4 text-[13px] font-bold text-[#04120e]"
          onClick={() => {
            setWatchNote('Asking the Covex index.');
            lookupCovenantId(watchId).then((result) => setWatchNote(result.sentence));
          }}
        >
          Look up this id
        </button>
        <p className="mt-3 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700">{watchNote}</p>
      </div>
      <div className="mt-6 rounded-xl border border-white/10 p-3 light:border-slate-200" data-testid="family-outputs">
        <h3 className="text-[15px] font-semibold text-white light:text-slate-900">Output match</h3>
        <label className="mt-3 block text-[12px] font-semibold text-white light:text-slate-900">
          Address
          <input
            className="mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-black/30 px-2 font-mono text-[13px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
            value={outputAddress}
            spellCheck="false"
            onChange={(event) => setOutputAddress(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="mt-3 inline-flex min-h-11 items-center rounded-full bg-[#49eacb] px-4 text-[13px] font-bold text-[#04120e]"
          onClick={() => {
            setOutputNote('Asking the index for outputs.');
            fetchUtxoWatch(outputAddress).then((result) => setOutputNote(result.sentence));
          }}
        >
          Read outputs
        </button>
        <p className="mt-3 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700">{outputNote}</p>
      </div>
      <div className="mt-6 rounded-xl border border-white/10 p-3 light:border-slate-200" data-testid="family-continuation">
        <h3 className="text-[15px] font-semibold text-white light:text-slate-900">Amount-state continuation</h3>
        <p className="mt-2 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700">
          The compiled state amount is 1000. It sits at byte offset {continuation.stateOffset} for {continuation.stateLength} bytes inside the {continuation.redeemBytes}-byte program. {continuation.covenantIdNote} This is the local run, not a watch of a live covenant id.
        </p>
        <label className="mt-3 block text-[12px] font-semibold text-white light:text-slate-900">
          Next amount
          <input
            className="mt-1 min-h-11 w-32 rounded-lg border border-white/10 bg-black/30 px-2 font-mono text-[13px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
            value={nextAmount}
            inputMode="numeric"
            onChange={(event) => setNextAmount(event.target.value)}
          />
        </label>
        <p className="mt-3 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700" data-continuation-accepted={continuation.accepted ? 'yes' : 'no'}>
          {continuation.accepted ? 'Accepted locally.' : 'Not accepted.'} {continuation.reason}
        </p>
        <p className="mt-2 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700">{continuation.witness}</p>
        <h4 className="mt-4 text-[13px] font-semibold text-white light:text-slate-900">Shapes the engine accepted</h4>
        <div className="mt-2 flex flex-wrap gap-2">
          {SHAPES.map((row) => (
            <button
              key={row.id}
              type="button"
              aria-pressed={shapeId === row.id}
              className="inline-flex min-h-11 items-center rounded-full border border-white/15 px-3 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
              onClick={() => setShapeId(row.id)}
            >
              {row.label}
            </button>
          ))}
        </div>
        <p className="mt-3 font-mono text-[12px] leading-5 break-all text-[#E7E9EE] light:text-slate-700" data-spend-accepted={spend.accepted ? 'yes' : 'no'}>
          {spend.witnessHex}
        </p>
        <p className="mt-2 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700">{spend.reason}</p>
        <div className="mt-4" data-testid="family-unsigned" data-signed="false" data-broadcast="false">
          <h4 className="text-[13px] font-semibold text-white light:text-slate-900">Unsigned transaction</h4>
          <p className="mt-2 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700">{unsigned.reason}</p>
          {unsigned.ok ? (
            <p className="mt-2 font-mono text-[12px] leading-5 break-all text-[#E7E9EE] light:text-slate-700">
              Version {unsigned.version}. Covenant id {unsigned.covenantId}. State amount {unsigned.output.stateAmount} at offset {unsigned.stateOffset}. Sighash {unsigned.sighashHex}.
            </p>
          ) : null}
        </div>
        <div className="mt-4" data-testid="family-sign" data-signed="false" data-broadcast="false">
          <h4 className="text-[13px] font-semibold text-white light:text-slate-900">Signature request</h4>
          <p className="mt-2 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700">{signRequest.reason}</p>
          {signRequest.ok ? (
            <p className="mt-2 font-mono text-[12px] leading-5 break-all text-[#E7E9EE] light:text-slate-700">
              Input {signRequest.inputSompi} sompi. Output {signRequest.outputSompi} sompi. Fee {signRequest.feeSompi} sompi. State amount {signRequest.outputState}. Sighash {signRequest.sighashHex}.
            </p>
          ) : null}
        </div>
        <div className="mt-4" data-testid="family-post" data-post-enabled="false">
          <h4 className="text-[13px] font-semibold text-white light:text-slate-900">Testnet post</h4>
          <p className="mt-2 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700">{post.reason}</p>
        </div>
      </div>
      <div className="mt-6">
        <label className="block text-[12px] font-semibold text-white light:text-slate-900">
          Design for
          <select
            className="mt-1 min-h-11 w-full rounded-lg border border-white/10 bg-black/30 px-2 text-[14px] text-[#f7f8fa] light:border-slate-300 light:bg-white light:text-slate-900"
            value={String(Math.min(designAt, Math.max(contracts.length - 1, 0)))}
            onChange={(event) => setDesignAt(Number(event.target.value))}
          >
            {contracts.map((row, index) => (
              <option key={row.id} value={index}>{row.title}</option>
            ))}
          </select>
        </label>
        <p className="mt-3 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700" data-testid="family-page-button" data-button-enabled="false">
          {pageButton.reason}
        </p>
        <div className="mt-3">
          <CovenantPageDesigner
            title={(contracts[designAt] || contracts[0])?.title}
            entries={((routes[designAt] || routes[0])?.entries || []).map((entry) => entry.name)}
            bytes={0}
            onChange={rememberPage}
          />
        </div>
      </div>
      <div className="mt-6" data-testid="family-kcc20" data-token-button="false">
        <h3 className="text-[15px] font-semibold text-white light:text-slate-900">KCC-20</h3>
        <p className="mt-2 text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700">{kcc20.sentence}</p>
        <button
          type="button"
          className="mt-3 inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 text-[13px] font-semibold text-[#f7f8fa] light:text-slate-900"
          disabled={kccBusy}
          onClick={checkKcc20}
        >
          Check KCC-20
        </button>
        {kccNote ? (
          <pre className="mt-3 overflow-auto rounded-xl border border-white/10 p-3 font-mono text-[12px] leading-5 text-[#E7E9EE] light:border-slate-200 light:text-slate-800" data-testid="kcc20-check">{JSON.stringify(kccNote, null, 2)}</pre>
        ) : null}
      </div>
      <h3 className="mt-6 text-[14px] font-semibold text-white light:text-slate-900">Rails that stay closed</h3>
      <dl className="mt-2">
        {FAMILY_LIMITS.map(([term, detail]) => (
          <div key={term} className="grid gap-1 border-t border-white/10 py-3 light:border-slate-200 sm:grid-cols-[11rem_minmax(0,1fr)]">
            <dt className="text-[13px] font-semibold text-white light:text-slate-900">{term}</dt>
            <dd className="text-[13px] leading-5 text-[#E7E9EE] light:text-slate-700">{detail}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
