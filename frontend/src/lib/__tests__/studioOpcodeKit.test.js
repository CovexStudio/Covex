import { createElement } from 'react';
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  disassembleOpcodes,
  toolsFromOpcodes,
  opcodeKit,
} from '../studioOpcodeKit.js';
import { opcodeChipControl, opcodeButtonDraft, opcodeSpendClick } from '../opcodeSpend.js';
import { opcodeBoardItems } from '../studioLogic.js';
import ScriptWitnessSheet from '../../components/ScriptWitnessSheet.jsx';
import { isRecoveryAction } from '../recoveryIntent.js';
import { redeemBinaryOracleSelect } from '../composer/redeem.js';

const KEY = '11'.repeat(32);
const HASH = '22'.repeat(32);

const singlesig = `20${KEY}ac`;
const hashlock = `aa20${HASH}8820${KEY}ac`;
const timelock = `0105b020${KEY}ac`;

describe('disassembleOpcodes', () => {
  it('returns empty for missing or odd hex, never guesses', () => {
    expect(disassembleOpcodes('')).toEqual([]);
    expect(disassembleOpcodes('abc')).toEqual([]);
    expect(disassembleOpcodes(null)).toEqual([]);
  });

  it('names a singlesig as a 32-byte push and OpCheckSig', () => {
    const ops = disassembleOpcodes(singlesig);
    expect(ops.map((o) => o.name)).toEqual(['Push(32)', 'OpCheckSig']);
  });

  it('names blake2b + equalverify + checksig on a hashlock', () => {
    const names = disassembleOpcodes(hashlock).map((o) => o.name);
    expect(names).toContain('OpBlake2b');
    expect(names).toContain('OpEqualVerify');
    expect(names).toContain('OpCheckSig');
  });

  it('names CLTV on an absolute timelock', () => {
    expect(disassembleOpcodes(timelock).map((o) => o.name)).toContain('OpCheckLockTimeVerify');
  });

  it('names every atlas byte, and leaves a reserved byte unwired', () => {
    const named = disassembleOpcodes('ffac');
    expect(named[0].name).toBe('OpInvalidOpCode');
    expect(named[1].name).toBe('OpCheckSig');
    const reserved = disassembleOpcodes('ca');
    expect(reserved[0].known).toBe(false);
    expect(reserved[0].name).toBe('OpUnknown202');
    expect(reserved[0].wiresButton).toBe(false);
    expect(toolsFromOpcodes(reserved, { kind: 'singlesig' })).toEqual([]);
  });

  it('names a live introspection byte instead of leaving it as hex', () => {
    const ops = disassembleOpcodes('b3');
    expect(ops[0].name).toBe('OpTxInputCount');
    expect(ops[0].known).toBe(true);
    expect(ops[0].wiresButton).toBe(true);
  });
});

