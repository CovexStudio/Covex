import { describe, expect, it } from 'vitest';
import { COVENANT_ARCHITECTURES } from './covenantCatalog.js';
import { asksForProof, classifyRail, isCovenantTemplate } from './covenantRail.js';
import { resolveKaspaScript } from './opcodeScript.js';

describe('covenant architectures', () => {
  it('lists each shape once', () => {
    const ids = COVENANT_ARCHITECTURES.map((row) => row.id);
    expect(ids).toEqual([
      'plain', 'lineage', 'fanout', 'merge', 'groth16', 'winner-payout', 'risc0', 'continue', 'route', 'allowance', 'sequencing', 'merkle',
    ]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('gives silverc a source, and Kaspa script for the Merkle step it does not emit', () => {
    for (const row of COVENANT_ARCHITECTURES) {
      if (row.id === 'merkle') {
        expect(row.source.trim().length).toBeGreaterThan(0);
        expect(row.source).not.toContain('pragma silverscript');
        const resolved = resolveKaspaScript(row.source);
        expect(resolved.ok, row.id).toBe(true);
        expect(isCovenantTemplate(row.source)).toBe(false);
        expect(asksForProof(row.source)).toBe(false);
        expect(classifyRail(row.source, { script_hex: resolved.hex }).fundable).toBe(false);
      } else {
        expect(row.source).toContain('pragma silverscript ^0.1.0;');
        expect(row.source).toContain('contract ');
      }
      expect(row.sentence.toLowerCase()).not.toContain('proof was checked');
      expect(row.sentence.toLowerCase()).not.toContain('proof is valid');
    }
    const merkle = COVENANT_ARCHITECTURES.find((row) => row.id === 'merkle');
    expect(merkle.sentence).toContain('public-key hash');
    expect(merkle.source).toContain('OP_CAT');
    expect(merkle.source).toContain('OP_BLAKE2B');
    expect(merkle.source).toContain('OP_EQUAL');
    const sequencing = COVENANT_ARCHITECTURES.find((row) => row.id === 'sequencing');
    expect(sequencing.sentence).toContain('does not invent');
    expect(sequencing.source).toContain('OpChainblockSeqCommit');
    expect(sequencing.source).toContain('contract SeqCommit()');
    expect(isCovenantTemplate(sequencing.source)).toBe(false);
  });

  it('treats lineage state as a template and a proof redeem as an unchecked proof', () => {
    const lineage = COVENANT_ARCHITECTURES.find((row) => row.id === 'lineage').source;
    const groth = COVENANT_ARCHITECTURES.find((row) => row.id === 'groth16').source;
    const plain = COVENANT_ARCHITECTURES.find((row) => row.id === 'plain').source;
    expect(isCovenantTemplate(lineage)).toBe(true);
    expect(isCovenantTemplate(plain)).toBe(false);
    expect(asksForProof(groth)).toBe(true);
    expect(groth).toMatch(/contract Groth16Check\(byte\[\] verifyingKey\)/);
    expect(groth).toMatch(/entry verify\(byte\[\] proof, byte\[32\] publicInput\)/);
    const risc0 = COVENANT_ARCHITECTURES.find((row) => row.id === 'risc0').source;
    expect(risc0).toMatch(/contract Risc0Check\(byte\[32\] imageId\)/);
    expect(risc0).toContain('r0.g16.verify(journalHash, proof, imageId);');
    expect(risc0).not.toMatch(/r0\s*\.\s*succinct/);
    expect(asksForProof(risc0)).toBe(true);
    const rail = classifyRail(groth, { script_hex: '51', language: 'silverscript' });
    expect(rail.sentence).toContain('key fixed in this script');
    expect(rail.sentence).toContain('creator connects the circuit');
    expect(rail.program).toBe('p2sh');
    expect(rail.sentence).toContain('does not build that proof');
    expect(rail.fundable).toBe(false);
    expect(classifyRail(lineage, { script_hex: '51' }).program).toBe('template');
  });
});
