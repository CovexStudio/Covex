// Rebuild the dated public pair without npm, a server or any private material.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { currentTemplate } from './20261220.mjs';

const [source, target, ...extra] = process.argv.slice(2);
if (!source || !target || extra.length) throw Error('Use from-archive.mjs historical-directory new-directory');
const signer = 'covex-cold-recovery.html';
const companion = 'family-project.js';
const original = readFileSync(join(source, signer), 'utf8');
const family = readFileSync(join(source, companion));
const digest = data => createHash('sha256').update(data).digest('hex');
function check(name, html) {
  const sums = digest(html) + '  ' + signer + '\n' + digest(family) + '  ' + companion + '\n';
  const pinned = readFileSync(new URL(name + '.sha256', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  if (sums !== pinned) throw Error('Checksum mismatch for ' + name + '. No files written.');
  return sums;
}
check('original', original);
const updated = currentTemplate(original).replaceAll('\r\n', '\n');
const sums = check('20261220', updated);
mkdirSync(target);
for (const [file, bytes] of [[signer, updated], [companion, family], ['SHA256SUMS', sums]]) {
  writeFileSync(join(target, file), bytes, { flag: 'wx' });
}
console.log('Verified December 20 files written to the new directory.');
