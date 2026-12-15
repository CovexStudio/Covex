// Patterns for the Kaspa script lane. Each source is opcode names and pushes
// that resolveKaspaScript already accepts. Appending one does not call
// silverc, does not fund the address, and does not build a proof.
// A SilverScript buffer is replaced, because these bytes are not that language.
// A redeem that is already even hex stays even hex.

import { isRawRedeemHex, resolveKaspaScript } from './opcodeScript.js';

export const SCRIPT_LOGIC = Object.freeze([
  {
    id: 'true',
    label: 'True',
    detail: 'The redeem is true. An empty satisfier is enough for the engine check.',
    source: 'OP_TRUE',
  },
  {
    id: 'equal',
    label: 'Equal',
    detail: 'The two top values must match.',
    source: 'OP_EQUAL',
  },
  {
    id: 'verify',
    label: 'Verify',
    detail: 'The top value must be true, or the spend fails.',
    source: 'OP_VERIFY',
  },
  {
    id: 'ifelse',
    label: 'If / else',
    detail: 'The satisfier chooses the branch. One side is true and the other is false.',
    source: 'OP_IF\nOP_TRUE\nOP_ELSE\nOP_FALSE\nOP_ENDIF',
  },
  {
    id: 'signature',
    label: 'Signature',
    detail: 'A signature check. Push the 32-byte key before this opcode. This button does not invent a key.',
    source: 'OP_CHECKSIG',
  },
  {
    id: 'hash',
    label: 'Hash match',
    detail: 'Hash the top value, then compare it with the next value.',
    source: 'OP_BLAKE2B\nOP_EQUAL',
  },
  {
    id: 'time',
    label: 'After a time',
    detail: 'Kaspa takes the lock time off the stack. It does not leave that value behind.',
    source: 'OP_CHECKLOCKTIMEVERIFY',
  },
  {
    id: 'age',
    label: 'After an age',
    detail: 'Kaspa takes the sequence off the stack. It does not leave that value behind.',
    source: 'OP_CHECKSEQUENCEVERIFY',
  },
  {
    id: 'join',
    label: 'Join bytes',
    detail: 'Join the two top values, then hash them.',
    source: 'OP_CAT\nOP_BLAKE2B',
  },
  {
    id: 'sequencing',
    label: 'Sequencing',
    detail: 'Commit to the chain-block sequence. Run a satisfier before you trust the bytes. This page does not fund the address.',
    source: 'OpChainblockSeqCommit',
  },
  {
    id: 'push32',
    label: 'Push 32 bytes',
    detail: 'Pushes 32 zero bytes. Replace them with the hash or key this script should demand.',
    source: `0x${'00'.repeat(32)}`,
  },
  {
    id: 'this-amount',
    label: 'This input amount',
    detail: 'Pushes this input index, then the amount locked in that input.',
    source: 'OP_TXINPUTINDEX\nOP_TXINPUTAMOUNT',
  },
  {
    id: 'output-script',
    label: 'Output 0 script',
    detail: 'Pushes 0, then the locking script of output 0. The index is in the script.',
    source: '0\nOP_TXOUTPUTSPK',
  },
]);

export function appendScriptLogic(code, source) {
  const text = String(code || '');
  const trimmed = text.trim();
  const pattern = String(source || '');
  if (!trimmed) return pattern;
  if (/pragma\s+silverscript\b|^\s*contract\s+\w+/m.test(trimmed)) return pattern;
  if (isRawRedeemHex(trimmed)) {
    const base = resolveKaspaScript(trimmed);
    const extra = resolveKaspaScript(pattern);
    if (base.ok && extra.ok) return base.hex + extra.hex;
  }
  return `${text.replace(/\s+$/, '')}\n${pattern}`;
}