describe('toolsFromOpcodes', () => {
  it('offers no tools when there are no opcodes', () => {
    expect(toolsFromOpcodes([], { kind: 'hashlock' })).toEqual([]);
  });

  it('a hashlock gets a reveal-secret spend tool driven by OpBlake2b', () => {
    const tools = toolsFromOpcodes(disassembleOpcodes(hashlock), { kind: 'hashlock' });
    expect(tools.map((t) => t.id)).toContain('reveal_secret');
    expect(tools.find((t) => t.id === 'reveal_secret').action).toBe('reveal');
    expect(tools.find((t) => t.id === 'reveal_secret').opcodes).toContain('OpBlake2b');
  });

  it('a timelock gets a DAA-claim tool driven by OpCheckLockTimeVerify', () => {
    const tools = toolsFromOpcodes(disassembleOpcodes(timelock), { kind: 'timelock' });
    expect(tools.map((t) => t.id)).toContain('claim_after_daa');
  });

  it('a singlesig gets sign-and-spend and does not invent a secret field', () => {
    const tools = toolsFromOpcodes(disassembleOpcodes(singlesig), { kind: 'singlesig' });
    expect(tools.map((t) => t.id)).toEqual(['sign_spend']);
    expect(tools.some((t) => t.id === 'reveal_secret')).toBe(false);
  });

  it('puts every runnable opcode in the script onto the spend button', () => {
    const withAdd = disassembleOpcodes(`93${singlesig}`);
    const tools = toolsFromOpcodes(withAdd, { kind: 'singlesig' });
    expect(tools.map((t) => t.id)).toEqual(['sign_spend']);
    expect(tools[0].opcodes).toContain('OpAdd');
    expect(tools[0].opcodes).toContain('OpCheckSig');
    expect(withAdd.find((op) => op.name === 'OpAdd').wiresButton).toBe(true);
  });

  it('treats concatenation, multiply, and divide as executable', () => {
    for (const byte of ['7e', '7f', '95', '96', '97']) {
      const op = disassembleOpcodes(byte)[0];
      expect(op.engineExecutable, byte).toBe(true);
      expect(op.wiresButton, byte).toBe(true);
    }
  });

  it('offers one witness when a live opcode matches no spend pattern', () => {
    const tools = toolsFromOpcodes(disassembleOpcodes('b3'), { kind: 'undisclosed' });
    expect(tools).toHaveLength(1);
    expect(tools[0].id).toBe('script_witness');
    expect(tools[0].action).toBe('script_witness');
    expect(tools[0].opcodes).toContain('OpTxInputCount');
    expect(tools[0].helper).toContain('every opcode');
    expect(tools[0].helper).toContain('signs a signature slot when that slot is that key');
    expect(tools[0].helper).not.toContain('does not broadcast');
    expect(tools[0].helper).not.toContain('proof was checked');
    const draft = opcodeButtonDraft(disassembleOpcodes('b3')[0], tools);
    expect(draft.props.honest).toBe('label');
    expect(draft.props.helper).toContain('does not move the coin');
  });

  it('keeps a proof opcode on that witness and does not claim a proof was built', () => {
    const tools = toolsFromOpcodes(disassembleOpcodes('a6'), { kind: 'undisclosed' });
    expect(tools).toHaveLength(1);
    expect(tools[0].opcodes).toContain('OpZkPrecompile');
    expect(tools[0].helper).toContain('does not build the proof');
    const html = renderToStaticMarkup(createElement(ScriptWitnessSheet, { redeemHex: 'a6', onClose() {} }));
    expect(html).toContain('does not build the proof');
    expect(html).toContain('signs a signature slot when that slot is that key');
    expect(html).toContain('Pay this wallet');
    expect(html).not.toContain('Name every output this spend pays');
    expect(html).not.toContain('does not broadcast');
    expect(html).not.toContain('proof was checked');
    expect(html).not.toContain('proof is valid');
  });

  it('uses the witness when a signature script also reads an output', () => {
    const tools = toolsFromOpcodes(disassembleOpcodes('acc3'), { kind: 'undisclosed' });
    expect(tools.map((t) => t.id)).toEqual(['script_witness']);
    expect(tools[0].opcodes).toEqual(expect.arrayContaining(['OpCheckSig', 'OpTxOutputSpk']));
  });

  it('leaves the six post-Toccata disabled bytes unwired', () => {
    for (const byte of ['80', '81', '8d', '8e', '98', '99']) {
      const op = disassembleOpcodes(byte)[0];
      expect(op.engineExecutable, byte).toBe(false);
      expect(op.wiresButton, byte).toBe(false);
      expect(toolsFromOpcodes(disassembleOpcodes(byte), { kind: 'singlesig' })).toEqual([]);
    }
    const reserved = disassembleOpcodes('ca')[0];
    expect(reserved.wiresButton).toBe(false);
    expect(reserved.name.startsWith('OpUnknown') || reserved.name === 'OpInvalidOpCode').toBe(true);
  });
});

