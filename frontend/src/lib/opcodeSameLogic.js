// Opcodes page: what to write for an executable opcode that has no Build rule.
// Two cases, both checked against the pinned silverc (sha256 prefix 1548bbdd) by
// frontend/scripts/check-opcode-same-logic.mjs, which compiles every source below:
//   emits       the compiler emits this exact byte, but Build keeps it off its rule list
//               (a coin Build locks is a plain P2SH with no covenant id). Write it in Studio.
//   same-logic  the compiler never emits this byte. The source below compiles to other
//               bytes that check the same thing. `uses` names the bytes it emits instead.
//   stack       a stack shuffle or no-op. SilverScript names values, not stack slots, so no
//               source line maps to it and no logic is lost without it.
// Kaspa reference: rusty-kaspa v2.1.0 crypto/txscript/src/opcodes/mod.rs.

const P = 'pragma silverscript ^0.1.0;\n\n';
const c = (name, params, body) => `${P}contract ${name}(${params}) {\n${body.map((l) => `    ${l}`).join('\n')}\n}\n`;

const COV = 'byte[32] id = OpInputCovenantId(this.activeInputIndex);';

export const OPCODE_SAME_LOGIC = Object.freeze({
  OpInputCovenantId: {
    kind: 'emits',
    offBuild: true,
    note: 'Reads the covenant id of an input. Use it in Studio on a coin that carries a covenant id.',
    source: c('KeepId', '', ['entry spend() {', `    ${COV}`, '    require(OpOutputCovenantId(0) == id);', '}']),
  },
  OpOutputCovenantId: {
    kind: 'emits',
    offBuild: true,
    note: 'Reads the covenant id an output carries. The output keeps the id of the coin it spends.',
    source: c('KeepId', '', ['entry spend() {', `    ${COV}`, '    require(OpOutputCovenantId(0) == id);', '}']),
  },
  OpCovInputCount: {
    kind: 'emits',
    offBuild: true,
    note: 'Counts the inputs that carry one covenant id. One input means no other coin of this covenant joins the spend.',
    source: c('OneIn', '', ['entry spend() {', `    ${COV}`, '    require(OpCovInputCount(id) == 1);', '}']),
  },
  OpCovInputIdx: {
    kind: 'emits',
    offBuild: true,
    note: 'Finds the k-th input that carries one covenant id.',
    source: c('FirstIn', '', ['entry spend() {', `    ${COV}`, '    require(OpCovInputIdx(id, 0) == this.activeInputIndex);', '}']),
  },
  OpCovOutputCount: {
    kind: 'emits',
    offBuild: true,
    note: 'Counts the outputs that carry one covenant id. Two outputs split the covenant in two.',
    source: c('TwoOut', '', ['entry split() {', `    ${COV}`, '    require(OpCovOutputCount(id) == 2);', '}']),
  },
  OpCovOutputIdx: {
    kind: 'emits',
    offBuild: true,
    note: 'Finds the k-th output that carries one covenant id.',
    source: c('FirstOut', '', ['entry spend() {', `    ${COV}`, '    require(OpCovOutputIdx(id, 0) == 0);', '}']),
  },
  OpEqualVerify: {
    kind: 'emits',
    note: 'The compiler emits it when a state contract checks its next output with validateOutputState.',
    source: c('Counter', 'int start', ['int count = start;', '', 'entry step() {', '    validateOutputState(0, State { count: count + 1 });', '}']),
  },
  OpOutputAuthorizingInput: {
    kind: 'same-logic',
    note: 'silverc has no call for this byte. Walk the outputs this input authorizes instead.',
    uses: ['OpAuthOutputCount', 'OpAuthOutputIdx'],
    source: c('AuthorizedBy', '', ['entry spend(int o) {', '    int k = OpAuthOutputCount(this.activeInputIndex);', '    int hits = 0;', '    for(j, 0, k, 4) {', '        if (OpAuthOutputIdx(this.activeInputIndex, j) == o) { hits = hits + 1; }', '    }', '    require(hits == 1);', '}']),
  },
  OpCheckMultiSig: {
    kind: 'same-logic',
    note: 'silverc has no multisig call. Count valid signatures instead. This one opens with any two of three keys.',
    uses: ['OpCheckSig', 'OpAdd'],
    source: c('TwoOfThree', 'pubkey a, pubkey b, pubkey c', ['entry spend(sig sa, sig sb, sig sc) {', '    int n = (checkSig(sa, a) as int) + (checkSig(sb, b) as int) + (checkSig(sc, c) as int);', '    require(n >= 2);', '}']),
  },
  OpCheckMultiSigVerify: {
    kind: 'same-logic',
    note: 'Count valid signatures, then require the threshold. The require is the verify.',
    uses: ['OpCheckSig', 'OpAdd', 'OpVerify'],
    source: c('TwoOfTwo', 'pubkey a, pubkey b', ['entry spend(sig sa, sig sb) {', '    int n = (checkSig(sa, a) as int) + (checkSig(sb, b) as int);', '    require(n == 2);', '}']),
  },
  OpCheckMultiSigECDSA: {
    kind: 'same-logic',
    note: 'Count valid ECDSA signatures over 33 byte keys instead.',
    uses: ['OpCheckSigECDSA', 'OpAdd'],
    source: c('TwoEcdsa', 'byte[33] a, byte[33] b', ['entry spend(sig sa, sig sb) {', '    int n = (checkSigEcdsa(sa, a) as int) + (checkSigEcdsa(sb, b) as int);', '    require(n >= 2);', '}']),
  },
  OpCheckSigVerify: {
    kind: 'same-logic',
    note: 'require around checkSig is the same check. The compiler writes OpCheckSig and then OpVerify.',
    uses: ['OpCheckSig', 'OpVerify'],
    source: c('Owner', 'pubkey owner', ['entry spend(sig s) {', '    require(checkSig(s, owner));', '}']),
  },
  OpNotIf: {
    kind: 'same-logic',
    note: 'An if on a negated condition. The compiler writes OpNot and then OpIf.',
    uses: ['OpNot', 'OpIf'],
    source: c('Unless', 'pubkey owner', ['entry spend(sig s, bool late) {', '    if (!late) {', '        require(checkSig(s, owner));', '    } else {', '        require(this.ageDaa >= 864000);', '    }', '}']),
  },
  Op1Add: {
    kind: 'same-logic',
    note: 'Add one. The compiler writes OpAdd.',
    uses: ['OpAdd'],
    source: c('Next', '', ['entry step(int a, int b) {', '    require(a + 1 == b);', '}']),
  },
  Op1Sub: {
    kind: 'same-logic',
    note: 'Subtract one. The compiler writes OpSub.',
    uses: ['OpSub'],
    source: c('Prev', '', ['entry step(int a, int b) {', '    require(a - 1 == b);', '}']),
  },
  OpAbs: {
    kind: 'same-logic',
    note: 'silverc has no abs call. A ternary gives the same number.',
    uses: ['OpNegate', 'OpLessThan'],
    source: c('Distance', 'int target', ['entry near(int guess) {', '    int d = guess - target;', '    int ad = d < 0 ? -d : d;', '    require(ad <= 10);', '}']),
  },
  OpMin: {
    kind: 'same-logic',
    note: 'silverc has no min call. A ternary gives the same number.',
    uses: ['OpLessThan'],
    source: c('Lower', 'int cap', ['entry pay(int a, int b) {', '    int lo = a < b ? a : b;', '    require(lo <= cap);', '}']),
  },
  OpMax: {
    kind: 'same-logic',
    note: 'silverc has no max call. A ternary gives the same number.',
    uses: ['OpGreaterThan'],
    source: c('Higher', 'int floor', ['entry pay(int a, int b) {', '    int hi = a > b ? a : b;', '    require(hi >= floor);', '}']),
  },
  OpInvert: {
    kind: 'same-logic',
    note: 'silverc has no bitwise not. XOR with all ones flips every bit the same way.',
    uses: ['OpXor'],
    source: c('Flip', 'byte[4] mask', ['entry spend(byte[4] v) {', '    byte[4] flipped = v ^ byte[4](0xffffffff);', '    require(flipped == mask);', '}']),
  },
  Op2Drop: { kind: 'stack' },
  Op2Dup: { kind: 'stack' },
  Op3Dup: { kind: 'stack' },
  Op2Over: { kind: 'stack' },
  OpIfDup: { kind: 'stack' },
  OpTuck: { kind: 'stack' },
  OpDepth: { kind: 'stack', note: 'Pushes how many items the stack holds. SilverScript checks the number of arguments of each entry itself.' },
  OpNop: { kind: 'stack', note: 'Does nothing. No check needs it.' },
});

export const STACK_NOTE = 'A stack shuffle. SilverScript names values, not stack slots, and the compiler picks the shuffles. No logic is lost without this byte.';

export function sameLogicFor(name) {
  return OPCODE_SAME_LOGIC[name] || null;
}
