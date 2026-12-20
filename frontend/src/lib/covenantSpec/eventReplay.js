import { bytesToHex, hexToBytes, sha256Hex } from '../platform/codec.js';
import { readPushes } from '../platform/covenantKit.js';
import { knownBoard } from './chessHistory.js';
import { matchContract, p2shOf } from './instanceProof.js';
import { hash, hex, onlyOutput, pointKey, transactionTotals } from './indexedValues.js';

const key = s => typeof s === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,80}$/.test(s);
const safeId = value => hash(value) ? value.toLowerCase() : null;

// Keep only a lock and comparable digests from the verified state span.
// Neither arbitrary witness arguments nor field contents belong in a replay.
function program(redeem, context, selector = '', argc = -1) {
  if (!context?.versions?.length || typeof redeem !== 'string' || redeem.length > 200000 || !hex(redeem)) return null;
  const hit = matchContract(context.versions, redeem, context.templateHash);
  if (!hit) return null;
  const c = hit.contract;
  const name = key(c.contract) ? c.contract : 'Matched contract';
  const state = redeem.slice(c.prefix_hex.length, c.prefix_hex.length + c.state_len * 2);
  const template = safeId(c.compiled_template_hash || c.template_hash);
  // SilverScript dispatches on the four bytes immediately before the final
  // redeem push. The tag must identify one and only one pinned ABI entry.
  const tags = selector.length === 8 && c.suffix_hex.toLowerCase().includes('04' + selector)
    ? Object.entries(c.abi || {}).filter(([, e]) => e?.dispatch_tag?.toLowerCase?.() === selector)
    : [];
  const [entry, abi] = tags.length === 1 ? tags[0] : [];
  const branch = key(entry) && Array.isArray(abi?.params) && abi.params.length === argc ? entry : null;
  const fields = {};
  let board = null;
  const names = c.state_fields ?? c.spec?.fields?.map(f => f.name);
  if (state && Array.isArray(names) && names.length <= 128 && names.every(key) && new Set(names).size === names.length) {
    try {
      const pushes = readPushes(state);
      if (pushes.length === names.length && pushes.every(x => x.data)) {
        for (const [i, field] of names.entries()) {
          fields[field] = sha256Hex(pushes[i].data);
          if (field === 'board' && hit.version.table && pushes[i].data.length === 64) {
            board = knownBoard(bytesToHex(pushes[i].data));
          }
        }
      }
    } catch { /* No named comparison for an unknown state layout. */ }
  }
  return { name, template, branch, lock: p2shOf(redeem), fields, board, state: state ? sha256Hex(hexToBytes(state)) : null };
}

// Run while the existing history walk has the raw response. Inspect only the
// event input selected by the indexed covenant output. Discard its witness.
export function describeHop(tx, hop, context) {
  const { record, previous } = hop;
  const out = onlyOutput(record, hop.index);
  let current = null, spent = null;
  if (record?.txid === context.current?.tx_id && hop.index === context.current.index) {
    const found = program(context.redeem, context);
    if (found && found.lock === out?.script) current = found;
  }
  if (record?.complete && previous && out?.cid && out.auth === previous.input) {
    const raw = tx.inputs.find(i => Number(i.index) === previous.input)?.signature_script;
    if (typeof raw === 'string' && raw.length <= 200000 && hex(raw)) {
      try {
        const pushes = readPushes(raw);
        if (pushes.length >= 2 && pushes.every(x => x.data) && pushes.at(-2).data.length === 4) {
          spent = program(bytesToHex(pushes.at(-1).data), context, bytesToHex(pushes.at(-2).data), pushes.length - 2);
        }
      } catch { /* A missing or malformed witness cannot establish a branch. */ }
    }
  }
  return { ...hop, current, spent };
}

function before(step, steps, selected) {
  const p = step.previous;
  if (!p || !step.record?.complete) return null;
  const input = step.record.inputs[p.input];
  if (!input || input.position !== p.input || pointKey(input) !== pointKey(p)) return null;
  const parents = steps.filter(s => s.record?.txid === p.txid && s.index === p.index);
  if (parents.length > 1) return null;
  const output = onlyOutput(parents[0]?.record, p.index);
  if (parents.length && (!output || !parents[0].record.complete)) return null;
  if (output && ((input.value != null && output.value !== input.value)
    || (input.script && output.script !== input.script) || (input.cid && output.cid && input.cid !== output.cid))) return null;
  const prior = output ?? input;
  if (selected.cid && prior.cid && selected.cid !== prior.cid) return null;
  const bound = !!selected.cid && selected.cid === prior.cid && selected.auth === p.input;
  const code = bound && prior.value != null && prior.script && step.spent?.lock === prior.script ? step.spent : null;
  return { input, index: parents.length ? steps.indexOf(parents[0]) : null, value: prior.value, script: prior.script, bound, code };
}

export function compareStep(step, steps) {
  const { record } = step;
  const selected = onlyOutput(record, step.index);
  if (!record || record.txid !== step.txid || !selected?.script) return null;
  const totals = transactionTotals(record, steps.map(s => s.record).filter(Boolean));
  const prev = before(step, steps, selected);
  const next = steps.filter(s => s.previous?.txid === step.txid && s.previous?.index === step.index);
  const successor = next.length === 1 ? next[0] : null;
  const nextOutput = onlyOutput(successor?.record, successor?.index);
  const after = nextOutput && before(successor, steps, nextOutput);
  const current = step.current?.lock === selected.script ? step.current : after?.code;
  const prior = prev?.code;
  const changed = [];
  if (prior?.template && prior.template === current?.template) {
    for (const [name, digest] of Object.entries(prior.fields)) {
      if (Object.hasOwn(current.fields, name) && current.fields[name] !== digest) changed.push(name);
    }
  }
  const delta = prev?.value != null && selected.value != null ? String(BigInt(selected.value) - BigInt(prev.value)) : null;
  return {
    selected, totals, prev, current, changed, delta,
    stateChanged: prior?.state && current?.state ? prior.state !== current.state : null,
    successor: after?.bound ? steps.indexOf(successor) : null,
  };
}

// The public project log records uploads to the nearest second, whereas
// indexed block times are in milliseconds. Ties cannot establish ordering.
// These markers describe the log. They cannot identify a user's actual UI.
export function priorPublication(revisions, blockTime) {
  if (!Array.isArray(revisions) || !Number.isSafeInteger(blockTime) || blockTime <= 0) return null;
  const before = Math.floor(blockTime / 1000);
  const latest = (kind, field) => {
    const rows = revisions.filter(r => r?.kind === kind && Number.isSafeInteger(r.at) && r.at > 0 && r.at <= before);
    const time = rows.reduce((max, r) => Math.max(max, r.at), 0);
    const winners = rows.filter(r => r.at === time);
    if (winners.length !== 1 || time === before) return null;
    const label = winners[0][field];
    if (!Number.isSafeInteger(label) || label <= 0) return null;
    return { number: label, time: time * 1000 };
  };
  const upload = latest('ui', 'version');
  const deployment = latest('deploy', 'rev');
  return upload || deployment ? { upload, deployment } : null;
}
