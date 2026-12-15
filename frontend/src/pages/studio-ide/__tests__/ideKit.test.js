import { describe, it, expect } from 'vitest';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { blake2b } from '@noble/hashes/blake2b';
import FX from '../../../lib/platform/__tests__/covenantKit.fixtures.json';
import * as K from '../../../lib/platform/covenantKit.js';
import { kitSource, stripComments } from '../ideKit.js';

const first = Object.keys(FX)[0];
const contract = K.contractOf(FX[first].compile);

async function loadKit() {
  const dir = mkdtempSync(join(tmpdir(), 'kit-'));
  const f = join(dir, 'covex-kit.mjs');
  writeFileSync(f, kitSource({ contract, covenantId: 'ab'.repeat(32) }));
  return import(pathToFileURL(f).href);
}

describe('ideKit', () => {
  it('strips comments and keeps strings and regexes', () => {
    const out = stripComments("const a = '//x'; // gone\n/* gone */ const r = /a\\/b/g; const d = 4 / 2;\n");
    expect(out).toContain("'//x'");
    expect(out).not.toContain('gone');
    expect(out).toContain('/a\\/b/g');
    expect(out).toContain('4 / 2');
  });
  it('writes a kit with no comments and no author names', () => {
    const src = kitSource({ contract });
    expect(src).not.toMatch(/^\s*\/\/|\/\*/m);
    expect(src).not.toMatch(/grokbot|covexbot|owner t\d/i);
  });
  it('hashes like blake2b-256', async () => {
    const kit = await loadKit();
    for (const n of [0, 1, 127, 128, 129, 300]) {
      const d = new Uint8Array(n).map((_, i) => (i * 7 + 3) & 255);
      expect(kit.bytesToHex(kit.blake2b32(d))).toBe(Buffer.from(blake2b(d, { dkLen: 32 })).toString('hex'));
    }
  });
  it('builds the same locks and inputs as the Covex kit', async () => {
    const kit = await loadKit();
    const h = FX[first].compile.script_hex;
    expect(kit.p2shLock(h)).toBe(K.p2shLock(h));
    expect(JSON.stringify(kit.stateOfRedeem(kit.CONTRACT, h), (k, v) => (typeof v === 'bigint' ? String(v) : v))).toBe(JSON.stringify(K.stateOfRedeem(contract, h), (k, v) => (typeof v === 'bigint' ? String(v) : v)));
    const entry = Object.keys(contract.entries).find((e) => contract.entries[e].params.every((p) => p.type.kind !== 'sig')) || Object.keys(contract.entries)[0];
    const coin = { txid: 'cd'.repeat(32), index: 0, value_sompi: '500000000', redeem_hex: h, covenant_id: 'ab'.repeat(32) };
    const args = {};
    for (const p of contract.entries[entry].params) args[p.name] = p.type.kind === 'int' ? 1 : p.type.kind === 'bool' ? true : p.type.kind === 'sig' ? undefined : '00'.repeat(p.type.len || 32);
    let a; let b;
    try { a = K.planInput(contract, coin, entry, args); } catch (e) { a = String(e.message); }
    try { b = kit.planInput(kit.CONTRACT, coin, entry, args); } catch (e) { b = String(e.message); }
    expect(b).toEqual(a);
  });
});
