// Source tokens the production silverc (v1.0.0, sha256 prefix 1548bbdd) rejects.
// Kaspa names 256 opcodes. The Atlas lists every one. engine_executable is a
// status, not the catalog. If Kaspa executes an opcode and this compiler emits
// it, Build offers that rule. A compile is not a checked proof and does not
// send KAS. The 46 bytes Kaspa rejects stay off the list.
//
// Checked against the pinned silverc 1548bbdd442ae3bc. The older local binary
// is not this compiler: it rejects `entry` and, for checkDataSig, accepts the
// name while emitting no data-signature opcode.

export const SILVERC_REFUSED = Object.freeze([
  {
    id: 'byte-concat',
    surface: '++',
    opcode: null,
    sentence: 'The ++ token is not a rule: this compiler rejects it. Array append compiles and emits OpCat.',
  },
  {
    id: 'check-data-sig',
    surface: 'checkDataSig',
    opcode: null,
    sentence: 'checkDataSig is not a rule: this compiler reports that function as not found. checkMsgSig compiles and emits OpCheckSigFromStack.',
  },
  {
    id: 'locking-script-compare',
    surface: 'lockingBytecode',
    opcode: null,
    sentence: 'lockingBytecode and scriptPublicKey are not Build rules: this compiler rejects those tokens. scriptPubKey compiles and emits OpTxOutputSpk. OpTxInputSpk, the length opcodes, and the slice opcodes are rules on this page.',
  },
  {
    id: 'zk-precompile',
    surface: '0xa6',
    opcode: null,
    sentence: 'zkVerify is not a rule: this compiler reports that function as not found. g16.verify compiles and emits opcode 0xa6. A compile is not a checked proof, and this page does not build one.',
  },
]);

export const SILVERC_FORBIDDEN_SURFACES = Object.freeze([
  '++',
  'checkDataSig',
  'lockingBytecode',
  'scriptPublicKey',
  'zkVerify',
  '0xa6',
]);
