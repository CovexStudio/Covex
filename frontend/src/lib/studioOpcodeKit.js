// studioOpcodeKit.js - the Atlas design contract the Studio actually enforces.
//
// The Atlas is the specification of every opcode and every covenant kind. The Studio
// is the place a creator designs the page visitors will use to spend. This module is
// the join: it reads the redeem script bytes, names the opcodes that are actually
// present, and returns ONLY the interactive tools those opcodes can drive.
//
// HONESTY
// - No opcode, no button. A crawled covenant with no redeem script gets an empty
//   tools list and a reason, never a guessed spend control.
// - Unknown bytes are named as hex, never as a spend path.
// - Tools post the same COVENANT_ACTION intent the rest of the catalog posts
//   (action / outcome / amountKas). The destination is derived server-side.
// - Recommended Puck blocks are suggestions. Inserting them does not change the
//   lock. Removing them does not change the lock.

import { OPCODES } from './redeemer/covenantRedeemer';
import { covenantProfile } from './covenantProfile.js';
import ATLAS from '../generated/covenant-atlas.json';
import { kindAliases, humanizeKey } from './atlas.js';
import { RECOVERY_ACTION_BRANCHES, recoveryKind } from './recoveryIntent.js';
import { SITE_PROOF_SENTENCE, SITE_SPEND_SENTENCE } from './covenantRail.js';

const ATLAS_CORE = ATLAS;

const HEX = (v) => String(v || '').toLowerCase().replace(/[^0-9a-f]/g, '');

const BYTE_TO_NAME = Object.freeze(
  Object.fromEntries(Object.entries(OPCODES).map(([name, byte]) => [byte, name])),
);

const OPCODE_ROWS = Object.freeze(ATLAS?.opcodes?.table || []);
const ROW_BY_BYTE = new Map(OPCODE_ROWS.map((row) => [row.byte, row]));

export function displayedOpcodeName(row) {
  if (!row) return '';
  return row.covenant_era_overlay?.name || row.name || '';
}

/** A button can include this opcode when Kaspa will execute it inside a spend.
 * The button is still the covenant's spend, not a separate action per byte.
 * Disabled bytes and Toccata bytes that are not live stay unwired. */
export function opcodeWiresButton(row) {
  if (!row) return false;
  const shown = displayedOpcodeName(row);
  if (!shown || shown === 'OpInvalidOpCode' || shown.startsWith('OpUnknown')) return false;
  if (row.engine_executable === true) return true;
  return row.covenant_era_overlay?.mainnet_live === true && Boolean(row.covenant_era_overlay?.name);
}

/** Opcodes that can be part of a button. A button still appears only when the
 * redeem script contains a spend this page can submit. */
export const BUTTON_OPCODE_NAMES = Object.freeze(
  [...new Set(OPCODE_ROWS.filter(opcodeWiresButton).map(displayedOpcodeName))].sort(),
);

function rowIsKnown(row) {
  if (!row) return false;
  if (row.engine_executable === true) return true;
  return row.covenant_era_overlay?.mainnet_live === true;
}

function recoveryKey(kind, candidates) {
  const row = RECOVERY_ACTION_BRANCHES[recoveryKind(kind)];
  if (!row) return null;
  return candidates.find((key) => Object.hasOwn(row, key)) || null;
}

function isConditionalOutcomeKind(kind) {
  const k = recoveryKind(kind);
  return k === 'binary_oracle_select' || k === 'conditional_outcome';
}

function byteAt(h, i) {
  const p = i * 2;
  if (p + 2 > h.length) return -1;
  const v = parseInt(h.slice(p, p + 2), 16);
  return Number.isNaN(v) ? -1 : v;
}

/**
 * Walk a redeem script and return every opcode in order. Data pushes are recorded
 * as Push(n) and their payload is skipped so a 32-byte key is not 32 unknown bytes.
 */
