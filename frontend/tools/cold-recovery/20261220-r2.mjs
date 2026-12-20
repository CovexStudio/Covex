import { currentTemplate } from './20261220.mjs';

// Preserve the first edition, its CSP hashes and all executable content.
export function revisionTwo(original) {
  const html = currentTemplate(original, 2)
    .replace('Inspect only public data here.', 'Use only public data on the website.')
    .replace('Initializing the bundled signing library...', 'Initializing the bundled signing library')
    .replace('Load from file...', 'Load from file')
    .replace('kaspa:... (or kaspatest:... on testnet)', 'Destination on the kit network')
    .replace(/(<textarea id="kit" spellcheck="false" placeholder=)'[^']*'/, '$1"Paste your kit JSON or load a file"');
  const labels = [...html.matchAll(/<p class="kicker">([^<]+)<\/p>/g)];
  if (labels.length !== 1 || labels[0][1].trim().toUpperCase() !== 'COLD RECOVERY') {
    throw Error('Unexpected cold recovery label');
  }
  return html;
}
