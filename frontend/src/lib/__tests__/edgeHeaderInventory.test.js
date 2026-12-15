import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inventoryEdgeHeaders } from '../../../scripts/asset-graph-static.mjs';

// inventoryEdgeHeaders walks deploy/nginx-*.conf line by line and counts braces to know which
// block each add_header belongs to. It recognised only five block openers (server, location,
// http, events, map) but popped on EVERY closing brace, so any other multi-line block closed a
// block that was still open and silently re-parented every header after it.
//
// Measured 2026-09-11: adding one multi-line `if` to a location turned "server > location /" into
// "location /" across the whole file and dropped the bare "server" block from the inventory
// entirely. That inventory is a security measurement, so the result was a description of a config
// that is not the one on disk, reported as a clean read.

let root;

function conf(body) {
  writeFileSync(join(root, 'deploy', 'nginx-test.conf'), body, 'utf8');
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'covex-edge-'));
  mkdirSync(join(root, 'deploy'), { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('inventoryEdgeHeaders block tracking', () => {
  it('nests a location inside its server', () => {
    conf([
      'server {',
      '    add_header X-Server-Level "yes";',
      '    location / {',
      '        add_header X-Root "yes";',
      '    }',
      '}',
      '',
    ].join('\n'));
    const blocks = inventoryEdgeHeaders(root)['deploy/nginx-test.conf'];
    expect(Object.keys(blocks).sort()).toEqual(['server', 'server > location /']);
  });

  it('keeps the nesting when a multi-line if block sits inside the location', () => {
    // THE REGRESSION. Before the fix the closing brace of the `if` popped the `location`, so
    // X-After landed on "server" and the following location lost its parent entirely.
    conf([
      'server {',
      '    add_header X-Server-Level "yes";',
      '    location /api/ {',
      '        if ($something) {',
      '            return 400 "no";',
      '        }',
      '        add_header X-After "yes";',
      '    }',
      '    location /other/ {',
      '        add_header X-Other "yes";',
      '    }',
      '}',
      '',
    ].join('\n'));
    const blocks = inventoryEdgeHeaders(root)['deploy/nginx-test.conf'];
    expect(Object.keys(blocks).sort()).toEqual([
      'server',
      'server > location /api/',
      'server > location /other/',
    ]);
    // the header written after the if must still belong to the location it is written in
    expect(blocks['server > location /api/']).toEqual({ 'X-After': 'yes' });
    expect(blocks['server > location /other/']).toEqual({ 'X-Other': 'yes' });
    expect(blocks.server).toEqual({ 'X-Server-Level': 'yes' });
  });

  it('is unaffected by a single-line if, which opens and closes on one line', () => {
    conf([
      'server {',
      '    location / {',
      '        if ($ua) { rewrite ^/a/(.*)$ /b/$1 last; }',
      '        add_header X-Root "yes";',
      '    }',
      '}',
      '',
    ].join('\n'));
    const blocks = inventoryEdgeHeaders(root)['deploy/nginx-test.conf'];
    expect(Object.keys(blocks)).toEqual(['server > location /']);
  });

  it('tracks other multi-line block kinds too, not just if', () => {
    conf([
      'server {',
      '    location /x/ {',
      '        types {',
      '            text/plain txt;',
      '        }',
      '        add_header X-Kept "yes";',
      '    }',
      '}',
      '',
    ].join('\n'));
    const blocks = inventoryEdgeHeaders(root)['deploy/nginx-test.conf'];
    expect(blocks['server > location /x/']).toEqual({ 'X-Kept': 'yes' });
  });

  it('attributes a header written inside the nested block to that block, not to its parent', () => {
    conf([
      'server {',
      '    location /y/ {',
      '        if ($flag) {',
      '            add_header X-Inside "yes";',
      '        }',
      '    }',
      '}',
      '',
    ].join('\n'));
    const blocks = inventoryEdgeHeaders(root)['deploy/nginx-test.conf'];
    expect(Object.keys(blocks)).toEqual(['server > location /y/ > if']);
  });
});
