import { SPEND_OPCODES } from './covenantOpcodes.js';
// A button is one covenant spend. An opcode chip becomes that button only when
// exactly one derived tool names the opcode. Shared opcodes stay labels.

import { recoveryKind } from './recoveryIntent.js';
import { STUDIO_SPEND_BLOCKS } from './covenantOrigin.js';

const BRANCH_ALIAS = Object.freeze({
  cooperative_close: 'close',
  reveala: 'reveal_a',
  revealb: 'reveal_b',
  outcome_a: 'reveal_a',
  outcome_b: 'reveal_b',
});

const KIND_BRANCHES = Object.freeze({
  htlc: Object.freeze(['claim', 'refund']),
  channel: Object.freeze(['close', 'refund']),
  deadman: Object.freeze(['owner', 'heir']),
  binary_oracle_select: Object.freeze(['reveal_a', 'reveal_b', 'refund']),
  parimutuel_bid: Object.freeze(['refund']),
  timedecay: Object.freeze(['now', 'after']),
});

/** prepare-spend branch for a published-site button. Empty when the lock has one default arm. */
export function prepareSpendBranch(kind, action) {
  const base = recoveryKind(kind);
  let asked = String(action || '').trim().toLowerCase();
  asked = BRANCH_ALIAS[asked] || asked;
  if (base === 'deadman' && asked === 'refund') asked = 'heir';
  if (base === 'deadman' && (asked === 'claim' || asked === 'spend' || asked === 'owner')) asked = 'owner';
  if (base === 'htlc' && (asked === 'spend' || asked === 'reveal')) asked = 'claim';
  if (base === 'hashlock' && (asked === 'spend' || asked === 'reveal')) asked = undefined;
  if (asked === 'spend') asked = '';
  const opts = KIND_BRANCHES[base];
  if (!opts) return asked || undefined;
  if (asked && opts.includes(asked)) return asked;
  return undefined;
}

export function spendNeedsPreimage(kind, branch) {
  const base = recoveryKind(kind);
  const b = String(branch || '').toLowerCase();
  if (base === 'hashlock') return true;
  if (base === 'htlc') return b !== 'refund';
  if (base === 'binary_oracle_select') return b === 'reveal_a' || b === 'reveal_b';
  return false;
}

export function opcodeSpendClick(tool) {
  if (!tool || typeof tool.action !== 'string' || tool.action.length === 0) return null;
  const action = tool.action === 'outcome'
    ? (tool.outcome === 'no' ? 'refund' : 'claim')
    : tool.action;
  return {
    action,
    outcome: tool.outcome ?? null,
    toolId: tool.id || action,
  };
}

/** Opcode names a spend tool actually runs. Shared bytes stay on every tool that names them. */
export function opcodeNamesForTool(tool) {
  return [...new Set((Array.isArray(tool?.opcodes) ? tool.opcodes : [])
    .filter((name) => typeof name === 'string' && name.length > 0))];
}

/** One host-page block for an opcode in this script.
 * A spend opcode with one path opens Covex Wallet on that path. A spend opcode
 * with several paths uses the path the creator picked (chosen), saved on the block.
 * Every other opcode is a plain label, never a button. */
export function opcodeButtonDraft(op, tools, chosen = '') {
  const name = String(op?.name || '').trim();
  if (!name) return null;
  let intent = !op?.push && op?.wiresButton === true ? opcodeChipControl(op, tools) : null;
  if (!intent && !op?.push && chosen) {
    const paths = SPEND_OPCODES.includes(name) ? opcodeChipPaths(op, tools) : [];
    const hit = paths.length > 1 ? paths.find((t) => (t.id || t.action) === chosen) : null;
    intent = hit ? opcodeSpendClick(hit) : null;
  }
  const witness = intent?.action === 'script_witness';
  return {
    type: 'ShineCTA',
    props: {
      label: name,
      opcode: name,
      honest: intent && !witness ? 'auto' : 'label',
      spendPath: intent && !witness ? (intent.toolId || '') : '',
      action: witness ? 'script_witness' : (intent ? 'spend' : 'interact'),
      outcome: intent?.outcome || 'yes',
      helper: witness
        ? 'This opcode runs with the rest of the script. The lock action names one witness for all of them. This button does not move the coin.'
        : intent
          ? 'Your wallet opens on this click. Kaspa, not this page, moves the coins.'
          : 'This opcode is on the script. This button does not move the coin.',
    },
  };
}

