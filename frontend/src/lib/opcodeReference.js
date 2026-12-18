// Plain reference text for the Opcodes page: one stack effect and one sentence per
// opcode Kaspa names. Written against rusty-kaspa crypto/txscript/src/opcodes/mod.rs
// (v2.1.0, 2026-12-18), the same engine the pinned covenant atlas was checked
// against. Stack effects read left to right, the top of the stack is on the right.
// Nothing here adds an opcode: the page lists only the 256 rows of the atlas table.

export const OPCODE_CATEGORIES = Object.freeze([
  { id: 'constants', label: 'Constants', note: 'Push a fixed number in one byte.' },
  { id: 'pushes', label: 'Data pushes', note: 'Push the bytes that follow the opcode. OpData1 to OpData75 carry their length in the opcode byte.' },
  { id: 'flow', label: 'Flow control', note: 'Branches, checks that stop the script, and early exits.' },
  { id: 'stack', label: 'Stack', note: 'Move, copy and drop items on the main and alt stack.' },
  { id: 'bytes', label: 'Bytes', note: 'Join, cut and measure byte strings, and convert numbers to fixed width bytes.' },
  { id: 'bitwise', label: 'Bitwise and equality', note: 'Byte by byte logic and exact equality.' },
  { id: 'arithmetic', label: 'Arithmetic', note: 'Signed integer math and comparisons. Results are numbers.' },
  { id: 'crypto', label: 'Hashes and signatures', note: 'BLAKE2b, BLAKE3, SHA-256, Schnorr and ECDSA checks, and the ZK precompile.' },
  { id: 'time', label: 'Time locks', note: 'Absolute DAA or timestamp locks and relative DAA locks.' },
  { id: 'tx', label: 'Transaction introspection', note: 'Read the spending transaction: inputs, outputs, amounts, scripts and payload (KIP-10 and KIP-17).' },
  { id: 'covenant', label: 'Covenants', note: 'KIP-20 covenant ids, authorized outputs and chain block commitments.' },
  { id: 'rejected', label: 'Rejected bytes', note: 'Kaspa names these bytes and refuses to run them.' },
]);

export function opcodeCategory(byte, klass) {
  if (klass === 'reserved-unknown' || klass === 'always-illegal' || klass === 'disabled') return 'rejected';
  if (byte === 0x00 || byte === 0x4f || (byte >= 0x51 && byte <= 0x60)) return 'constants';
  if (byte >= 0x01 && byte <= 0x4e) return 'pushes';
  if (byte === 0x50) return 'rejected';
  if (byte >= 0x61 && byte <= 0x6a) return 'flow';
  if (byte >= 0x6b && byte <= 0x7d) return 'stack';
  if (byte >= 0x7e && byte <= 0x82) return 'bytes';
  if (byte === 0xcd || byte === 0xce) return 'bytes';
  if (byte >= 0x83 && byte <= 0x8a) return byte >= 0x89 ? 'rejected' : 'bitwise';
  if (byte >= 0x8b && byte <= 0xa5) return 'arithmetic';
  if ((byte >= 0xa6 && byte <= 0xaf) || (byte >= 0xd7 && byte <= 0xda)) return 'crypto';
  if (byte === 0xb0 || byte === 0xb1) return 'time';
  if (byte >= 0xb2 && byte <= 0xc9) return 'tx';
  if (byte >= 0xcb && byte <= 0xd6) return 'covenant';
  return 'rejected';
}

// Bytes the engine names and runs through, but whose body returns an error when it
// actually executes (OpcodeReserved or EarlyReturn in rusty-kaspa). Inside a branch that is not taken
// they are skipped.
export const FAILS_WHEN_RUN = Object.freeze(new Set(['OpReserved', 'OpVer', 'OpReserved1', 'OpReserved2', 'OpReturn']));

const R = (stack, text) => Object.freeze({ stack, text });

