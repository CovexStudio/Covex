import { canonical, fingerprint } from './publication.js';
import { normalizeCard } from './cardStyle.js';
import { normalizeAttesters } from './attest.js';
import { newEventId } from './publicationHints.js';
import { schnorrXonlyHexFromAddress } from '../multiparty/kaspaAddress.js';

// Mirror the defaults added by platform.rs normalize_record to the output of
// buildRecord. Do not normalize the server's reply: all signed fields must
// already equal what the creator reviewed, including steps and fee recipients.
function cleanText(text, limit) {
  const clean = [...String(text ?? '')].filter(c => c === '\n' || !/\p{Cc}/u.test(c)).join('');
  return [...clean.replace(/[\u2013\u2014]/g, ',').trim()].slice(0, limit).join('');
}
export function interfaceDigest({ entry, files }) {
  let manifest = entry + '\n';
  for (const path of Object.keys(files).sort()) {
    const {size, sha256} = files[path];
    manifest += path + ' ' + size + ' ' + sha256 + '\n';
  }
  return fingerprint(manifest);
}

export function reviewPublication(input, reply, address, projectId) {
  const expected = {
    fee_vault: null, cover: null, listed: true, steps: [],
    ...input,
    name: cleanText(input.name, 80),
    summary: cleanText(input.summary, 280),
    kind: input.kind ? {phases:null, ...input.kind} : null,
    attesters: normalizeAttesters(input.attesters),
    ui: { ...input.ui, digest: interfaceDigest(input.ui) },
  };
  if (input.card) expected.card = normalizeCard(input.card);
  const id = projectId || newEventId(schnorrXonlyHexFromAddress(address), input.roots?.[0]);
  const document = canonical(expected);
  if (!id || !input.contracts?.length || !input.roots?.length || !reply.record ||
      canonical(reply.record) !== document || fingerprint(document) !== reply.digest) {
    throw new Error('The publication differs from the event you reviewed. Check its rules, listing and files before signing.');
  }
  return { id, record:expected, digest:reply.digest };
}
