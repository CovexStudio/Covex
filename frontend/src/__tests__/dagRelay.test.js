import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, dirname } from 'node:path';

// The DAG backdrop is relayed through this origin, and that fact lives in three places at once:
// deploy/dag-relay.mjs describes it, the two nginx configs implement it at the edge, and
// components/DagBackground.jsx points a frame at it. Three copies of one fact drift, and the
// drift here is silent in the worst way: the page would still render, and the bundle would
// still carry the upstream's own host, so every visitor would go back to talking to a third
// party while nothing looked wrong. This file is what makes that loud.
//
// It also proves the substitution itself, on the bytes the upstream really serves (recorded
// 2026-09-08, and kept here verbatim rather than fetched, because a unit test that reaches the
// network grades the network). The browser-side proof that the SERVED bundle carries our host
// and not theirs is a separate, live exercise; this is the hermetic half.

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..', '..');
const read = (rel) => readFileSync(resolve(ROOT, rel), 'utf8');

// The upstream shell, byte for byte as it was served on 2026-09-08 (952 bytes). Both font
// provider links and the relative asset references are what the substitutions are aimed at.
const UPSTREAM_SHELL = '<!doctype html><html lang="en"><head><meta charset="utf-8"/>'
  + '<meta name="viewport" content="width=device-width,height=device-height,initial-scale=1,minimum-scale=1"/>'
  + '<meta name="apple-mobile-web-app-capable" content="yes">'
  + '<link rel="icon" type="image/png" href="./favicon.png"/>'
  + '<link rel="apple-touch-icon" sizes="180x180" href="./apple-touch-icon.png"/>'
  + '<link rel="stylesheet" href="https://fonts.googleapis.com/css?family=Roboto:300,400,500,700&display=swap"/>'
  + '<link rel="stylesheet" href="https://fonts.googleapis.com/css?family=Red Hat Mono:300,400,500,700&display=swap"/>'
  + '<title>Kaspa Graph Inspector</title><script defer="defer" src="./static/js/main.e75c9688.js"></script>'
  + '<link href="./static/css/main.0b3cf730.css" rel="stylesheet"></head><body></body></html>';

// The one place the upstream bundle names its data API: a build-time environment map the code
// reads through a helper that prefixes the page protocol unless the value already carries "//".
const UPSTREAM_BUNDLE_SLICE = 'var t={NODE_ENV:"production",PUBLIC_URL:".",'
  + 'REACT_APP_API_ADDRESS:"kgi.kaspad.net:3147",REACT_APP_KASPA_LIVE_ADDRESS:"0.0.0.0"}[e];';

let relay;
beforeAll(async () => {
  relay = await import(pathToFileURL(resolve(ROOT, 'deploy', 'dag-relay.mjs')).href);
});

describe('the relay substitutions, on the bytes the upstream really serves', () => {
  it('removes both font provider stylesheets from the shell and leaves everything else alone', () => {
    const out = relay.rewriteRelayed(UPSTREAM_SHELL, 'covex.studio');
    expect(out).not.toContain('fonts.googleapis.com');
    expect(out).not.toContain('<link rel="stylesheet" href="https://');
    // The relative references are untouched: they resolve under the mount point by themselves,
    // which is the reason this relay needs no path rewriting.
    expect(out).toContain('src="./static/js/main.e75c9688.js"');
    expect(out).toContain('href="./static/css/main.0b3cf730.css"');
    expect(out).toContain('<title>Kaspa Graph Inspector</title>');
  });

  it('rewrites the baked data host in the bundle to this origin and its relayed path', () => {
    const out = relay.rewriteRelayed(UPSTREAM_BUNDLE_SLICE, 'covex.studio');
    expect(out).not.toContain('kgi.kaspad.net');
    expect(out).toContain('REACT_APP_API_ADDRESS:"covex.studio/dag-api"');
    // No "//" in the replacement, so the upstream helper prefixes the page protocol and the
    // request lands on this origin over the scheme the visitor already has.
    expect(out).not.toContain('//covex.studio/dag-api');
  });

  it('carries the visitor host, so staging and production need no separate bytes', () => {
    const out = relay.rewriteRelayed(UPSTREAM_BUNDLE_SLICE, 'staging.covex.studio');
    expect(out).toContain('REACT_APP_API_ADDRESS:"staging.covex.studio/dag-api"');
  });
});