export function disassembleOpcodes(redeemHex) {
  const h = HEX(redeemHex);
  if (!h || h.length % 2) return [];
  const ops = [];
  let i = 0;
  const end = h.length / 2;
  while (i < end) {
    const op = byteAt(h, i);
    if (op < 0) break;
    if (op >= OPCODES.OpData1 && op <= OPCODES.OpData75) {
      ops.push({ byte: op, name: `Push(${op})`, known: true, push: op });
      i += 1 + op;
      continue;
    }
    if (op === OPCODES.OpPushData1) {
      const len = byteAt(h, i + 1);
      ops.push({ byte: op, name: `PushData1(${len})`, known: true, push: len });
      i += 2 + Math.max(0, len);
      continue;
    }
    if (op === OPCODES.OpPushData2) {
      const lo = byteAt(h, i + 1);
      const hi = byteAt(h, i + 2);
      const len = lo + (hi << 8);
      ops.push({ byte: op, name: `PushData2(${len})`, known: true, push: len });
      i += 3 + Math.max(0, len);
      continue;
    }
    if (op === OPCODES.OpPushData4) {
      const len = byteAt(h, i + 1) + (byteAt(h, i + 2) << 8) + (byteAt(h, i + 3) << 16) + (byteAt(h, i + 4) << 24);
      ops.push({ byte: op, name: `PushData4(${len})`, known: true, push: len });
      i += 5 + Math.max(0, len);
      continue;
    }
    const row = ROW_BY_BYTE.get(op);
    const catalogName = displayedOpcodeName(row);
    const legacy = BYTE_TO_NAME[op];
    ops.push({
      byte: op,
      name: catalogName || legacy || `0x${op.toString(16).padStart(2, '0')}`,
      known: row ? rowIsKnown(row) : Boolean(legacy),
      wiresButton: opcodeWiresButton(row),
      engineExecutable: row ? row.engine_executable === true : Boolean(legacy),
      mainnetLive: row ? (row.engine_executable === true || row.covenant_era_overlay?.mainnet_live === true) : Boolean(legacy),
    });
    i += 1;
  }
  return ops;
}

export function opcodeNamesPresent(ops) {
  return [...new Set((ops || []).filter((o) => o.known && !o.push).map((o) => o.name))];
}

function tool(partial) {
  return {
    outcome: 'yes',
    block: 'OpcodeActionBar',
    ...partial,
  };
}

/** These opcodes read the transaction, a covenant coin, or a proof.
 * A plain signature spend cannot name the outputs or the proof they require. */
function needsWholeScript(name) {
  return name === 'OpZkPrecompile'
    || name === 'OpCheckSigFromStack'
    || name === 'OpChainblockSeqCommit'
    || name === 'OpBin2Num'
    || name.startsWith('OpTx')
    || name.startsWith('OpCov')
    || name.startsWith('OpOutpoint')
    || name.startsWith('OpInputCovenant')
    || name.startsWith('OpOutput');
}

/**
 * Interactive tools the Studio (and the published page) may offer, derived from
 * the opcodes actually in the redeem script. Empty when the script is missing.
 */
