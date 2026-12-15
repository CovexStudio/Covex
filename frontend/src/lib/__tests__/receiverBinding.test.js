import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { compiledReceiverBound } from '../receiverBinding.js';
import { BUILD_FUNCTIONS, applyBuildFunction } from '../buildFunctions.js';
import { CONTINUE_SOURCE } from '../covenantCatalog.js';
import { payoutFundable } from '../winnerPayout.js';

const VAULT = `pragma silverscript ^0.1.0;

contract Vault() {
    entry release() {
        require(tx.outputs.length == 1);
    }
}
`;

describe('compiledReceiverBound', () => {
  it('stays false for an empty buffer, a vault, and a pasted lookalike', () => {
    expect(compiledReceiverBound('')).toBe(false);
    expect(compiledReceiverBound(VAULT)).toBe(false);
    expect(compiledReceiverBound('require(tx.outputs[0].scriptPublicKey == byte[34](0x00));')).toBe(false);
  });

  it('stays false for every rule the builder emits', () => {
    for (const item of BUILD_FUNCTIONS) {
      if (item.id === 'ticket-draw') continue;
      const source = applyBuildFunction('', item.id, {});
      expect(compiledReceiverBound(source), item.id).toBe(false);
    }
  });

  it('matches only the Continue source and does not open a send', () => {
    expect(compiledReceiverBound(CONTINUE_SOURCE)).toBe(true);
    expect(compiledReceiverBound(`${CONTINUE_SOURCE}\nrequire(true);`)).toBe(false);
    expect(payoutFundable()).toBe(false);
  });

  it('routes a compiled send to the Fund step and keeps the receiver check', () => {
    const sandbox = readFileSync(new URL('../../pages/Sandbox.jsx', import.meta.url), 'utf8');
    const deploy = readFileSync(new URL('../../components/BuildDeploy.jsx', import.meta.url), 'utf8');
    expect(sandbox).toContain("import { compiledReceiverBound } from '../lib/receiverBinding'");
    expect(sandbox).toContain('compiledReceiverBound(code)');
    expect(deploy).toContain("const compiledFundClosed = false;");
    expect(deploy).toContain('Fund a compiled script with Deploy on Kaspa.');
  });
});