/** Right-column copy for the block a creator has selected.
 * Who signs, what the wallet will be asked, and that the page cannot move the coin. */
export function buttonActionBrief(block, context = {}) {
  const address = String(context.address || '').trim();
  const who = address
    ? `The wallet that can satisfy this script signs. The lock address is ${address}.`
    : 'The wallet that can satisfy this script signs. This page does not pick a different key.';
  const title = 'What this button does';
  if (!block || typeof block.type !== 'string' || block.type.length === 0) {
    return {
      title,
      lines: [
        'Select a button to read who signs and what the wallet will be asked.',
        who,
        'This page cannot move the coin. Kaspa moves it when the script accepts the signature.',
      ],
    };
  }
  const props = block.props || {};
  if (block.type === 'ShineCTA' && (props.honest === 'show' || props.honest === 'label')) {
    const name = props.opcode || props.label || 'This opcode';
    return {
      title,
      lines: [
        `${name} is on the script. This button does not open a spend.`,
        who,
        'The wallet will not be asked to move the coin. This page cannot move it either.',
      ],
    };
  }
  if (block.type === 'ShineCTA' || STUDIO_SPEND_BLOCKS.includes(block.type)) {
    const name = props.opcode || props.label || 'This control';
    return {
      title,
      lines: [
        `${name} opens your wallet on the same click.`,
        who,
        'The wallet will be asked to spend this lock. This page cannot move the coin itself.',
      ],
    };
  }
  return {
    title,
    lines: [
      'This block is page content. It does not spend.',
      'A spend stays on a button on this page. The code frame cannot open the wallet.',
      'This page cannot move the coin.',
    ],
  };
}

/** Spend tools that name this opcode. */
export function opcodeChipPaths(op, tools) {
  if (!op || op.push || typeof op.name !== 'string' || op.name.length === 0) return [];
  return (Array.isArray(tools) ? tools : []).filter((tool) => {
    const list = Array.isArray(tool?.chipOpcodes) ? tool.chipOpcodes : tool?.opcodes;
    return Array.isArray(list) && list.includes(op.name);
  });
}

export function opcodeChipControl(op, tools) {
  if (!op || op.push || op.wiresButton !== true || typeof op.name !== 'string' || op.name.length === 0) {
    return null;
  }
  const matches = (Array.isArray(tools) ? tools : []).filter((tool) => {
    const list = Array.isArray(tool?.chipOpcodes) ? tool.chipOpcodes : tool?.opcodes;
    return Array.isArray(list) && list.includes(op.name);
  });
  if (matches.length !== 1) return null;
  return opcodeSpendClick(matches[0]);
}

const BOARD_INTERACT_KINDS = new Set(['raffle_lucky', 'raffle_ten', 'deadman']);

/** Interact CoverStage/StakeCTA buttons become the first recovery tool when the kit is live. */
export function resolveLiveCta(action, outcome, live) {
  const asked = String(action || '');
  const kind = live?.opcodeKit?.profile?.kind || live?.profile?.kind || '';
  if (BOARD_INTERACT_KINDS.has(kind) || asked !== 'interact') {
    return { action: asked, outcome };
  }
  const tool = Array.isArray(live?.opcodeKit?.tools) ? live.opcodeKit.tools[0] : null;
  const intent = opcodeSpendClick(tool);
  if (!intent) return { action: asked, outcome };
  return { action: intent.action, outcome: intent.outcome ?? outcome };
}