export function toolsFromOpcodes(ops, profile, { compiledEntries = null } = {}) {
  const names = new Set(opcodeNamesPresent(ops));
  const tools = [];
  const kind = profile?.kind;

  const reveal = recoveryKey(kind, ['reveal', 'claim']);
  if (kind !== 'conditional_pool' && names.has('OpBlake2b') && names.has('OpEqualVerify') && reveal) {
    tools.push(tool({
      id: 'reveal_secret',
      label: 'Reveal secret and spend',
      action: reveal,
      opcodes: ['OpBlake2b', 'OpEqualVerify'].concat(names.has('OpCheckSig') ? ['OpCheckSig'] : []),
      helper: 'Needs the preimage whose blake2b hash matches the committed value, plus a signature. The secret alone cannot move funds.',
    }));
  }
  const afterDaa = recoveryKey(kind, ['spend']);
  if (names.has('OpCheckLockTimeVerify') && afterDaa && !names.has('OpIf')) {
    tools.push(tool({
      id: 'claim_after_daa',
      label: 'Claim after the DAA lock',
      action: afterDaa,
      opcodes: ['OpCheckLockTimeVerify'].concat(names.has('OpCheckSig') ? ['OpCheckSig'] : []),
      helper: 'Consensus refuses the spend until the committed DAA score is reached. The key still has to sign.',
    }));
  }
  const afterAge = recoveryKey(kind, ['spend']);
  if (names.has('OpCheckSequenceVerify') && afterAge && !names.has('OpIf')) {
    tools.push(tool({
      id: 'claim_after_age',
      label: 'Claim after relative lock',
      action: afterAge,
      opcodes: ['OpCheckSequenceVerify'].concat(names.has('OpCheckSig') ? ['OpCheckSig'] : []),
      helper: 'Consensus refuses the spend until the funding output is old enough. The key still has to sign.',
    }));
  }
  if ((names.has('OpCheckMultiSig') || names.has('OpCheckMultiSigVerify')) && kind !== 'timedecay') {
    const cosign = recoveryKey(kind, ['spend', 'payout']);
    if (cosign || kind === 'multisig' || !kind || kind === 'undisclosed') {
      tools.push(tool({
        id: 'cosign',
        label: 'Collect signatures',
        action: cosign || 'spend',
        opcodes: names.has('OpCheckMultiSig') ? ['OpCheckMultiSig'] : ['OpCheckMultiSigVerify'],
        helper: 'This lock needs more than one key. Open the recover path to collect the threshold.',
      }));
    }
  }
  const now = recoveryKey(kind, ['now']);
  const later = recoveryKey(kind, ['after']);
  if (kind === 'deadman' && names.has('OpIf') && names.has('OpCheckLockTimeVerify')) {
    const switchOps = ['OpIf', 'OpElse', 'OpCheckSig', 'OpCheckLockTimeVerify'].filter((name) => names.has(name));
    tools.push(tool({
      id: 'dm_owner',
      label: 'Owner spends now',
      action: 'owner',
      opcodes: switchOps,
      helper: 'The owner key can move this coin at any time. The script pays the locked amount in full.',
    }));
    tools.push(tool({
      id: 'dm_heir',
      label: 'Heir takes it after the lock',
      action: 'heir',
      outcome: 'no',
      opcodes: switchOps,
      helper: 'The heir key spends only after the DAA score in the script. The script pays the locked amount in full.',
    }));
    tools.push(tool({
      id: 'dm_arm',
      label: 'Arm a switch',
      action: 'interact',
      opcodes: switchOps,
      helper: 'Set amount, wait, and heir on the switch board. Your wallet signs the new lock.',
    }));
  }
  if (kind === 'timedecay' && now && later && names.has('OpCheckMultiSig') && names.has('OpIf')) {
    const decayOps = ['OpIf', 'OpElse', 'OpCheckMultiSig', 'OpCheckLockTimeVerify'].filter((name) => names.has(name));
    tools.push(tool({
      id: 'decay_now',
      label: 'Spend with the full set now',
      action: now,
      opcodes: decayOps,
      helper: 'The higher signature count. This arm can move the coin at any time.',
    }));
    tools.push(tool({
      id: 'decay_after',
      label: 'Spend with fewer signatures after the lock',
      action: later,
      outcome: 'no',
      opcodes: decayOps,
      helper: 'The lower signature count. Consensus refuses it until the DAA lock in the script is reached.',
    }));
  }
  if (kind === 'winner_bound' && names.has('OpTxOutputSpk') && names.has('OpCheckSig')) {
    const pay = recoveryKey(kind, ['pay']);
    if (pay) {
      tools.push(tool({
        id: 'bound_pay',
        label: 'Pay the named key',
        action: pay,
        opcodes: ['OpTxOutputSpk', 'OpTxOutputAmount', 'OpCheckSig'],
        helper: 'The output must be this coin minus the baked fee, paid to the key written in the script. That key signs.',
      }));
    }
  }
  if (kind === 'escrow_bound' && names.has('OpIf') && names.has('OpTxOutputSpk')) {
    const a = recoveryKey(kind, ['pay_a']);
    const b = recoveryKey(kind, ['pay_b']);
    const back = recoveryKey(kind, ['refund']);
    const ops = ['OpIf', 'OpElse', 'OpTxOutputSpk', 'OpCheckSig', 'OpCheckSequenceVerify'].filter((name) => names.has(name));
    if (a) tools.push(tool({ id: 'escrow_a', label: 'Pay party A', action: a, opcodes: ops, helper: 'Party A signs. The output is bound to party A.' }));
    if (b) tools.push(tool({ id: 'escrow_b', label: 'Pay party B', action: b, outcome: 'no', opcodes: ops, helper: 'Party B signs. The output is bound to party B.' }));
    if (back) tools.push(tool({ id: 'escrow_refund', label: 'Return it after it ages', action: back, outcome: 'no', opcodes: ops, helper: 'The funder signs once the coin has aged. This arm checks the signature and the age. It does not bind the output.' }));
  }
  if (isConditionalOutcomeKind(kind) && names.has('OpBlake2b') && names.has('OpIf')) {
    const outcomeOps = ['OpIf', 'OpElse', 'OpBlake2b', 'OpEqual', 'OpEqualVerify', 'OpCheckSig', 'OpCheckSequenceVerify']
      .filter((name) => names.has(name));
    tools.push(tool({
      id: 'outcome_yes',
      label: 'Open YES',
      action: 'outcome_a',
      opcodes: outcomeOps,
      helper: 'Reveal the YES secret. The YES key signs. This same coin pays that key.',
    }));
    tools.push(tool({
      id: 'outcome_no',
      label: 'Open NO',
      action: 'outcome_b',
      outcome: 'no',
      opcodes: outcomeOps,
      helper: 'Reveal the NO secret. The NO key signs. This same coin pays that key.',
    }));
    tools.push(tool({
      id: 'outcome_refund',
      label: 'Return after the delay',
      action: 'refund',
      outcome: 'no',
      opcodes: outcomeOps,
      helper: 'If nobody reveals, the refund key reclaims once the coin has aged. This is not a market payout.',
    }));
  }
  if (kind === 'parimutuel_bid' && names.has('OpBlake2b')) {
    const marketOps = ['OpIf', 'OpElse', 'OpBlake2b', 'OpEqual', 'OpEqualVerify', 'OpCheckSig', 'OpCheckSequenceVerify', 'OpTxInputCount', 'OpTxOutputCount', 'OpTxInputAmount', 'OpTxOutputAmount', 'OpTxOutputSpk']
      .filter((name) => names.has(name));
    const settle = recoveryKey(kind, ['settle']);
    const back = recoveryKey(kind, ['refund']);
    if (settle) {
      tools.push(tool({
        id: 'pari_settle',
        label: 'Pay out every ticket',
        action: settle,
        opcodes: marketOps,
        helper: 'This page will not broadcast a market settlement. Return the ticket after it ages.',
      }));
    }
    if (back) {
      tools.push(tool({
        id: 'pari_refund',
        label: 'Return this ticket after it ages',
        action: back,
        outcome: 'no',
        opcodes: marketOps,
        helper: 'If the market never settles, the owner of this ticket can take it back once the coin has aged.',
      }));
    }
  }
  if (kind === 'conditional_pool' && names.has('OpIf') && names.has('OpBlake2b')) {
    const poolOps = ['OpIf', 'OpElse', 'OpBlake2b', 'OpEqualVerify', 'OpCheckSig', 'OpCheckSigVerify', 'OpCheckSequenceVerify', 'OpTxInputCount', 'OpTxOutputCount', 'OpTxInputAmount', 'OpTxOutputAmount', 'OpTxOutputSpk', 'OpAdd', 'OpSub', 'OpNumEqualVerify']
      .filter((name) => names.has(name));
    const claim = recoveryKey(kind, ['claim']);
    const concede = recoveryKey(kind, ['concede']);
    const back = recoveryKey(kind, ['refund']);
    if (claim) {
      tools.push(tool({
        id: 'pool_claim',
        label: 'Claim both tickets',
        action: claim,
        opcodes: poolOps,
        helper: 'This ticket won. Spend it together with the other ticket. The output is the winning owner, for both coins minus the baked fee.',
      }));
    }
    if (concede) {
      tools.push(tool({
        id: 'pool_concede',
        label: 'Concede this ticket',
        action: concede,
        outcome: 'no',
        opcodes: poolOps,
        helper: 'This ticket lost. Spend it together with the winning ticket. The fee-sink key signs, and the same preimage opens the winning hash.',
      }));
    }
    if (back) {
      tools.push(tool({
        id: 'pool_refund',
        label: 'Return this ticket after it ages',
        action: back,
        outcome: 'no',
        opcodes: poolOps,
        helper: 'If the other ticket never settles, the owner can take this coin back once it has aged. The script does not pay the other ticket on this arm.',
      }));
    }
  }
  if (kind !== 'conditional_pool' && kind !== 'parimutuel_bid' && kind !== 'deadman' && kind !== 'chess_clock' && kind !== 'tictactoe_grid' && !isConditionalOutcomeKind(kind) && names.has('OpIf') && names.has('OpElse')) {
    const open = recoveryKey(kind, ['claim', 'owner', 'cooperative_close', 'player_a', 'outcome_a', 'payout']);
    const back = recoveryKey(kind, ['refund', 'heir']);
    const branchOps = ['OpIf', 'OpElse', 'OpCheckSig', 'OpCheckSigVerify', 'OpCheckLockTimeVerify', 'OpCheckSequenceVerify', 'OpBlake2b', 'OpEqualVerify']
      .filter((name) => names.has(name));
    if (open) {
      tools.push(tool({
        id: 'claim_path',
        label: open === 'owner' ? 'Owner spends now' : open === 'cooperative_close' ? 'Close with both keys' : open === 'player_a' ? 'Open side A' : open === 'outcome_a' ? 'Open outcome A' : open === 'payout' ? 'Pay the named output' : 'Take the claim path',
        action: open,
        outcome: 'yes',
        opcodes: branchOps,
        helper: 'The first branch. The witness selects it. This page does not.',
      }));
    }
    if (back) {
      tools.push(tool({
        id: 'refund_path',
        label: back === 'heir' ? 'Heir takes it after the lock' : 'Take the refund path',
        action: back,
        outcome: 'no',
        opcodes: branchOps,
        helper: 'The other branch. Typically the timeout or refund path.',
      }));
    }
  }
  const continuationOps = [
    'OpCheckSigVerify', 'OpTxInputCount', 'OpTxOutputCount', 'OpTxInputIndex',
    'OpTxInputAmount', 'OpTxInputSpk', 'OpTxOutputAmount', 'OpTxOutputSpk',
    'OpNumEqualVerify', 'OpSub', 'OpEqual', 'OpBoolOr',
  ].filter((name) => names.has(name));
  const refresh = recoveryKey(kind, ['refresh']);
  if (kind === 'keep' && refresh && names.has('OpTxOutputSpk')) {
    tools.push(tool({
      id: 'refresh_lock',
      label: 'Refresh this lock',
      action: refresh,
      opcodes: continuationOps,
      helper: 'The owner signs. The script accepts only one output, back into this same lock, minus the baked fee.',
    }));
  }
  const pay = recoveryKey(kind, ['pay']);
  if (kind === 'whitelist' && pay && names.has('OpTxOutputSpk')) {
    tools.push(tool({
      id: 'pay_listed',
      label: 'Pay a listed address',
      action: pay,
      opcodes: continuationOps,
      helper: 'The owner signs. The script accepts only one output, and only to an address it already lists, minus the baked fee.',
    }));
  }
  const continuation = names.has('OpTxInputSpk') && names.has('OpTxOutputSpk');
  const sign = recoveryKey(kind, ['spend']);
  const runnableHere = (ops || [])
    .filter((op) => op && !op.push && op.wiresButton && op.name)
    .map((op) => op.name);
  const wholeScript = runnableHere.some(needsWholeScript);
  if (!wholeScript && kind !== 'chess_clock' && kind !== 'tictactoe_grid' && !continuation && (names.has('OpCheckSig') || names.has('OpCheckSigVerify')) && tools.length === 0 && (sign || !kind || kind === 'undisclosed' || kind === 'singlesig')) {
    tools.push(tool({
      id: 'sign_spend',
      label: 'Review in your wallet',
      action: sign || 'spend',
      opcodes: names.has('OpCheckSig') ? ['OpCheckSig'] : ['OpCheckSigVerify'],
      helper: 'A single committed key must sign. Every opcode in the script runs as part of that spend. The page never chooses the destination.',
    }));
  }
  if (kind === 'oracle_bound' && !tools.some((t) => t.id === 'claim_path' || t.id === 'outcome_yes')) {
    tools.push(tool({
      id: 'resolver_settle',
      label: 'Pay out via resolver',
      action: 'interact',
      opcodes: names.has('OpBlake2b') ? ['OpBlake2b'] : ['OpCheckSig'],
      helper: 'Which way funds settle is selected by a committed secret reveal. Inspect the disclosed provider, relationship, hashes, and timeout path.',
    }));
  }
  if (tools.length === 0 && kind === 'silverscript' && Array.isArray(compiledEntries) && compiledEntries.length > 0) {
    for (const entry of compiledEntries) {
      const entryName = typeof entry?.name === 'string' ? entry.name.trim() : '';
      if (!entryName) continue;
      const entryOps = Array.isArray(entry.opcodes)
        ? entry.opcodes.filter((n) => typeof n === 'string' && runnableHere.includes(n))
        : [];
      tools.push(tool({
        id: `entry_${entryName}`,
        label: entryName.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim(),
        action: entryName,
        opcodes: entryOps.length ? entryOps : [...new Set(runnableHere)],
        chipOpcodes: entryOps,
        helper: 'Compiled contract entry. Your wallet reviews the arguments and transaction before signing.',
      }));
    }
  }
  if (tools.length === 0 && runnableHere.length > 0) {
    const asksProof = runnableHere.includes('OpZkPrecompile');
    tools.push(tool({
      id: 'script_witness',
      label: 'Name the witness',
      action: 'script_witness',
      opcodes: [...new Set(runnableHere)],
      chipOpcodes: [...new Set(runnableHere)],
      helper: asksProof
        ? `${SITE_SPEND_SENTENCE} ${SITE_PROOF_SENTENCE}`
        : SITE_SPEND_SENTENCE,
    }));
  }
  return tools.map((item) => ({
    ...item,
    chipOpcodes: Array.isArray(item.chipOpcodes) ? item.chipOpcodes : [...new Set(item.opcodes || [])],
    opcodes: [...new Set([...(item.opcodes || []), ...runnableHere])],
  }));
}

