// One map from compiling Build opcodes to the Studio website tools those
// bytes can honestly drive. Build and Studio share this file so a compile
// and a published page never disagree about what the redeem can do.

import { compilingOpcodeButtons, opcodeGroupLabel } from './buildOpcodeButtons.js';
import { opcodeKit } from './studioOpcodeKit.js';
import { puckHasSpendControls } from './covenantOrigin.js';
import { validateStudioBindings } from './studioBindings.js';

let buttonIndex = null;

function compilingIndex() {
  if (!buttonIndex) {
    buttonIndex = new Map(compilingOpcodeButtons().map((button) => [button.name, button]));
  }
  return buttonIndex;
}

export function compilingRuleForOpcode(name) {
  return compilingIndex().get(name) || null;
}

/** Every spendable redeem gets OpcodeActionBar on the published canvas. */
export function ensureSpendControls(data, kit) {
  const content = Array.isArray(data?.content) ? [...data.content] : [];
  const root = data?.root && typeof data.root === 'object' ? data.root : { props: {} };
  const next = { ...data, content, root };
  if (!(kit?.tools || []).length) return next;
  if (puckHasSpendControls(next)) return next;
  content.unshift({
    type: 'OpcodeActionBar',
    props: {
      id: 'OpcodeActionBar-host',
      heading: 'What this lock can do',
      emptyText: 'No spend button is offered because no supporting opcode was found on the redeem script.',
    },
  });
  return { ...next, content };
}

export function websitePreviewFromScript(scriptHex, kind = '') {
  const hex = String(scriptHex || '').trim();
  if (!hex) {
    return {
      ok: false,
      reason: 'Compile a script first. Studio tools come from the redeem bytes, not from the editor text.',
      opcodes: [],
      tools: [],
      blocks: [],
      kit: null,
    };
  }
  const kit = opcodeKit({
    redeem_script_hex: hex,
    covenant_type: kind,
  });
  const named = (kit.opcodes || []).filter((op) => op && !op.push);
  return {
    ok: true,
    reason: '',
    kit,
    opcodes: named.map((op) => {
      const rule = compilingRuleForOpcode(op.name);
      return {
        name: op.name,
        known: op.known === true,
        group: opcodeGroupLabel(op.name) || 'In this script',
        ruleId: rule?.fn?.id || '',
        ruleLabel: rule?.fn?.label || '',
      };
    }),
    tools: kit.tools || [],
    blocks: kit.recommendedBlocks || [],
  };
}

export function websitePreviewFromCompile(result) {
  return websitePreviewFromScript(
    result?.script_hex || result?.scriptHex || '',
    result?.kind || result?.covenant_type || '',
  );
}

export function missingLockBlocks(data, kit) {
  const present = new Set((data?.content || []).map((row) => row?.type).filter(Boolean));
  return (kit?.recommendedBlocks || []).filter((row) => row?.id && !present.has(row.id));
}

export function studioQuality({ data, live, projection, kit, detailsComplete } = {}) {
  const bindings = validateStudioBindings(data || {}, live || {}, projection || {});
  const issues = [];
  if (detailsComplete === false) {
    issues.push({
      id: 'details',
      severity: 'needed',
      title: 'Name this page',
      detail: 'Visitors need a name and a description before this page is live.',
    });
  }
  for (const row of bindings.stale || []) {
    issues.push({
      id: `bind-${row.token}`,
      severity: 'needed',
      title: `{{${row.token}}} has no live value`,
      detail: row.reason,
    });
  }
  for (const row of bindings.authored || []) {
    issues.push({
      id: `copy-${row.path || 'authored'}`,
      severity: 'needed',
      title: 'Creator copy disagrees with live status',
      detail: row.reason,
    });
  }
  if ((kit?.tools || []).length > 0 && !puckHasSpendControls(data)) {
    issues.push({
      id: 'spend',
      severity: 'needed',
      title: 'Add the wallet request',
      detail: 'This redeem script can be spent. Place the Wallet request tool so a visitor can read the wallet request. The page itself does not sign or send.',
    });
  }
  // A tools-only page: no kind asks for a stamped board. The Wallet request tool
  // above is the one action; everything else is the creator's own layout.
  const needed = issues.filter((row) => row.severity === 'needed');
  const helpful = issues.filter((row) => row.severity === 'helpful');
  const nameOk = detailsComplete !== false;
  const liveOk = !(bindings.stale || []).length && !(bindings.authored || []).length;
  const spendOk = (kit?.tools || []).length === 0 || puckHasSpendControls(data);
  const publishLines = [
    {
      id: 'name',
      ok: nameOk,
      title: 'Name and sentence',
      detail: nameOk ? 'Visitors can read what this page is.' : 'Write a name and one sentence before publish.',
    },
    {
      id: 'live',
      ok: liveOk,
      title: 'Live values stay on this covenant',
      detail: liveOk ? 'Tokens still resolve from this lock.' : 'A token or a line disagrees with this covenant.',
    },
    {
      id: 'spend',
      ok: spendOk,
      title: 'Spend control is on the host page',
      detail: spendOk ? 'The wallet opens from this page, not from the code iframe.' : 'Put the spend button on the host page. The code iframe cannot open the wallet.',
    },
  ];
  return {
    ok: needed.length === 0,
    needed,
    helpful,
    issues,
    bindings,
    publishLines,
  };
}