describe('the edge carries the same substitutions as the module', () => {
  const configs = ['deploy/nginx-covex-site.conf', 'deploy/nginx-covex-staging.conf'];

  it('every sub_filter line the module names appears in both configs', () => {
    expect(relay.NGINX_SUB_FILTERS.length).toBe(3);
    for (const conf of configs) {
      const text = read(conf);
      for (const line of relay.NGINX_SUB_FILTERS) {
        expect(text, `${conf} is missing: ${line}`).toContain(line);
      }
    }
  });

  it('both configs mount the two locations the module names', () => {
    for (const conf of configs) {
      const text = read(conf);
      expect(text).toContain(`location ^~ ${relay.DAG_PAGE_PREFIX} {`);
      expect(text).toContain(`location ^~ ${relay.DAG_DATA_PREFIX}/ {`);
    }
  });

  it('neither config names the upstream host and only the isolated creator runner omits same-origin frames', () => {
    let enforcing = 0;
    for (const conf of configs) {
      for (const line of read(conf).split('\n')) {
        if (!/add_header Content-Security-Policy/.test(line)) continue;
        expect(line, `${conf} names the upstream in a policy`).not.toContain(relay.DAG_UPSTREAM_PAGE_HOST);
        if (!/add_header Content-Security-Policy "/.test(line)) continue; // the report-only twin
        enforcing += 1;
        if (/default-src 'none'/.test(line)) {
          expect(line).toMatch(/connect-src 'none'/);
          expect(line).not.toMatch(/frame-src 'self'/);
        } else {
          expect(line).toMatch(/frame-src 'self'/);
        }
      }
    }
    // A run that graded no policy line at all would pass the loop above silently.
    expect(enforcing).toBeGreaterThan(10);
  });

  it('the relay locations forward nothing that names the visitor', () => {
    // Extracted per location so a header cleared in one block cannot cover for the other.
    for (const conf of configs) {
      const text = read(conf);
      for (const prefix of [relay.DAG_PAGE_PREFIX, `${relay.DAG_DATA_PREFIX}/`]) {
        const start = text.indexOf(`location ^~ ${prefix} {`);
        expect(start, `${conf}: no ${prefix} block`).toBeGreaterThan(-1);
        const end = text.indexOf('\n    }', start);
        const block = text.slice(start, end);
        for (const header of ['X-Real-IP', 'X-Forwarded-For', 'X-Forwarded-Proto', 'X-Forwarded-Host',
          'CF-Connecting-IP', 'True-Client-IP', 'Cookie', 'Referer', 'Origin', 'Accept-Language']) {
          expect(block, `${conf} ${prefix}: ${header} is not cleared`)
            .toMatch(new RegExp(`proxy_set_header\\s+${header}\\s+"";`));
        }
        // The two ways an address gets forwarded by habit.
        expect(block).not.toContain('$remote_addr');
        expect(block).not.toContain('$proxy_add_x_forwarded_for');
        // Set-Cookie cannot come back either, so the upstream cannot write a cookie here.
        expect(block).toContain('proxy_hide_header Set-Cookie;');
        // sub_filter cannot rewrite a compressed body, so upstream compression is refused.
        expect(block).toMatch(/proxy_set_header\s+Accept-Encoding\s+"";/);
        // Bytes we re-serve as first-party must be the bytes the upstream signed for.
        expect(block).toContain('proxy_ssl_verify on;');
        // The fan-out control lives on the PAGE path only, where the bytes actually are.
        // The DATA path is deliberately UNCACHED, and that is pinned here so it cannot drift
        // back: measured on the live site 2026-09-08, a one second validity returned changed
        // data on only 4 of 19 poll intervals where the source returned 19 of 19, so the
        // backdrop stepped instead of flowing. nginx cannot express a validity shorter than a
        // second, so the fan-out saving and the motion cannot both be had, and the motion won.
        if (prefix === `${relay.DAG_DATA_PREFIX}/`) {
          expect(block, `${conf} ${prefix}: the data path must stay uncached`)
            .not.toMatch(/proxy_cache\s/);
        } else {
          expect(block).toMatch(/proxy_cache covex_(staging_)?dag_cache;/);
        }
        expect(block).toMatch(/limit_req zone=covex_(staging_)?dag_req/);
      }
    }
  });
});

describe('the frame source in the shipped component is the mount point', () => {
  it('DagBackground points at the page prefix and names no host', () => {
    const src = read('frontend/src/components/DagBackground.jsx');
    expect(src).toContain(`dark: '${relay.DAG_PAGE_PREFIX}?theme=dark'`);
    expect(src).toContain(`light: '${relay.DAG_PAGE_PREFIX}?theme=light'`);
    expect(src).not.toContain(relay.DAG_UPSTREAM_PAGE_HOST);
  });

  it('the policy source names no visualizer host at all', () => {
    const src = read('deploy/security-headers.mjs');
    expect(src).not.toContain(relay.DAG_UPSTREAM_PAGE_HOST);
  });
});

it('loads the selected DAG document once, without an unsupported or unconsumed preload', () => {
  const component = read('frontend/src/components/DagBackground.jsx');
  expect(component).toContain('src={SRC[l.theme]}');
  expect(component).not.toContain("add(SRC.dark, 'document')");
  expect(component).not.toContain("add('/dag-api/appConfig', 'fetch')");
});
