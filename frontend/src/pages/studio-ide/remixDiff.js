import { bytesToHex, sha256Hex } from '../../lib/platform/codec.js';
import { ctorParams } from '../../lib/platform/workbench.js';

export const textOf = a => a.kind === 'bytes' ? bytesToHex(Uint8Array.from(a.value)) : String(a.value);
export const parse = source => ctorParams(source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ''));

// Bounded line comparison. Re-anchor after small insertions/deletions,
// retaining both true line numbers. Avoid a quadratic matrix on paste.
export function changedLines(before, after) {
  if (before === after) return [];
  const left = before.split('\n'), right = after.split('\n');
  const changes = [];
  let i = 0, j = 0;
  while (i < left.length || j < right.length) {
    if (left[i] === right[j]) { i++; j++; continue; }
    let drop = i < left.length, add = j < right.length;
    for (let d = 1; d <= 12 && drop && add; d++) {
      if (left[i + d] === right[j]) add = false;
      else if (right[j + d] === left[i]) drop = false;
    }
    if (drop) changes.push({ sign: '-', line: i + 1, text: left[i++] });
    if (add) changes.push({ sign: '+', line: j + 1, text: right[j++] });
  }
  return changes;
}

export function changedArgs(original, params, values) {
  const prior = parse(original.source).params;
  const changes = [];
  for (let i = 0; i < Math.max(prior.length, params.length); i++) {
    const p = prior[i], next = params[i];
    const left = p ? p.type + ' ' + p.name + ' = ' + (original.args[i] ? textOf(original.args[i]) : '') : null;
    const right = next ? next.type + ' ' + next.name + ' = ' + (values[next.name] ?? '') : null;
    if (left !== right) changes.push({ left, right, position: i + 1 });
  }
  return changes;
}

export function changedFiles(digests, files) {
  const encoder = new TextEncoder();
  const changes = [];
  for (const path of new Set([...Object.keys(digests), ...Object.keys(files)])) {
    if (!Object.hasOwn(files, path)) changes.push({ path, action: 'Removed' });
    else if (!Object.hasOwn(digests, path)) changes.push({ path, action: 'Added' });
    else if (sha256Hex(encoder.encode(files[path])) !== digests[path]) changes.push({ path, action: 'Modified' });
  }
  return changes;
}
