// Logic families for the Studio board. A family is a reading order, not a spend.
// A control opens the wallet only when the caller marks that opcode as a spend.

import { opcodeChipControl } from './opcodeSpend.js';
import { pageSpendClosedReason } from './pageSpend.js';

const ORDER = Object.freeze([
  'sign',
  'time',
  'hash',
  'amount',
  'inspect',
  'covenant',
  'flow',
  'math',
  'stack',
  'const',
  'data',
  'script',
]);

/** Which band an opcode name belongs on. Pushes stay in Data. */
export function logicFamily(name) {
  const n = String(name || '');
  if (/^Push\(/.test(n) || /^OpData\d+$/.test(n)) return { id: 'data', label: 'Data pushes' };
  if (/CheckSig|CheckMultiSig/.test(n)) return { id: 'sign', label: 'Signatures' };
  if (/LockTime|Sequence/.test(n)) return { id: 'time', label: 'Time' };
  if (/Blake|SHA256|SHA1|Hash256|Hash160|Ripemd|Zk/.test(n)) return { id: 'hash', label: 'Hashes and proofs' };
  if (/Amount|OutputCount|InputCount|TxVersion|Spk/.test(n)) return { id: 'amount', label: 'Amounts and outputs' };
  if (/Covenant|OpCov/.test(n)) return { id: 'covenant', label: 'Covenant state' };
  if (/^(OpTx|OpOutpoint)/.test(n) || /Auth|Authoriz|SeqCommit/.test(n)) return { id: 'inspect', label: 'This transaction' };
  if (/^Op(If|NotIf|Else|EndIf|Verify|Return|Ver|Nop\d*)$/.test(n)) return { id: 'flow', label: 'Flow' };
  if (/^Op(False|True|0|1Negate|Reserved\d*|\d+)$/.test(n)) return { id: 'const', label: 'Constants' };
  if (/Add|Sub$|Mul|Div|Mod|Negate|Num|Bool|Within|Greater|Less|Equal|Min|Max|Abs|Invert|And$|Or$|Xor|Not$/.test(n)) {
    return { id: 'math', label: 'Numbers and bits' };
  }
  if (/Dup|Drop|Nip|Over|Pick|Roll|Swap|Rot|Tuck|Size|Cat|Split|Substr|SubStr|Left|Right|Depth|Alt|Num2Bin|Bin2Num|Push|Separator|Invert/.test(n)) {
    return { id: 'stack', label: 'Stack and bytes' };
  }
  return { id: 'script', label: 'In this script' };
}

export function groupLogicItems(items) {
  const map = new Map();
  for (const item of items || []) {
    if (!item?.name) continue;
    const family = item.family || logicFamily(item.name);
    if (!map.has(family.id)) map.set(family.id, { id: family.id, label: family.label, items: [] });
    map.get(family.id).items.push(item);
  }
  return ORDER.filter((id) => map.has(id)).map((id) => map.get(id));
}

/** One card per opcode in this redeem script. Pushes stay off the public board unless asked. */
export function opcodeBoardItems(ops, tools, clickFor, { pushes = false } = {}) {
  const items = [];
  (ops || []).forEach((op, index) => {
    if (!op?.name) return;
    if (op.push) {
      if (!pushes) return;
      items.push({
        key: `${op.name}-${index}`,
        name: op.name,
        mode: 'quiet',
        detail: 'Payload. This does not move the coin.',
        family: { id: 'data', label: 'Data on the script' },
      });
      return;
    }
    const intent = opcodeChipControl(op, tools);
    const witness = intent?.action === 'script_witness';
    const closed = intent && !witness ? pageSpendClosedReason(intent.toolId) : '';
    const spend = Boolean(intent) && !witness && !closed;
    items.push({
      key: `${op.name}-${index}`,
      name: op.name,
      mode: spend ? 'spend' : 'quiet',
      action: spend ? intent.action : '',
      toolId: spend ? intent.toolId : '',
      detail: spend
        ? 'Opens your wallet'
        : (closed || 'On the script. This does not move the coin.'),
      onClick: spend && typeof clickFor === 'function' ? clickFor(intent) : undefined,
    });
  });
  return groupLogicItems(items);
}

/** Catalog placement. Placing a name does not create a spend the script does not have. */
export function catalogBoardItems(names, onPlace) {
  return groupLogicItems((names || []).map((name) => ({
    key: name,
    name,
    mode: 'place',
    detail: 'Place on this page',
    onClick: () => onPlace?.(name),
  })));
}