describe('opcodeKit', () => {
  it('empty covenant: no tools, stated reason', () => {
    const kit = opcodeKit({});
    expect(kit.tools).toEqual([]);
    expect(kit.hasScript).toBe(false);
    expect(kit.emptyReason.length).toBeGreaterThan(10);
  });

  it('hashlock covenant: tools plus recommended OpcodeActionBar', () => {
    const kit = opcodeKit({
      redeem_script_hex: hashlock,
      script_hex: '',
      redeem_kind: 'hashlock',
      covenant_type: 'p2sh-hashlock',
    });
    expect(kit.hasScript).toBe(true);
    expect(kit.tools.some((t) => t.id === 'reveal_secret')).toBe(true);
    expect(kit.recommendedBlocks.map((b) => b.id)).toContain('OpcodeActionBar');
    expect(kit.profile.kind).toBe('hashlock');
  });

  it('resolves an Atlas kind for singlesig and hashlock', () => {
    const a = opcodeKit({
      redeem_script_hex: singlesig,
      redeem_kind: 'singlesig',
    });
    expect(a.atlasKind).toBeTruthy();
    expect(a.atlasKind.id).toBe('singlesig');
    expect(a.recommendedBlocks.map((b) => b.id)).toEqual(
      expect.arrayContaining(['KindHeader', 'OpcodeChipBar', 'OpcodeActionBar']),
    );
  });

  it('every tool posts a recovery action the covenant page can open', () => {
    for (const hex of [singlesig, hashlock, timelock]) {
      const kit = opcodeKit({ redeem_script_hex: hex });
      expect(kit.coverage.opcodeCount).toBe(256);
      expect(kit.coverage.engineExecutable).toBeGreaterThan(100);
      for (const t of kit.tools) {
        expect(isRecoveryAction(t.action)).toBe(true);
        expect(['yes', 'no']).toContain(t.outcome);
      }
    }
  });

  it('a two-branch lock gets one button per recovery branch, not a generic spend', () => {
    const ops = [
      { name: 'OpIf', known: true },
      { name: 'OpCheckSig', known: true },
      { name: 'OpElse', known: true },
      { name: 'OpCheckLockTimeVerify', known: true },
      { name: 'OpEndIf', known: true },
    ];
    const tools = toolsFromOpcodes(ops, { kind: 'deadman' });
    expect(tools.map((t) => t.action)).toEqual(['owner', 'heir', 'interact']);
  });

  it('a refreshing lock and a pay list get their own button, not a plain signature spend', () => {
    const ops = [
      { name: 'OpCheckSigVerify', known: true },
      { name: 'OpTxInputSpk', known: true },
      { name: 'OpTxOutputSpk', known: true },
      { name: 'OpNumEqualVerify', known: true },
    ];
    expect(toolsFromOpcodes(ops, { kind: 'keep' }).map((t) => t.action)).toEqual(['refresh']);
    expect(toolsFromOpcodes(ops, { kind: 'whitelist' }).map((t) => [t.action, t.label])).toEqual([
      ['pay', 'Pay a listed address'],
    ]);
    expect(toolsFromOpcodes(ops, { kind: 'undisclosed' })).toEqual([]);
  });

  it('a time-decaying multisig gets the now arm and the after arm', () => {
    const ops = [
      { name: 'OpIf', known: true },
      { name: 'OpCheckMultiSig', known: true },
      { name: 'OpElse', known: true },
      { name: 'OpCheckLockTimeVerify', known: true },
      { name: 'OpCheckMultiSig', known: true },
      { name: 'OpEndIf', known: true },
    ];
    expect(toolsFromOpcodes(ops, { kind: 'timedecay' }).map((t) => t.action)).toEqual(['now', 'after']);
  });

  it('a two-ticket pool gets claim, concede, and the aged return', () => {
    const ops = [
      { name: 'OpIf', known: true },
      { name: 'OpBlake2b', known: true },
      { name: 'OpEqualVerify', known: true },
      { name: 'OpElse', known: true },
      { name: 'OpCheckSig', known: true },
      { name: 'OpCheckSequenceVerify', known: true },
    ];
    expect(toolsFromOpcodes(ops, { kind: 'conditional_pool' }).map((t) => t.action)).toEqual(['claim', 'concede', 'refund']);
  });

  it('a chip is a button only when one spend names that opcode', () => {
    const kit = opcodeKit({ redeem_script_hex: singlesig, redeem_kind: 'singlesig' });
    const check = kit.opcodes.find((op) => op.name === 'OpCheckSig');
    const push = kit.opcodes.find((op) => op.push);
    expect(opcodeChipControl(check, kit.tools)?.action).toBe('spend');
    expect(opcodeChipControl(push, kit.tools)).toBeNull();
    const reserved = disassembleOpcodes('ca')[0];
    expect(opcodeChipControl(reserved, kit.tools)).toBeNull();
    const ops = [
      { name: 'OpIf', known: true, wiresButton: true },
      { name: 'OpCheckSig', known: true, wiresButton: true },
      { name: 'OpElse', known: true, wiresButton: true },
      { name: 'OpCheckLockTimeVerify', known: true, wiresButton: true },
      { name: 'OpEndIf', known: true, wiresButton: true },
    ];
    const tools = toolsFromOpcodes(ops, { kind: 'deadman' });
    expect(opcodeChipControl(ops[1], tools)).toBeNull();
    expect(opcodeSpendClick(tools[0]).action).toBe('owner');
    expect(opcodeSpendClick(tools[1]).action).toBe('heir');
  });

  it('a raffle_lucky redeem offers Buy 1 ticket from Studio OpcodeActionBar', () => {
    const kit = opcodeKit({
      redeem_script_hex: '4d880c' + '00'.repeat(3208) + 'ac',
      redeem_kind: 'raffle_lucky',
    });
    expect(kit.profile.kind).toBe('raffle_lucky');
    expect(kit.tools.map((t) => t.id)).toEqual(['buy_ticket']);
    expect(kit.tools[0].action).toBe('interact');
    expect(kit.recommendedBlocks.map((b) => b.id)).toEqual(expect.arrayContaining(['TicketBoard', 'OpcodeActionBar']));
  });

  it('opcodeKit on a recorded conditional outcome offers YES, NO, and refund', () => {
    const hex = Array.from(redeemBinaryOracleSelect({
      hA: HASH,
      winnerA: KEY,
      hB: HASH,
      winnerB: KEY,
      minSequence: 120,
      refund: KEY,
    }), (b) => b.toString(16).padStart(2, '0')).join('');
    const kit = opcodeKit({
      redeem_script_hex: hex,
      redeem_kind: 'binary_oracle_select:120',
    });
    expect(kit.profile.kind).toBe('conditional_outcome');
    expect(kit.tools.map((t) => t.action)).toEqual(['outcome_a', 'outcome_b', 'refund']);
    for (const t of kit.tools) {
      expect(isRecoveryAction(t.action)).toBe(true);
    }
  });

  it('a conditional outcome gets YES, NO, and refund, never a ticket join', () => {
    const ops = [
      { name: 'OpIf', known: true },
      { name: 'OpBlake2b', known: true },
      { name: 'OpEqualVerify', known: true },
      { name: 'OpCheckSig', known: true },
      { name: 'OpElse', known: true },
      { name: 'OpCheckSequenceVerify', known: true },
    ];
    const fromProfile = toolsFromOpcodes(ops, { kind: 'conditional_outcome' });
    const fromKind = toolsFromOpcodes(ops, { kind: 'binary_oracle_select' });
    expect(fromProfile.map((t) => t.action)).toEqual(['outcome_a', 'outcome_b', 'refund']);
    expect(fromKind.map((t) => t.action)).toEqual(['outcome_a', 'outcome_b', 'refund']);
    expect(fromProfile.map((t) => t.label)).toEqual(['Open YES', 'Open NO', 'Return after the delay']);
    expect(fromProfile.some((t) => t.id === 'resolver_settle')).toBe(false);
    expect(fromProfile.some((t) => t.action === 'settle')).toBe(false);
  });

  it('a parimutuel ticket gets settle and the aged return', () => {
    const ops = [
      { name: 'OpIf', known: true },
      { name: 'OpBlake2b', known: true },
      { name: 'OpEqual', known: true },
      { name: 'OpElse', known: true },
      { name: 'OpCheckSig', known: true },
      { name: 'OpCheckSequenceVerify', known: true },
    ];
    expect(toolsFromOpcodes(ops, { kind: 'parimutuel_bid' }).map((t) => t.action)).toEqual(['settle', 'refund']);
  });
});