export const BLOCKS_BY_KIND = Object.freeze({
  hashlock: ['OpcodeActionBar', 'ReleaseCondition', 'VerifyIt', 'DisclosurePanel'],
  timelock: ['OpcodeActionBar', 'TimelockProgress', 'Countdown', 'ReleaseCondition'],
  relative_timelock: ['OpcodeActionBar', 'TimelockProgress', 'ReleaseCondition'],
  htlc: ['OpcodeActionBar', 'ReleaseCondition', 'DisclosurePanel'],
  singlesig: ['OpcodeActionBar', 'VerifyIt'],
  multisig: ['OpcodeActionBar', 'ReleaseCondition', 'DisclosurePanel'],
  channel: ['OpcodeActionBar', 'DualPathCTA', 'ReleaseCondition', 'DisclosurePanel'],
  timedecay: ['OpcodeActionBar', 'TimelockProgress', 'ReleaseCondition', 'DisclosurePanel'],
  oracle_bound: ['OpcodeActionBar', 'ReleaseCondition', 'DisclosurePanel', 'EnforcementBadge'],
  raffle_lucky: ['TicketBoard', 'OpcodeActionBar', 'StatsBand'],
  raffle_ten: ['TicketBoard', 'OpcodeActionBar', 'StatsBand'],
  deadman: ['SwitchBoard', 'OpcodeActionBar', 'DaaGuide'],
  chess_clock: ['ChessBoard', 'ChessLobby', 'ChessClaim', 'StatsBand'],
  tictactoe_grid: ['TicTacToeBoard', 'TicTacToeLobby', 'TicTacToeClaim', 'StatsBand'],
  conditional_outcome: ['OutcomeBoard', 'OpcodeActionBar', 'ReleaseCondition', 'DisclosurePanel', 'EnforcementBadge'],
  binary_oracle_select: ['OutcomeBoard', 'OpcodeActionBar', 'ReleaseCondition', 'DisclosurePanel', 'EnforcementBadge'],
  parimutuel_bid: ['OpcodeActionBar', 'ReleaseCondition', 'DisclosurePanel', 'EnforcementBadge'],
  keep: ['VerifyIt', 'DisclosurePanel', 'EnforcementBadge', 'ReleaseCondition'],
  whitelist: ['VerifyIt', 'DisclosurePanel', 'EnforcementBadge', 'ReleaseCondition'],
  winner_bound: ['OpcodeActionBar', 'EnforcementBadge', 'ReleaseCondition', 'DisclosurePanel'],
  escrow_bound: ['OpcodeActionBar', 'DualPathCTA', 'ReleaseCondition', 'DisclosurePanel'],
  undisclosed: ['OpcodeActionBar', 'VerifyIt', 'DisclosurePanel', 'EnforcementBadge'],
});