export const OPCODE_REFERENCE = Object.freeze({
  OpFalse: R('→ 0', 'Pushes an empty item, which reads as zero and as false.'),
  Op1Negate: R('→ -1', 'Pushes the number -1.'),
  OpTrue: R('→ 1', 'Pushes the number 1, which reads as true.'),
  OpPushData1: R('→ data', 'The next byte is a length up to 255, then that many bytes are pushed.'),
  OpPushData2: R('→ data', 'The next two bytes are a little endian length, then that many bytes are pushed.'),
  OpPushData4: R('→ data', 'The next four bytes are a little endian length, then that many bytes are pushed.'),
  OpReserved: R('fails', 'Reserved. The script fails if this byte runs. It is skipped inside a branch that is not taken.'),
  OpNop: R('no change', 'Does nothing.'),
  OpVer: R('fails', 'Reserved. The script fails if this byte runs. It is skipped inside a branch that is not taken.'),
  OpIf: R('cond →', 'Pops a condition and runs the next block only if it is true. Closed by OpElse or OpEndIf.'),
  OpNotIf: R('cond →', 'Pops a condition and runs the next block only if it is false.'),
  OpVerIf: R('fails', 'Always illegal. A script that contains it fails even in a branch that is not taken.'),
  OpVerNotIf: R('fails', 'Always illegal. A script that contains it fails even in a branch that is not taken.'),
  OpElse: R('no change', 'Switches to the other block of the current OpIf or OpNotIf.'),
  OpEndIf: R('no change', 'Closes the current OpIf or OpNotIf block.'),
  OpVerify: R('x →', 'Pops the top item and fails the script unless it is true.'),
  OpReturn: R('fails', 'Ends the script at once as failed. Used to mark an output that can never be spent.'),
  OpToAltStack: R('x →', 'Moves the top item to the alt stack.'),
  OpFromAltStack: R('→ x', 'Moves the top item of the alt stack back to the main stack.'),
  Op2Drop: R('a b →', 'Drops the top two items.'),
  Op2Dup: R('a b → a b a b', 'Copies the top two items.'),
  Op3Dup: R('a b c → a b c a b c', 'Copies the top three items.'),
  Op2Over: R('a b c d → a b c d a b', 'Copies the pair below the top pair to the top.'),
  Op2Rot: R('a b c d e f → c d e f a b', 'Moves the fifth and sixth items to the top.'),
  Op2Swap: R('a b c d → c d a b', 'Swaps the top two pairs.'),
  OpIfDup: R('x → x (x)', 'Copies the top item only if it is not zero.'),
  OpDepth: R('→ n', 'Pushes the number of items on the stack.'),
  OpDrop: R('x →', 'Drops the top item.'),
  OpDup: R('x → x x', 'Copies the top item.'),
  OpNip: R('a b → b', 'Drops the second item.'),
  OpOver: R('a b → a b a', 'Copies the second item to the top.'),
  OpPick: R('xn … x0 n → xn … x0 xn', 'Copies the item n places down to the top.'),
  OpRoll: R('xn … x0 n → … x0 xn', 'Moves the item n places down to the top.'),
  OpRot: R('a b c → b c a', 'Moves the third item to the top.'),
  OpSwap: R('a b → b a', 'Swaps the top two items.'),
  OpTuck: R('a b → b a b', 'Copies the top item below the second item.'),
  OpCat: R('a b → ab', 'Joins two byte strings into one.'),
  OpSubstr: R('data start end → part', 'Keeps the bytes of data from start up to, not including, end.'),
  OpLeft: R('fails', 'Disabled. A script that contains it fails, even in a branch that is not taken.'),
  OpRight: R('fails', 'Disabled. A script that contains it fails, even in a branch that is not taken.'),
  OpSize: R('x → x n', 'Pushes the byte length of the top item and keeps the item.'),
  OpInvert: R('x → ~x', 'Flips every bit of the top item.'),
  OpAnd: R('a b → a&b', 'Bitwise AND of two byte strings of equal length.'),
  OpOr: R('a b → a|b', 'Bitwise OR of two byte strings of equal length.'),
  OpXor: R('a b → a^b', 'Bitwise XOR of two byte strings of equal length.'),
  OpEqual: R('a b → bool', 'Pushes true if the two items are the same bytes.'),
  OpEqualVerify: R('a b →', 'OpEqual then OpVerify. Fails unless the two items are the same bytes.'),
  OpReserved1: R('fails', 'Reserved. The script fails if this byte runs. It is skipped inside a branch that is not taken.'),
  OpReserved2: R('fails', 'Reserved. The script fails if this byte runs. It is skipped inside a branch that is not taken.'),
  Op1Add: R('n → n+1', 'Adds 1.'),
  Op1Sub: R('n → n-1', 'Subtracts 1.'),
  Op2Mul: R('fails', 'Disabled. A script that contains it fails, even in a branch that is not taken.'),
  Op2Div: R('fails', 'Disabled. A script that contains it fails, even in a branch that is not taken.'),
  OpNegate: R('n → -n', 'Flips the sign.'),
  OpAbs: R('n → |n|', 'Absolute value.'),
  OpNot: R('n → !n', 'Pushes 1 if the number is 0, otherwise 0.'),
  Op0NotEqual: R('n → bool', 'Pushes 0 if the number is 0, otherwise 1.'),
  OpAdd: R('a b → a+b', 'Adds two numbers.'),
  OpSub: R('a b → a-b', 'Subtracts the top number from the one below it.'),
  OpMul: R('a b → a*b', 'Multiplies two numbers.'),
  OpDiv: R('a b → a/b', 'Integer division. Fails on division by zero.'),
  OpMod: R('a b → a%b', 'Remainder of the division. Fails on division by zero.'),
  OpLShift: R('fails', 'Disabled. A script that contains it fails, even in a branch that is not taken.'),
  OpRShift: R('fails', 'Disabled. A script that contains it fails, even in a branch that is not taken.'),
  OpBoolAnd: R('a b → bool', 'Pushes 1 if both numbers are not zero.'),
  OpBoolOr: R('a b → bool', 'Pushes 1 if either number is not zero.'),
  OpNumEqual: R('a b → bool', 'Pushes 1 if the two numbers are equal.'),
  OpNumEqualVerify: R('a b →', 'OpNumEqual then OpVerify.'),
  OpNumNotEqual: R('a b → bool', 'Pushes 1 if the two numbers differ.'),
  OpLessThan: R('a b → a<b', 'Pushes 1 if a is less than b.'),
  OpGreaterThan: R('a b → a>b', 'Pushes 1 if a is greater than b.'),
  OpLessThanOrEqual: R('a b → a<=b', 'Pushes 1 if a is less than or equal to b.'),
  OpGreaterThanOrEqual: R('a b → a>=b', 'Pushes 1 if a is greater than or equal to b.'),
  OpMin: R('a b → min', 'Keeps the smaller number.'),
  OpMax: R('a b → max', 'Keeps the larger number.'),
  OpWithin: R('x low high → bool', 'Pushes 1 if low <= x and x < high.'),
  OpZkPrecompile: R('proof … tag → true', 'Reads a precompile tag, verifies the zero knowledge proof below it and pushes true. Any failed check fails the script (KIP-16).'),
  OpBlake2bWithKey: R('data key → hash', 'Keyed BLAKE2b with a 32 byte result. The key is at most 64 bytes.'),
  OpSHA256: R('x → hash', 'SHA-256 of the top item.'),
  OpCheckMultiSigECDSA: R('sigs m keys n → bool', 'Like OpCheckMultiSig, with ECDSA signatures and keys.'),
  OpBlake2b: R('x → hash', 'BLAKE2b with a 32 byte result. The hash Kaspa uses for script hashes.'),
  OpCheckSigECDSA: R('sig key → bool', 'Checks an ECDSA signature over the spending transaction. The last signature byte is the sighash type.'),
  OpCheckSig: R('sig key → bool', 'Checks a Schnorr signature over the spending transaction. The last signature byte is the sighash type. An empty signature pushes false.'),
  OpCheckSigVerify: R('sig key →', 'OpCheckSig then OpVerify.'),
  OpCheckMultiSig: R('sigs m keys n → bool', 'Checks that m signatures match m of the n keys, in key order. Kaspa takes no extra dummy item.'),
  OpCheckMultiSigVerify: R('sigs m keys n →', 'OpCheckMultiSig then OpVerify.'),
  OpCheckLockTimeVerify: R('lock →', 'Compares a little-endian lock value with transaction lock time. Both must be DAA scores or both timestamps. The input must be nonfinal.'),
  OpCheckSequenceVerify: R('age →', 'Compares the required relative DAA delay with the input sequence. The high disable bit on the operand skips this check. Transaction validation enforces actual maturity.'),
  OpTxVersion: R('→ n', 'Pushes the transaction version.'),
  OpTxInputCount: R('→ n', 'Pushes the number of inputs.'),
  OpTxOutputCount: R('→ n', 'Pushes the number of outputs.'),
  OpTxLockTime: R('→ n', 'Pushes the transaction lock time.'),
  OpTxSubnetId: R('→ id', 'Pushes the 20 byte subnetwork id.'),
  OpTxGas: R('→ n', 'Pushes the transaction gas field.'),
  OpTxPayloadSubstr: R('start end → bytes', 'Reads the transaction payload from start through end minus one. Both bounds must be in range.'),
  OpTxInputIndex: R('→ i', 'Pushes the index of the input this script is checking.'),
  OpOutpointTxId: R('i → txid', 'Pushes the 32 byte transaction id that input i spends from.'),
  OpOutpointIndex: R('i → n', 'Pushes the output index that input i spends.'),
  OpTxInputScriptSigSubstr: R('i start end → bytes', 'Pushes a slice of the signature script of input i.'),
  OpTxInputSeq: R('i → seq', 'Pushes the sequence of input i as 8 little endian bytes.'),
  OpTxInputAmount: R('i → sompi', 'Pushes the amount of the coin input i spends, in sompi.'),
  OpTxInputSpk: R('i → spk', 'Pushes the script public key (version and script) of the coin input i spends.'),
  OpTxInputDaaScore: R('i → score', 'Pushes the DAA score of the block that created the coin input i spends.'),
  OpTxInputIsCoinbase: R('i → bool', 'Pushes 1 if input i spends a coinbase output.'),
  OpTxOutputAmount: R('o → sompi', 'Pushes the amount of output o, in sompi.'),
  OpTxOutputSpk: R('o → spk', 'Pushes the script public key of output o. This is how a covenant pins where coins may go.'),
  OpTxPayloadLen: R('→ n', 'Pushes the payload length in bytes.'),
  OpTxInputSpkLen: R('i → n', 'Pushes the script public key length of the coin input i spends.'),
  OpTxInputSpkSubstr: R('i start end → bytes', 'Pushes a slice of the script public key of the coin input i spends.'),
  OpTxOutputSpkLen: R('o → n', 'Pushes the script public key length of output o.'),
  OpTxOutputSpkSubstr: R('o start end → bytes', 'Pushes a slice of the script public key of output o.'),
  OpTxInputScriptSigLen: R('i → n', 'Pushes the signature script length of input i.'),
  OpAuthOutputCount: R('i → n', 'Pushes how many outputs input i authorizes as covenant outputs.'),
  OpAuthOutputIdx: R('i k → o', 'Pushes the output index of the k-th output that input i authorizes.'),
  OpNum2Bin: R('n size → bytes', 'Writes a number as exactly size bytes, at most 8.'),
  OpBin2Num: R('bytes → n', 'Reads bytes as a number and pushes it in minimal form.'),
  OpInputCovenantId: R('i → id', 'Pushes the 32 byte covenant id of the coin input i spends, or zeros when it has none.'),
  OpCovInputCount: R('id → n', 'Pushes how many inputs carry this covenant id.'),
  OpCovInputIdx: R('id k → i', 'Pushes the input index of the k-th input with this covenant id.'),
  OpCovOutputCount: R('id → n', 'Pushes how many outputs carry this covenant id.'),
  OpCovOutputIdx: R('id k → o', 'Pushes the output index of the k-th output with this covenant id.'),
  OpChainblockSeqCommit: R('block → commit', 'Pushes the sequencing commitment of a selected chain block that is still within reach. Fails for a pruned or unselected block.'),
  OpOutputCovenantId: R('o → id', 'Pushes the covenant id output o carries, or zeros when it has none.'),
  OpOutputAuthorizingInput: R('o → i', 'Pushes the input that authorizes covenant output o, or -1.'),
  OpCheckSigFromStack: R('sig msg key → bool', 'Checks a Schnorr signature over a 32-byte message hash from the stack. Supply the signature without a sighash suffix.'),
  OpCheckSigFromStackECDSA: R('sig msg key → bool', 'Checks a compact ECDSA signature over a 32-byte stack hash. Supply the signature without a sighash suffix.'),
  OpBlake3: R('x → hash', 'BLAKE3 of the top item, 32 bytes.'),
  OpBlake3WithKey: R('data key → hash', 'Keyed BLAKE3. The key must be exactly 32 bytes.'),
});

export function opcodeReference(name, byte, klass) {
  if (OPCODE_REFERENCE[name]) return OPCODE_REFERENCE[name];
  if (/^OpData\d+$/.test(name)) {
    const n = Number(name.slice(6));
    return R('→ data', `Pushes the next ${n} byte${n === 1 ? '' : 's'} of the script.`);
  }
  if (/^Op\d+$/.test(name)) return R(`→ ${name.slice(2)}`, `Pushes the number ${name.slice(2)}.`);
  if (klass === 'disabled') return R('fails', 'Disabled. A script that contains it fails, even in a branch that is not taken.');
  if (klass === 'always-illegal') return R('fails', 'Always illegal. A script that contains it fails, even in a branch that is not taken.');
  return R('fails', 'Not an opcode Kaspa runs. The script fails as an invalid opcode if this byte runs.');
}
