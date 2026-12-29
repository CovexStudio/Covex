import { readSpendJson } from './spendJson.js';
import { buildModel, fingerprint, replay } from './vprogModel.js';

export const RECEIPT_LIMIT = 256 * 1024;
export const RECEIPT_SCHEMA = 'covex.vprog.inspection.v1';
export const LOCAL_FORMAT = 'covex.local-grant-trace.v1';

// The only supported record is a local comparison. No externally supplied
// function, attestation, environment flag or future date can promote it.
export function proofReadiness() {
  return Object.freeze({
    enabled: false,
    reason: 'Independent proof verification is unavailable for this local model.',
    nextCheck: 'A reviewed verifier must bind the guest program, ordered input history, chain and effects.',
  });
}

// Rebuild the expected context from the project, never from imported claims.
export function modelBinding(project) {
  const built = buildModel(project.source);
  const prior = replay(built, []);
  const trace = replay(built, project.records);
  if (trace.stale || trace.position !== project.records.length) throw Error('Rebuild the accepted history first.');
  return {
    program: built.manifest.program,
    runtime: fingerprint(built.manifest),
    network: trace.network,
    lane: trace.lane,
    position: trace.position,
    checkpoint: trace.head,
    orderedInputs: fingerprint(project.records),
    priorState: fingerprint(prior.state),
    resultingState: fingerprint(trace.state),
    effects: fingerprint(trace.trace.map(({position,verdict,writes,after}) => ({position,verdict,writes,after}))),
  };
}

export function exportComparison(project) {
  return JSON.stringify({
    schema: RECEIPT_SCHEMA, format: LOCAL_FORMAT, providerClaim: 'none', binding: modelBinding(project),
  }, null, 2);
}

function exactKeys(row, keys) {
  return row && typeof row === 'object' && !Array.isArray(row) &&
    Object.keys(row).length === keys.length && keys.every(k => Object.hasOwn(row,k));
}

export function inspectReceipt(raw, project) {
  const result = { raw, providerClaim: 'unknown', matched: false, verified: false, settled: false, enabledForValue: false };
  const reject = reason => ({...result, reason});
  let record;
  try { record = readSpendJson(raw, RECEIPT_LIMIT); }
  catch { return reject('Invalid or oversized record. Keep the original file.'); }
  if (!exactKeys(record,['schema','format','providerClaim','binding']) || record.schema !== RECEIPT_SCHEMA) {
    return reject('Unsupported receipt schema. Keep the original file.');
  }
  if (!['success','failure','unavailable','none'].includes(record.providerClaim)) return reject('Unknown provider claim.');
  result.providerClaim = record.providerClaim;
  if (record.format !== LOCAL_FORMAT) return reject('Unsupported proof format. Development receipts cannot establish verification.');
  let expected;
  try { expected = modelBinding(project); }
  catch { return reject('The project or its history cannot be replayed.'); }
  const fields = Object.keys(expected);
  if (!exactKeys(record.binding, fields)) return reject('Incomplete or unexpected program context.');
  for (const key of fields) {
    if (expected[key] !== record.binding[key]) return reject('The record differs from this project at ' + key + '.');
  }
  return {...result, matched:true, reason:proofReadiness().reason};
}
