import { useEffect, useMemo, useState } from 'react';
import { publishedSourceFile } from '../../lib/covenantSpec/publishedFile.js';
import { apiUrl } from '../../lib/apiBase';
import { describeHop } from '../../lib/covenantSpec/eventReplay.js';
import { matchLegacyVersion } from '../../lib/legacySourceMatch.js';
import {
  acceptedOutput, asSompi, historyStep, instanceIndex, instanceLock,
  makeTransactionReader, outputIndex, p2shOf,
} from '../../lib/covenantSpec/instanceProof.js';

const EMPTY = { loading: false, onchain: '', match: false, hops: [], version: null, error: '' };

// Start a fresh observation for every outpoint and every set of construction
// values. Never carry a positive verdict from one record to the next.
export function useInstanceEvidence(row, spec, matched, api, pin) {
  const [result, setResult] = useState(EMPTY);
  const [attempt, retry] = useState(0);
  const [depth, extend] = useState(1);
  const snapshot = row && JSON.stringify({
    genesis_tx_id: row.genesis_tx_id, genesis_outpoint_index: instanceIndex(row),
    template_hash: row.template_hash, covenant_id: row.covenant_id, legacy: row.legacy,
    redeem_hex: row.redeem_hex || row.current_coin?.redeem_hex, ctor_values: row.ctor_values,
    current_coin: { tx_id: row.current_coin?.tx_id, index: outputIndex(row.current_coin?.index),
      value_sompi: row.current_coin?.value_sompi },
  });
  const observation = useMemo(() => ({
    snapshot, attempt, read: makeTransactionReader(api),
  }), [api, snapshot, attempt]);
  const reader = observation.read;
  const needsBuild = !matched && !!row?.ctor_values;
  useEffect(() => {
    if (!snapshot || !spec) return undefined;
    const record = JSON.parse(snapshot);
    const coin = record.current_coin;
    const controller = new AbortController();
    const { signal } = controller;
    let active = true;
    const update = (changes) => {
      if (active) setResult((state) => ({
        ...(state.reader === reader && state.spec === spec ? state : EMPTY), reader, spec, ...changes,
      }));
    };
    const timer = setTimeout(() => controller.abort(), 20000);
    const origin = { txid: record.genesis_tx_id, index: instanceIndex(record) };
    const compiled = async () => {
      if (!needsBuild || origin.index === null || spec.silverc_sha256 !== pin) return;
      const candidates = spec.versions.filter((v) => v.per_instance);
      const version = await matchLegacyVersion({
        row: record, versions: candidates, includeCurrent: true, allowIndependent: true, signal,
        fetchText: (url, hash) => publishedSourceFile(url, hash, signal),
        compile: async (source, args) => {
          const res = await fetch(apiUrl('/compile'), {
            method: 'POST', headers: { 'content-type': 'application/json' }, signal,
            body: JSON.stringify({ source, constructor_args: args, language: 'silverscript' }),
          });
          if (!res.ok) return null;
          const result = await res.json();
          return result?.success === true && instanceLock(result, pin, record);
        },
        genesisScripts: async () => {
          const tx = await reader(origin.txid, signal);
          const out = acceptedOutput(tx, origin.txid, origin.index);
          return out ? [out.script_public_key] : [];
        },
      });
      if (!signal.aborted) update({ version });
    };
    const walk = async () => {
      const hops = [];
      let point = { txid: coin.tx_id, index: coin.index };
      const seen = new Set();
      while (point && !signal.aborted && hops.length < depth) {
        if (seen.has(point.txid)) throw new Error('The history repeats a transaction. Check it independently.');
        seen.add(point.txid);
        const tx = await reader(point.txid, signal);
        const step = historyStep(tx, point, origin, record.covenant_id);
        if (!hops.length) {
          const computed = p2shOf(record.redeem_hex);
          const amount = asSompi(coin.value_sompi);
          const consistent = coin.value_sompi == null || (step.value !== null && amount === step.value);
          update({ computed, onchain: step.script, amount: step.value,
            match: !!computed && consistent && step.script.toLowerCase() === computed,
            error: consistent ? '' : 'The indexed output amount differs from this event record.' });
        }
        hops.push(describeHop(tx, step, {
          versions: spec.silverc_sha256 === pin ? spec.versions : [], templateHash: record.template_hash, current: coin, redeem: record.redeem_hex,
        }));
        point = step.previous;
        update({ hops: [...hops], more: !!point,
          gap: !point && !step.isOrigin ? 'The index does not identify a unique earlier event output.' : '' });
      }
    };
    update({ loading: true, historyError: '' });
    Promise.allSettled([walk(), compiled()]).then(([history]) => {
      clearTimeout(timer);
      const historyError = signal.aborted ? 'Checking the transaction took too long. Retry when the index is available.'
        : history.status === 'rejected' ? 'The exact transaction output could not be verified. Check the index and retry.' : '';
      update({ loading: false, historyError });
    });
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [snapshot, spec, reader, needsBuild, pin, depth]);

  const status = reader === result.reader && result.spec === spec ? result : { ...EMPTY, loading: !!snapshot };
  return {
    ...status,
    retry: () => { extend(1); retry((v) => v + 1); },
    showMore: status.more && depth < 60 ? () => extend((v) => Math.min(v + 8, 60)) : null,
    capped: status.more && depth >= 60,
  };
}
