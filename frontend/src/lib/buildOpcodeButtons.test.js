import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import ATLAS from '../generated/covenant-atlas.json';
import { compilingOpcodeButtons } from './buildOpcodeButtons.js';
import PALETTE from './buildPaletteOpcodes.json';

const SANDBOX = readFileSync(new URL('../pages/Sandbox.jsx', import.meta.url), 'utf8');

function rowFor(name) {
  return (ATLAS.opcodes?.table || []).find(
    (row) => row.name === name || row.covenant_era_overlay?.name === name,
  );
}

describe('compiling opcode buttons', () => {
  const buttons = compilingOpcodeButtons();
  const emitted = new Set(Object.values(PALETTE.rules).flatMap((rule) => rule.opcodes).filter((name) => rowFor(name)?.engine_executable === true));

  it('has one button for every opcode the compiling rules emit', () => {
    expect(buttons.map((button) => button.name)).toEqual([...emitted].sort());
    expect(buttons.length).toBe(emitted.size);
    expect(new Set(buttons.map((button) => button.name)).size).toBe(buttons.length);
  });

  it('opens a compiling rule and leaves the continuation and the refused opcodes out', () => {
    for (const button of buttons) {
      expect(button.fn.id).not.toBe('ticket-draw');
      expect(PALETTE.rules[button.fn.id].opcodes).toContain(button.name);
      const row = rowFor(button.name);
      expect(row?.engine_executable, button.name).toBe(true);
    }
    const names = buttons.map((button) => button.name);
    expect(names).toContain('OpCat');
    expect(names).toContain('OpNip');
    expect(names).toContain('OpZkPrecompile');
    expect(names).toContain('OpTxOutputSpk');
    expect(names).toContain('OpTxInputSpk');
    expect(names).toContain('OpTxOutputSpkLen');
    expect(names).toContain('OpTxInputSpkLen');
    expect(names).toContain('OpTxOutputSpkSubstr');
    expect(names).toContain('OpTxInputSpkSubstr');
    expect(names).not.toContain('OpLeft');
    expect(names).not.toContain('OpVerIf');
    expect(names).toContain('OpCheckSig');
    expect(names).toContain('OpBlake2b');
    expect(names).toContain('OpNot');
    expect(names).toContain('OpOr');
    expect(names).toContain('OpXor');
    expect(names).toContain('OpBin2Num');
    expect(names).toContain('OpTxLockTime');
    expect(names).toContain('OpTxInputIsCoinbase');
    expect(names).toContain('OpChainblockSeqCommit');
    expect(names).toContain('OpCheckSigFromStack');
    expect(names).toContain('OpCheckSigFromStackECDSA');
    expect(names).not.toContain('OpInputCovenantId');
    expect(names).not.toContain('OpCovInputCount');
    expect(names).toContain('Op0NotEqual');
  });

  it('opens Time and compile-ready rules instead of a second entry', () => {
    const byName = Object.fromEntries(buttons.map((button) => [button.name, button.fn.id]));
    expect(byName.OpCheckSequenceVerify).toBe('age');
    expect(byName.OpCheckLockTimeVerify).toBe('deadline');
    expect(byName.OpPick).toBe('both');
    expect(byName.OpCheckSig).toBe('signature');
    expect(byName.OpSwap).toBe('pack-int');
    expect(byName.Op0NotEqual).toBe('bool-flag');
    expect(byName.OpCat).toBe('append-one');
    expect(byName.OpTxOutputSpk).toBe('output-script');
    expect(byName.OpTxInputSpk).toBe('input-script');
    expect(byName.OpTxOutputSpkLen).toBe('output-script-len');
    expect(byName.OpTxInputSpkLen).toBe('input-script-len');
    expect(byName.OpTxOutputSpkSubstr).toBe('output-script-slice');
    expect(byName.OpTxInputSpkSubstr).toBe('input-script-slice');
    expect(byName.OpZkPrecompile).toBe('groth16-byte');
    expect(buttons.find((button) => button.name === 'OpCheckSequenceVerify')?.fn.group).toBe('time');
    expect(buttons.find((button) => button.name === 'OpCheckLockTimeVerify')?.fn.group).toBe('time');
    expect(buttons.some((button) => button.fn.mode === 'entry')).toBe(false);
  });

  it('wires each compiling opcode as a button on the Build page', () => {
    expect(SANDBOX).toContain('compilingOpcodeButtons');
    expect(SANDBOX).toContain('data-opcode={button.name}');
    expect(SANDBOX).toContain('data-insertable="true"');
    expect(SANDBOX).toContain('covex-btn-chip font-mono text-[12px] whitespace-nowrap');
    expect(SANDBOX).toContain('onWire?.(button.fn)');
    expect(SANDBOX).not.toContain('readableOpcode');
    expect(SANDBOX).toContain('Each button writes a rule this compiler emits.');
    expect(SANDBOX).toContain('Kaspa names 256 opcodes.');
    expect(SANDBOX).toContain("id: 'all', label: 'Every opcode'");
    expect(SANDBOX).toContain('compiling opcodes');
    expect(SANDBOX).toContain("fn.id !== 'ticket-draw'");
    expect(SANDBOX).not.toContain("chosen.id === 'ticket-draw'");
  });
});
