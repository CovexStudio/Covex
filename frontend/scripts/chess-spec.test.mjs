import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chessKind } from './chess-spec.mjs';

const sha = (s) => createHash('sha256').update(s).digest('hex');
let dir, table, compile;
const build = (tables = [table]) => chessKind({ tables }, dir, compile, () => null);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'covex-chess-'));
  const pin = (role, selector) => {
    const source = 'public ' + role;
    const stem = 'chess_' + role;
    fs.writeFileSync(path.join(dir, stem + '.sil'), source);
    if (role !== 'open') fs.writeFileSync(path.join(dir, stem + '.ctor.json'), '[{"kind":"int","value":17}]');
    return { role, selector, source_sha256: sha(source), template_hash: sha(role), prefix_hex: '4c', suffix_hex: '51', state_len: 1 };
  };
  const routes = ['pawn', 'knight', 'vert', 'horiz', 'diag', 'king', 'castle', 'castle_challenge'].map(pin);
  table = { template_hash: sha('open'), open: pin('open'), mux: pin('mux'), routes,
    route_templates_hex: routes.map((m) => m.template_hash).join(''), clock_initial: 100,
    listed: true, listed_note: 'internal release history', seat: { rule: 'Public', private: 'other metadata' } };
  compile = vi.fn((file, want, role, original) => ({
    file, role, source: original, verified: true, compiled_template_hash: want.template_hash,
    prefix_hex: '4c', suffix_hex: '51', state_len: 1,
  }));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('Chess program publication', () => {
  it('uses the pinned revision and publishes only the selected source and public metadata', () => {
    fs.writeFileSync(path.join(dir, 'chess_mux_v7.sil'), 'public mux legacy');
    fs.writeFileSync(path.join(dir, 'chess_mux_backup.sil'), 'private notes');
    table.mux.source_sha256 = sha('public mux legacy');
    const spec = build();
    expect(spec.versions[0].linked).toHaveLength(9);
    expect(spec.versions[0].linked[0]).toMatchObject({ file: 'chess_mux_v7.sil', source: 'public mux legacy' });
    expect(JSON.stringify(spec)).not.toMatch(/internal release history|other metadata|private notes|ctor/);
    expect(compile.mock.calls[0][1].ctor[2].value).toHaveLength(256);
    expect(compile.mock.calls[1][1].ctor[0].value).toBe(17);
  });
  it.each([
    (t) => { t.routes[2].selector = 4; },
    (t) => { t.routes[0].role = '../pawn'; },
    (t) => { t.routes.pop(); },
    (t) => { t.route_templates_hex = '00'.repeat(256); },
    (t) => { t.open.template_hash = t.mux.template_hash; },
    (t) => { delete t.mux.prefix_hex; },
    (t) => { delete t.mux.source_sha256; },
  ])('checks the complete route and pin set before reading programs (%#)', (change) => {
    change(table);
    expect(() => build()).toThrow(/verification failed/);
    expect(compile).not.toHaveBeenCalled();
  });
  it('rejects missing sources instead of falling back to an unpinned file', () => {
    fs.writeFileSync(path.join(dir, 'chess_open.sil'), 'unpublished draft');
    expect(() => build()).toThrow(/Missing pinned/);
    expect(compile).not.toHaveBeenCalled();
  });
  it('rejects a symbolic link even when it points at the right bytes', () => {
    const file = path.join(dir, 'chess_open.sil');
    fs.renameSync(file, file + '.original');
    fs.symlinkSync(file + '.original', file);
    expect(() => build()).toThrow(/regular program/);
  });
  it('requires a separate check when another table records a different worker pin', () => {
    const other = structuredClone(table);
    other.template_hash = other.open.template_hash = sha('another clock');
    other.clock_initial = 200;
    other.routes[0].suffix_hex = '52';
    expect(() => build([table, other])).toThrow(/Recompiled program differs/);
  });
  it('cannot call a template match a pass after a failed compile check', () => {
    compile.mockReturnValueOnce({ verified: false });
    expect(() => build()).toThrow(/Recompiled program differs/);
  });
  it('makes a configured pack mandatory for a production build', () => {
    const script = fileURLToPath(new URL('./gen-covenant-spec.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [script], { env: { ...process.env,
      COVEX_SILVERC: path.join(dir, 'missing'), COVEX_CHESS_SOURCE_DIR: dir }, encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('require the pinned silverc build');
  });
});