export function atlasKindFor(profile) {
  const kinds = ATLAS_CORE?.kind_roster?.kinds || [];
  const hay = [profile?.kind].filter(Boolean);
  if (profile?.kind === 'conditional_outcome') hay.push('binary_oracle_select');
  for (const kind of kinds) {
    const aliases = kindAliases(kind);
    if (hay.some((h) => aliases.includes(h) || kind.id === h)) return kind;
  }
  return null;
}

function opcodesNeededForBranch(branch) {
  const sat = `${branch?.satisfier || ''} ${branch?.condition || ''}`;
  const need = [];
  if (/blake2b|preimage/i.test(sat)) need.push('OpBlake2b');
  if (/\bIF:|OP_TRUE/i.test(sat)) need.push('OpIf');
  if (/\bELSE:|OP_FALSE/i.test(sat)) need.push('OpElse');
  if (/lock_time|lock_daa|CLTV/i.test(sat)) need.push('OpCheckLockTimeVerify');
  if (/sequence|CSV|BIP68/i.test(sat)) need.push('OpCheckSequenceVerify');
  if (/multisig/i.test(sat)) need.push('OpCheckMultiSig');
  return need;
}

function cleanConditionText(condition, profile, kindId) {
  let text = String(condition || '').trim();
  if (!text) return '';
  if (/\{[^}]*\}/.test(text)) {
    const req = profile?.params?.threshold ?? profile?.params?.reqNow;
    const total = profile?.params?.members;
    if (req != null && total != null) {
      text = text.replace(/\{required\}/g, String(req)).replace(/\{\}/g, String(total));
    }
  }
  if (/\{[^}]*\}/.test(text)) {
    if (kindId === 'multisig' || kindId === 'timedecay') {
      return 'Requires the committed threshold of signatures in key order.';
    }
    return '';
  }
  return text;
}

