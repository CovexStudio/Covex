#!/usr/bin/env node
// Exercise the real staging utility on a private copy. Never write into a dist.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROUTES, routeMetadata, shareTitleOf } from '../src/lib/shareCards.js';

const here = dirname(fileURLToPath(import.meta.url));
const source = resolve(process.argv[2] || join(here, '..', 'dist'));
const origin = 'https://covex.studio';
const dir = mkdtempSync(join(tmpdir(), 'covex-meta-'));
const read = file => readFileSync(file, 'utf8');
const run = (originValue = origin) => execFileSync(process.execPath, [
  join(here, 'route-meta-shells.mjs'), dir, '--with-root',
], { env: { VITE_SITE_ORIGIN: originValue }, stdio: 'pipe', encoding: 'utf8' });
const scripts = html => html.match(/<script\b[^>]*>[\s\S]*?<\/script>/g);

try {
  assert.ok(existsSync(join(source, 'index.html')), 'Supply a built frontend directory');
  cpSync(source, dir, { recursive: true, verbatimSymlinks: true });
  const baseScripts = scripts(read(join(dir, 'index.html')));
  const protectedPaths = ['c/event-fixture', '_wallet', 'studio/p/unlisted-fixture'];
  for (const name of protectedPaths) {
    const folder = join(dir, name);
    mkdirSync(folder, { recursive: true });
    const target = join(folder, 'index.html');
    if (!existsSync(target)) writeFileSync(target, '<title>Independent shell</title>', {flag:'wx'});
  }
  const snapshot = protectedPaths.map(name => read(join(dir, name, 'index.html')));
  const denied = 'https://example.invalid/path?query=fixture';
  assert.throws(() => run(denied));
  const result = run();
  assert.ok(!result.includes('unlisted-fixture'));
  const files = new Map();
  const locs = [];
  for (const { p } of ROUTES.filter(r => r.p === '/' || !r.p.endsWith('/'))) {
    const config = routeMetadata(p);
    const file = join(dir, p, 'index.html');
    const html = read(file);
    files.set(file, html);
    const hints = [...html.matchAll(/<link data-route-entry .*?href="(\/assets\/[\w-]+\.(?:js|css))"/g)].map(m => m[1]);
    if (p === '/' || p === '/explore') assert.deepEqual(hints, []);
    if (['/about','/developers','/roadmap','/kaspa','/pricing','/privacy','/readme','/recover','/risk',
         '/terms','/treasury','/whitepaper','/build'].includes(p)) {
      assert.equal(hints.filter(h => h.endsWith('.js')).length, 1, p);
      assert.ok(hints.every(h => existsSync(join(dir, h))), p);
      assert.equal(new Set(hints).size, hints.length, p);
    }
    assert.deepEqual(scripts(html), baseScripts, 'inline and module scripts must remain intact on ' + p);
    const title = shareTitleOf(config.route);
    assert.ok(html.includes('<title>Covex</title>'), p);
    assert.ok(html.includes('property="og:title" content="' + title + '"'), p);
    assert.ok(html.includes('name="twitter:title" content="' + title + '"'), p);
    assert.ok(html.includes('name="robots" content="' + (config.index ? 'index, follow' : 'noindex, nofollow') + '"'), p);
    for (const key of ['<title>', 'name="robots"', 'name="description"', 'property="og:title"']) {
      assert.equal(html.split(key).length, 2, key + ' on ' + p);
    }
    const canonical = [...html.matchAll(/<link rel="canonical" href="([^"]+)"/g)].map(m => m[1]);
    const og = [...html.matchAll(/property="og:url" content="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(canonical, config.canonical ? [origin + (config.canonical === '/' ? '' : config.canonical)] : []);
    assert.deepEqual(og, canonical);
    if (config.index) locs.push(origin + p);
  }
  assert.ok(files.get(join(dir, 'design/index.html')).includes('Guided, Visual and Advanced'));
  assert.equal(routeMetadata('/build').canonical, '/build');
  assert.equal(routeMetadata('/sandbox?claim=fixture#claim').canonical, '/build');
  assert.equal(routeMetadata('/sandbox').index, false);
  assert(!files.get(join(dir, 'build/index.html')).includes('build-redirect'));
  assert.equal(routeMetadata('/design/?return=fixture#fragment').canonical, '/design');
  for (const path of ['/studio/manage', '/studio/publish', '/studio/my-covenants', '/recover', '/cosign',
    '/studio/p/unlisted-fixture', '/address/private', '/studio/w/draft', '/embed/covenant/xyz', '/unknown']) {
    assert.equal(routeMetadata(path).index, false);
    assert.equal(routeMetadata(path).canonical, null);
  }
  const id = 'af'.repeat(32);
  assert.equal(routeMetadata('/covenant/' + id + '?q=fixture').canonical, '/covenant/' + id);
  const sitemap = read(join(here, '..', 'public/sitemap.xml'));
  assert.deepEqual([...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1]).sort(), locs.sort());
  run();
  for (const [file, html] of files) assert.equal(read(file) === html, true, 'repeat generation changed ' + file);
  assert.deepEqual(protectedPaths.map(name => read(join(dir, name, 'index.html'))), snapshot);
  console.log(result.trim() + ', ' + locs.length + ' sitemap routes, custom shells preserved, repeat run identical');
} finally {
  rmSync(dir, { recursive:true, force:true });
}
