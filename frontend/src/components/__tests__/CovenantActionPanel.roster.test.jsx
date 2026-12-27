import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PANEL_KINDS, ENGINE_PIN, WALLET_SPEND_KINDS, PIN_ALIAS } from '../CovenantActionPanel.jsx';
import { MAINNET_CAPABLE_KINDS } from '../../lib/multiparty/deployGating.js';
import { RECOVERY_ACTION_BRANCHES } from '../../lib/recoveryIntent.js';

// The panel's two hand-written constants exist for the generated Atlas to scan (its
// panel_wired column greps this component for quoted kind ids) and for inert controls to
// name the engine. Hand-written means pinnable: these specs pin both to their generated
// sources, so neither can drift without a red.

const at = (rel) => fileURLToPath(new URL(rel, import.meta.url));

describe('CovenantActionPanel pins', () => {
  it('PANEL_KINDS equals the descriptor registry keys exactly', () => {
    const registry = JSON.parse(readFileSync(at('../../../../shared/covenant-actions/registry.json'), 'utf8'));
    expect([...PANEL_KINDS].sort()).toEqual(Object.keys(registry).sort());
  });

  it('matches every displayed branch condition to the generated decompiler roster', () => {
    const registry = JSON.parse(readFileSync(at('../../../../shared/covenant-actions/registry.json'), 'utf8'));
    const atlas = JSON.parse(readFileSync(at('../../generated/covenant-atlas.core.json'), 'utf8'));
    const kinds = atlas.kind_roster.kinds;
    expect(kinds.map(kind => kind.id).sort()).toEqual(Object.keys(registry).sort());
    for (const { id, branches } of kinds) {
      const expected = branches.map(branch => [branch.name, branch.condition]).sort();
      const actual = registry[id].actions.map(action => [action.branch, action.condition_format]).sort();
      expect(actual, id).toEqual(expected);
    }
  });

  it('ENGINE_PIN is the construction crate and the Atlas dependency is the oracle', () => {
    const atlas = JSON.parse(readFileSync(at('../../../../docs/covenant-lab/covenant-atlas.json'), 'utf8'));
    const generated = JSON.parse(readFileSync(at('../../generated/covenant-atlas.json'), 'utf8'));
    // Construction stays on crates.io 0.15.0. The Atlas dependency names the
    // separate rusty-kaspa oracle. Equating the two strings would hide that split.
    expect(ENGINE_PIN).toBe('kaspa-txscript 0.15.0');
    expect(atlas.engine.dependency).toBe('kaspa-txscript 2.0.1');
    expect(atlas.engine.source).toBe('backend/toccata-engine/Cargo.toml');
    expect(atlas.engine.note).toContain('crates.io kaspa-txscript 0.15.0');
    expect(generated.engine).toEqual(atlas.engine);
  });

  it('the component code never reads enforcement reality (comments excluded)', () => {
    const src = readFileSync(at('../CovenantActionPanel.jsx'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    // No property access on decoded reality, no reality/banner identifiers in live code:
    // the banner pipeline is the only surface that may speak enforcement reality.
    expect(src).not.toMatch(/\breality\b/i);
    expect(src).not.toMatch(/\bbanner\b/i);
  });

  it('every spend-pinned action maps explicitly to a supported recovery branch', () => {
    const registry = JSON.parse(readFileSync(at('../../../../shared/covenant-actions/registry.json'), 'utf8'));
    for (const k of WALLET_SPEND_KINDS) {
      expect(RECOVERY_ACTION_BRANCHES, k).toHaveProperty(k);
      for (const action of registry[k].actions) {
        expect(RECOVERY_ACTION_BRANCHES[k], `${k}.${action.branch}`).toHaveProperty(action.branch);
      }
    }
  });

  it('the spend pin is explicit and never exceeds the deploy pin', () => {
    // Exact content: widening the DEPLOY pin must not silently widen SPENDS. Growing this
    // list is a conscious edit here, with the wallet-wiring work that justifies it.
    expect([...WALLET_SPEND_KINDS].sort()).toEqual([
      'binary_oracle_select', 'channel', 'deadman', 'hashlock', 'htlc', 'multisig',
      'rcsv', 'singlesig', 'timelock',
    ]);
    // Subset invariant: a kind may never be wallet-spendable here while the deploy pin
    // refuses it on the live network.
    for (const k of WALLET_SPEND_KINDS) {
      expect(MAINNET_CAPABLE_KINDS, k).toContain(PIN_ALIAS[k] || k);
    }
  });

  it('the component never renders a payment destination from descriptor data', () => {
    const src = readFileSync(at('../CovenantActionPanel.jsx'), 'utf8');
    expect(src).not.toMatch(/kaspa:[a-z0-9]{6,}/i);
  });
});
