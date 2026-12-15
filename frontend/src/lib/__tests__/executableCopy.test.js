import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// User-facing copy must not deny an opcode the Atlas marks executable.
// Compiler refusal (silverc rejects ++ ) is a different fact and stays.

const at = (rel) => fileURLToPath(new URL(rel, import.meta.url));
const text = (rel) => readFileSync(at(rel), 'utf8');

const DENIAL = [
  'will not execute',
  'Kaspa refuses',
  'Kaspa will not',
  'does not offer those as a rule yet',
  'Not executable under the pinned engine',
  'OpCat is disabled',
  'concatenation is disabled',
];

const SURFACES = [
  '../../pages/Sandbox.jsx',
  '../../pages/Atlas.jsx',
  '../../pages/Readme.jsx',
  '../../pages/Whitepaper.jsx',
  '../silvercPolicy.js',
  '../buildFunctions.js',
  '../studioOpcodeKit.js',
  '../../components/CovenantActionPanel.jsx',
];

describe('executable opcode copy', () => {
  it('does not deny opcodes the Atlas marks executable', () => {
    for (const rel of SURFACES) {
      const src = text(rel);
      for (const phrase of DENIAL) {
        expect(src, `${rel} contains ${phrase}`).not.toContain(phrase);
      }
    }
  });

  it('says concatenation, multiply, and divide execute, and names the construction pin honestly', () => {
    const sandbox = text('../../pages/Sandbox.jsx');
    expect(sandbox).toContain('Kaspa executes concatenation, multiply, and divide.');
    const panel = text('../../components/CovenantActionPanel.jsx');
    expect(panel).toContain('This action has no engine proof, so the control stays inert.');
    expect(panel).toContain('Bytes the Atlas marks executable still run on Kaspa.');
    expect(panel).toContain("export const ENGINE_PIN = 'kaspa-txscript 0.15.0'");
  });
});