export function toolsFromAtlasKind(atlasKind, ops, profile = null) {
  const names = new Set(opcodeNamesPresent(ops));
  const hasScript = (ops || []).length > 0;
  const tools = [];
  for (const branch of atlasKind?.branches || []) {
    const need = opcodesNeededForBranch(branch);
    if (hasScript && need.length && !need.every((n) => names.has(n))) continue;
    if (hasScript && !need.length && !names.has('OpCheckSig') && !names.has('OpCheckMultiSig')) continue;
    const action = recoveryKey(atlasKind.id, [branch.name]);
    if (!action) continue;
    const refund = /refund|timeout|heir|else/i.test(`${branch.name} ${branch.condition}`);
    tools.push(tool({
      id: `atlas_${atlasKind.id}_${branch.name}`,
      label: humanizeKey(branch.name) || branch.name,
      action,
      outcome: refund ? 'no' : 'yes',
      opcodes: need.length ? need : (names.has('OpCheckSig') ? ['OpCheckSig'] : []),
      helper: cleanConditionText(branch.condition, profile, atlasKind?.id),
    }));
  }
  return tools;
}

export function recommendedBlocks(profile, tools, atlasKind) {
  const kind = profile?.kind || 'undisclosed';
  const ids = [
    'KindHeader',
    'OpcodeChipBar',
    'BranchList',
    'ParamList',
    ...(BLOCKS_BY_KIND[kind] || BLOCKS_BY_KIND.undisclosed),
    ...(atlasKind?.branches?.length > 1 ? ['DualPathCTA'] : []),
  ];
  const out = [];
  const seen = new Set();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      why: tools.some((t) => t.block === id)
        ? 'Required by a detected opcode'
        : 'Atlas-backed context for this lock',
    });
  }
  return out;
}

