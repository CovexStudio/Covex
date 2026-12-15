// R4-G6: a raffle-king redirect shell, identical to other removed routes.
import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const scripts = join(dirname(fileURLToPath(import.meta.url)), '../../../scripts');
const deny = JSON.parse(readFileSync(join(scripts, 'no-premade-denylist.json'), 'utf8'));
const script = join(scripts, 'ensure-redirect-shells.mjs');
const app = readFileSync(new URL('../../../src/App.jsx', import.meta.url), 'utf8');

function run(dir) {
  return execFileSync(process.execPath, [script, dir], { encoding: 'utf8' });
}

describe('R4-G6 raffle-king redirect shell', () => {
  it('App.jsx redirects /raffle-king to Build\'s claim section like the other removed routes', () => {
    const lines = app.split('\n').filter((l) => l.includes('path="/raffle-king'));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toMatch(/element=\{<Navigate to="\/sandbox#claim" replace \/>\}/);
    expect(deny.routes).toContain('raffle-king');
  });

  it('creates a raffle-king shell identical to the root and to /raffle', () => {
    const dir = mkdtempSync(join(tmpdir(), 'covex-g6-'));
    try {
      const root = '<!doctype html><html><body>shell</body></html>\n';
      writeFileSync(join(dir, 'index.html'), root);
      mkdirSync(join(dir, 'raffle'));
      writeFileSync(join(dir, 'raffle', 'index.html'), root);
      const out = run(dir);
      expect(out).toMatch(/created:.*raffle-king/);
      const king = readFileSync(join(dir, 'raffle-king', 'index.html'), 'utf8');
      expect(king).toBe(root);
      expect(king).toBe(readFileSync(join(dir, 'raffle', 'index.html'), 'utf8'));
      for (const r of deny.routes) {
        expect(existsSync(join(dir, r, 'index.html')), `/${r}`).toBe(true);
        expect(readFileSync(join(dir, r, 'index.html'), 'utf8')).toBe(root);
      }
      const again = run(dir);
      expect(again).toMatch(/created 0/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a removed route that is not the redirect shell', () => {
    const dir = mkdtempSync(join(tmpdir(), 'covex-g6-'));
    try {
      writeFileSync(join(dir, 'index.html'), 'ROOT\n');
      mkdirSync(join(dir, 'raffle-king'));
      writeFileSync(join(dir, 'raffle-king', 'index.html'), 'NOT A SHELL\n');
      let err;
      try {
        run(dir);
      } catch (e) {
        err = e;
      }
      expect(err).toBeTruthy();
      expect(err.status).toBe(1);
      expect(String(err.stderr)).toMatch(/raffle-king/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exits 2 when the staged dir has no index.html', () => {
    const dir = mkdtempSync(join(tmpdir(), 'covex-g6-'));
    try {
      let err;
      try {
        run(dir);
      } catch (e) {
        err = e;
      }
      expect(err).toBeTruthy();
      expect(err.status).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
