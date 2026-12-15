// resolutionWords.js (owner t296u). Plain words for the result settings Build's signature rule
// writes (resolutionRule.js). The Studio panel and every event's Details use the same sentences, so
// what a creator reads while building is what a visitor reads later. Knows no event and no format.
import { SETTLE_RULES } from './resolutionRule.js';
import { msOfDaa, formatUtcEstimate, spanText, daaClockBase } from './daa.js';

const num = (n) => BigInt(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** "DAA score 612,000,000 (about 10 Dec 2026, 09:00 UTC)". */
export function daaWhen(daa, base = daaClockBase()) {
  const ms = msOfDaa(Number(daa), base);
  const utc = ms ? formatUtcEstimate(ms) : '';
  return `DAA score ${num(daa)}${utc ? ` (${utc})` : ''}`;
}

/** "600 DAA (about 1 min 00 s)". */
export function daaSpan(daa) {
  return `${num(daa)} DAA (about ${String(spanText(Number(daa))).replace(/ 0+ s$/, '')})`;
}

function kas(sompi) {
  const v = BigInt(sompi);
  const f = (v % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
  return `${v / 100000000n}${f ? `.${f}` : ''} KAS`;
}

/** A covenant value in its signed form: 821 with 4 decimals reads 0.0821. */
export function signedForm(v, decimals) {
  const s = BigInt(v).toString();
  if (!decimals) return s;
  const p = s.padStart(decimals + 1, '0');
  return `${p.slice(0, -decimals)}.${p.slice(-decimals)}`;
}

function bytesText(hex) {
  const h = String(hex || '');
  if (!h) return 'nothing';
  try {
    const b = h.match(/../g).map((x) => parseInt(x, 16));
    if (b.every((c) => c >= 32 && c < 127)) return `"${String.fromCharCode(...b)}"`;
  } catch { /* hex below */ }
  return `the bytes ${h}`;
}

/**
 * Rows { label, text, keys? } that explain the settings. `ctor` maps constructor names to their
 * deployed values (hex for keys and bytes) when they are known.
 */
export function describeResolution(s, { ctor = {}, base } = {}) {
  const rows = [];
  const keysOf = (prefix, n) => Array.from({ length: n }, (_, i) => ({ name: `${prefix}_${i + 1}`, value: ctor[`${prefix}_${i + 1}`] || '' }));
  const settle = SETTLE_RULES.find((r) => r.id === s.settle) || SETTLE_RULES[0];
  const agreeText = s.agree === 'same'
    ? `${s.needed} of them must sign exactly the same value.`
    : `${s.needed} of them must sign values no more than ${s.toleranceBps} basis points (${(s.toleranceBps / 100).toString()} percent) apart, counted from the lowest. The covenant settles on ${settle.label.toLowerCase()}.${settle.note ? ` ${settle.note}` : ''}`;
  rows.push({ label: 'Signers', text: `${s.signers} ${s.signers === 1 ? 'signer' : 'signers'}. ${agreeText} The same signer never counts twice.`, keys: keysOf('res_signer', s.signers) });
  rows.push({
    label: 'What they sign',
    text: `A BIP340 signature over the ${s.hash === 'sha256' ? 'sha256' : 'blake2b-256'} hash of ${bytesText(ctor.res_prefix)}, then the value as digits${s.decimals ? ` with a point and exactly ${s.decimals} decimal ${s.decimals === 1 ? 'place' : 'places'}` : ' with no point'}, then ${bytesText(ctor.res_suffix)}.${s.decimals ? ` The covenant counts in units of ${signedForm(1, s.decimals)}.` : ''}`,
  });
  const min = BigInt(s.min);
  const max = BigInt(s.max);
  if (min >= 0n || max >= 0n) {
    const parts = [];
    if (min >= 0n) parts.push(`below ${signedForm(min, s.decimals)}`);
    if (max >= 0n) parts.push(`above ${signedForm(max, s.decimals)}`);
    rows.push({ label: 'Accepted values', text: `A result ${parts.join(' or ')} is refused.` });
  }
  if (BigInt(s.fromDaa) > 0n) rows.push({ label: 'Earliest result', text: `No result can be posted before ${daaWhen(s.fromDaa, base)}.` });
  const w = BigInt(s.window);
  if (w > 0n) {
    const backup = s.onConflict === 'backup';
    let t = `Anyone can post a signed result. It then waits ${daaSpan(w)} before anyone can make it final. While it waits, ${s.conflictNeeded} ${s.conflictNeeded === 1 ? 'signer who signs' : 'different signers who sign'} a different value${s.agree === 'close' ? ', outside the tolerance,' : ''} ${s.conflictNeeded === 1 ? 'stops' : 'stop'} it, and the covenant ${backup ? 'hands the result to the backup signers' : 'moves to refunds'}.`;
    if (BigInt(s.bond) > 0n) t += ` Anyone can also stop it by adding a ${kas(s.bond)} bond to the covenant, which hands the result to the backup signers.`;
    t += ' Kaspa can refuse a step for being too early but never for being too late, so a challenge still counts after the window until someone makes the result final. Anyone can do that the moment the window ends.';
    rows.push({ label: 'Challenge window', text: t });
  } else {
    rows.push({ label: 'Challenge window', text: 'None. A signed result is final as soon as it is posted.' });
  }
  if (s.backupSigners > 0) {
    let t = `${s.backupSigners} backup ${s.backupSigners === 1 ? 'signer' : 'signers'}. ${s.backupNeeded} must agree, by the same rules as above, and their result is final at once.`;
    if (BigInt(s.bond) > 0n) t += ' If they keep the posted result, the bond goes to the bond key. If they decide otherwise, it goes back to the challenger.';
    rows.push({ label: 'Backup signers', text: t, keys: [...keysOf('res_backup', s.backupSigners), ...(BigInt(s.bond) > 0n ? [{ name: 'res_bond_to', value: ctor.res_bond_to || '' }] : [])] });
  }
  if (BigInt(s.refundDaa) > 0n) {
    let t = `If there is no final result by ${daaWhen(s.refundDaa, base)}, anyone can move the covenant to refunds.`;
    if (BigInt(s.bond) > 0n) t += ' A bond it holds goes back to its challenger.';
    if (w > 0n && s.onConflict === 'refund') t += ' A proven conflict moves it to refunds too.';
    t += ' A result that is already posted is never refunded this way; it can still be made final.';
    rows.push({ label: 'Refunds', text: t });
  } else if (w > 0n && s.onConflict === 'refund') {
    rows.push({ label: 'Refunds', text: 'A proven conflict moves the covenant to refunds. There is no refund deadline.' });
  } else {
    rows.push({ label: 'Refunds', text: 'No refund deadline. If no valid result is ever posted, these steps never release the coin.' });
  }
  rows.push({ label: 'Who settles it', text: `The covenant checks every signature and every rule above itself. The signers only sign. Posting, finalizing and refunding need no key, and each step may take at most ${kas(s.stepFee)} from the coin for its network fee. How the final result or a refund pays each person is set by this event's own entries, listed under Rules.` });
  return rows;
}