/**
 * Full kit the Studio and the public page share.
 */
export function opcodeKit(covenant) {
  const profile = covenantProfile(covenant);
  const indexed = recoveryKind(covenant?.redeem_kind);
  const toolProfile = indexed === 'binary_oracle_select'
    ? { ...profile, kind: 'conditional_outcome' }
    : profile;
  const atlasKind = atlasKindFor(toolProfile);
  const redeem = covenant?.redeem_script_hex || '';
  const ops = disassembleOpcodes(redeem);
  const compiledEntries = Array.isArray(covenant?.compiled_entries)
    ? covenant.compiled_entries
    : (Array.isArray(covenant?.entries) ? covenant.entries : null);
  const fromOps = ops.length ? toolsFromOpcodes(ops, toolProfile, { compiledEntries }) : [];
  const fromAtlas = atlasKind && ops.length ? toolsFromAtlasKind(atlasKind, ops, toolProfile) : [];
  const seen = new Set();
  const tools = [];
  for (const t of [...fromOps, ...fromAtlas]) {
    if (seen.has(t.action)) continue;
    seen.add(t.action);
    tools.push(t);
  }
  const wired = new Set(tools.flatMap((t) => t.opcodes || []));
  const present = ops.filter((op) => !op.push);
  const unwired = present.filter((op) => !wired.has(op.name));
  const coverage = {
    opcodeCount: OPCODE_ROWS.length,
    engineExecutable: OPCODE_ROWS.filter((row) => row.engine_executable === true).length,
    buttonOpcodes: BUTTON_OPCODE_NAMES.length,
    present: present.length,
    wiredButtons: tools.length,
    unwired: unwired.map((op) => op.name),
  };
  if (profile.kind === 'raffle_ten' || profile.kind === 'raffle_lucky') {
    const lucky = profile.kind === 'raffle_lucky';
    const tools = [tool({
      id: 'buy_ticket',
      label: lucky ? 'Buy 1 ticket' : 'Buy 1 ticket',
      action: 'interact',
      helper: lucky
        ? '1 KAS plus the network fee. Your wallet will ask you to Approve.'
        : '10 KAS plus the network fee. Your wallet will ask you to Approve.',
      opcodes: ['OpTxOutputAmount', 'OpTxOutputSpk'],
    })];
    return {
      profile,
      atlasKind,
      opcodes: ops,
      names: opcodeNamesPresent(ops),
      tools,
      coverage: { ...coverage, wiredButtons: tools.length },
      recommendedBlocks: recommendedBlocks(profile, tools, atlasKind),
      hasScript: ops.length > 0,
      emptyReason: '',
    };
  }
  return {
    profile,
    atlasKind,
    opcodes: ops,
    names: opcodeNamesPresent(ops),
    tools,
    coverage,
    recommendedBlocks: recommendedBlocks(profile, tools, atlasKind),
    hasScript: ops.length > 0,
    emptyReason: ops.length
      ? ''
      : (profile?.confidence === 'none'
        ? 'No redeem script is on record, so no spend tool can be derived from opcodes.'
        : 'The redeem script could not be walked, so no opcode-driven tool is offered.'),
  };
}