describe('L1-G5: compiled silverscript opcodeKit and chips', () => {
  const LIVE_PROBE_HEX = '7604926fea0e876375768201419d757620f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caebac697551677604b15e045d8763750300002020f695a896ebc05babb26263c282bbb8d726c0e5418fa77298d709773145e5caeb7e01ac7e00c378876900c2b9be02204e94a269b4519c6903ff100500a2697551676a6868';

  it('never shows raw {required}-of-{} placeholders or marks OpDup/OpTrue as Opens your wallet', () => {
    const kit = opcodeKit({
      redeem_script_hex: LIVE_PROBE_HEX,
      redeem_kind: 'silverscript',
      covenant_type: 'p2sh-silverscript',
    });
    expect(kit.profile.kind).toBe('silverscript');
    for (const t of kit.tools) {
      expect(t.helper || '').not.toMatch(/\{[^}]*\}/);
      expect(t.label || '').not.toMatch(/\{[^}]*\}/);
    }
    const groups = opcodeBoardItems(kit.opcodes, kit.tools, () => () => {});
    const allItems = groups.flatMap((g) => g.items);
    for (const chipName of ['OpDup', 'OpTrue']) {
      const matches = allItems.filter((item) => item.name === chipName);
      expect(matches.length).toBeGreaterThan(0);
      for (const item of matches) {
        expect(item.mode).toBe('quiet');
        expect(item.detail).not.toBe('Opens your wallet');
      }
    }
  });

  it('strips placeholder braces on real multisig Atlas helpers too', () => {
    const ops = disassembleOpcodes('5220' + '11'.repeat(32) + '20' + '22'.repeat(32) + '52ae');
    const kit = opcodeKit({ redeem_script_hex: '5220' + '11'.repeat(32) + '20' + '22'.repeat(32) + '52ae', redeem_kind: 'multisig' });
    expect(kit.profile.kind).toBe('multisig');
    for (const t of kit.tools) {
      expect(t.helper || '').not.toMatch(/\{[^}]*\}/);
    }
    expect(ops.length).toBeGreaterThan(0);
  });

  it('wires wallet chips only for real compiled entries when compiled_entries are supplied', () => {
    const kit = opcodeKit({
      redeem_script_hex: LIVE_PROBE_HEX,
      redeem_kind: 'silverscript',
      covenant_type: 'p2sh-silverscript',
      compiled_entries: [
        { name: 'withdrawNow', opcodes: ['OpCheckSig'] },
      ],
    });
    expect(kit.tools.map((t) => t.action)).toEqual(['withdrawNow']);
    const groups = opcodeBoardItems(kit.opcodes, kit.tools, () => () => {});
    const allItems = groups.flatMap((g) => g.items);
    expect(allItems.find((i) => i.name === 'OpCheckSig')?.detail).toBe('Opens your wallet');
    expect(allItems.find((i) => i.name === 'OpDup')?.detail).not.toBe('Opens your wallet');
    expect(allItems.find((i) => i.name === 'OpTrue')?.detail).not.toBe('Opens your wallet');
  });
});
