import { it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExplorerLink } from '../ExplorerLink.jsx';

const txid = 'cd'.repeat(32);
const outpoint = txid + ':4';

it('opens a verified public path only on request, preserving the exact displayed outpoint', () => {
  const html = renderToStaticMarkup(<ExplorerLink kind="txid" value={outpoint} network="mainnet">{outpoint}</ExplorerLink>);
  expect(html).toContain('href="https://kaspa.stream/transactions/' + txid + '"');
  expect(html).toContain('target="_blank" rel="noopener noreferrer"');
  expect(html).toContain('>' + outpoint + '</a>');
});

it('keeps a local copy action without external links for unsupported references', () => {
  for (const [kind, value, network] of [
    ['txid', outpoint, 'simnet'], ['txid', txid, undefined], ['covenant', txid, 'mainnet'],
    ['address', 'kaspatest:example', 'mainnet'], ['txid', txid + '/redirect', 'mainnet'],
  ]) {
    const html = renderToStaticMarkup(<ExplorerLink kind={kind} value={value} network={network}>Explore</ExplorerLink>);
    expect(html).not.toContain('href=');
    expect(html).toContain('title="' + value + '"');
    expect(html).toContain('>Copy</button>');
  }
});

it('keeps first-party app, template and generated-message sources free of obsolete detail URLs', () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const obsolete = ['explorer', 'kaspa', 'org'].join('.');
  function checkFile(file) {
    const source = readFileSync(file, 'utf8');
    expect(source, file).not.toContain(obsolete);
    expect(source, file).not.toMatch(/https?:\/\/(?:www\.)?kaspa\.stream\/(?:txs|tx|address|block)\//i);
  }
  function check(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory() && !['__tests__', 'node_modules', 'dist'].includes(entry.name)) check(file);
      if (entry.isFile() && /\.(?:[mc]?jsx?|tsx?|html)$/.test(entry.name)) checkFile(file);
    }
  }
  for (const path of ['frontend/src', 'frontend/tools']) check(join(root, path));
  for (const path of ['backend/src/platform.rs', 'covenant/onchain_mainnet.rs', 'scripts/check-csp-origins.mjs']) checkFile(join(root, path));
});
