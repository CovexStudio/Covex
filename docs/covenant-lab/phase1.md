# Kaspa instruction and signing audit

The matrix below maps all 256 bytes in the covenant-enabled v2.0.1 test engine and v2.1.0 node. Regenerate it with `python3 scripts/check-phase1-opcodes.py /path/to/crypto/txscript/src/opcodes/mod.rs`. Each example rule is taken from the silverc palette. Raw script means the assembler can spell the byte directly. A valid instruction alone cannot prove a spend. The Atlas admits 210 instruction encodings including five explicit failure instructions. The editor and backend refuse six disabled, two always-illegal and 38 unassigned bytes outside push data. The application rejects unassigned bytes conservatively even in an unselected branch.

## Signing and state transitions

1. The raw editor preserves partially typed pushes. Artifact creation, silverc output, user-supplied deploy redeems and compiled spend preparation check instruction boundaries. The script hash commits to the complete redeem. An actual engine verdict requires the transaction, UTXOs, satisfier and activation context.
2. Locktime and sequence constrain absolute and relative maturity. Multisig requires the script's signer order and threshold. Introspection checks values, scripts, outpoints, sequence and payload. The covenant ID and authorized input/output operations constrain the successor set. A state transition must also check successor contents. Existing unsafe chess deposit restrictions stay in place.
3. Funding selection iterates to cover the actual marker, hash and redeem size, input count and possible change. The node still decides compute, transient and storage mass. Keep dust and storage limits in the corresponding builders. Native empty payloads use the consensus zero hash. Other payloads commit the length and bytes.
4. The mobile bridge selects an injected Covex signer when available for default payer actions. Explicit wallet choices remain separate. Hosted signing retains a top-level review boundary. Match wallet origin, window, request ID, nonce and return route. Poll on resume. Cancel and timeout discard late answers. Never retry a submission of uncertain outcome automatically.
5. The PSKT includes previous output values and scripts. Mark P2SH only for matching version-zero locks. Only an explicit unsupported-script error permits the same provider to review via PSKT. Never sign arbitrary page-supplied hashes. Verify the returned signatures against local sighashes, then assemble fee-input signatures and the template-specific witness with the redeem last. Custom scripts still require an appropriate satisfier.
6. Only a matching transaction ID from the broadcast endpoint enters the tab-local pending list. Chess and raffle reads opt in. Filter spent inputs, merge by outpoint and exact script, retire confirmed entries and expire unconfirmed hints after 90 seconds. A hint is not confirmation. No background rebroadcast.

## Reproduction and releases

Run `npm ci`, `npm test`, `node scripts/check-phase1-mobile.mjs`, `node scripts/check-wallet-parity.mjs`, `npm run build:webwallet`, `npm run build:extension` and `npm run build` from frontend. The browser test uses a mock bridge. The integration test uses fresh ephemeral keys and a mocked relay. Neither sends funds.

Run locked Cargo builds and tests in backend and backend/toccata-engine. Set SILVERC_PATH to the pinned compiler. The full backend suite needs disposable PostgreSQL through DATABASE_URL, the deployment-compatible COVEX_TOCCATA_EXEC with its joined and replay helpers, and the historical test registries described in the backend README. Run serially because platform tests share process environment. The public interpreter alone lacks several production modes. Use the local interpreter for samples/check_phase1.py. Never point database tests at production.

Release from both main heads after checking the immutable backup tags and matching the shared wallet runtime. Publish the wallet before the site, preserve both release targets, confirm each build identity and verify API and node synchronization. Keep the compatibility tests and server-specific fixtures outside public commits.

## Opcode matrix

Byte | Instruction | Kaspa behavior | Example silverc rule or raw script
---|---|---|---
00 | OpFalse | Context dependent | Raw script
01 | OpData1 | Context dependent | Raw script
02 | OpData2 | Context dependent | Raw script
03 | OpData3 | Context dependent | Raw script
04 | OpData4 | Context dependent | Raw script
05 | OpData5 | Context dependent | Raw script
06 | OpData6 | Context dependent | Raw script
07 | OpData7 | Context dependent | Raw script
08 | OpData8 | Context dependent | Raw script
09 | OpData9 | Context dependent | Raw script
0a | OpData10 | Context dependent | Raw script
0b | OpData11 | Context dependent | Raw script
0c | OpData12 | Context dependent | Raw script
0d | OpData13 | Context dependent | Raw script
0e | OpData14 | Context dependent | Raw script
0f | OpData15 | Context dependent | Raw script
10 | OpData16 | Context dependent | Raw script
11 | OpData17 | Context dependent | Raw script
12 | OpData18 | Context dependent | Raw script
13 | OpData19 | Context dependent | Raw script
14 | OpData20 | Context dependent | Raw script
15 | OpData21 | Context dependent | Raw script
16 | OpData22 | Context dependent | Raw script
17 | OpData23 | Context dependent | Raw script
18 | OpData24 | Context dependent | Raw script
19 | OpData25 | Context dependent | Raw script
1a | OpData26 | Context dependent | Raw script
1b | OpData27 | Context dependent | Raw script
1c | OpData28 | Context dependent | Raw script
1d | OpData29 | Context dependent | Raw script
1e | OpData30 | Context dependent | Raw script
1f | OpData31 | Context dependent | Raw script
20 | OpData32 | Context dependent | Raw script
21 | OpData33 | Context dependent | Raw script
22 | OpData34 | Context dependent | Raw script
23 | OpData35 | Context dependent | Raw script
24 | OpData36 | Context dependent | Raw script
25 | OpData37 | Context dependent | Raw script
26 | OpData38 | Context dependent | Raw script
27 | OpData39 | Context dependent | Raw script
28 | OpData40 | Context dependent | Raw script
29 | OpData41 | Context dependent | Raw script
2a | OpData42 | Context dependent | Raw script
2b | OpData43 | Context dependent | Raw script
2c | OpData44 | Context dependent | Raw script
2d | OpData45 | Context dependent | Raw script
2e | OpData46 | Context dependent | Raw script
2f | OpData47 | Context dependent | Raw script
30 | OpData48 | Context dependent | Raw script
31 | OpData49 | Context dependent | Raw script
32 | OpData50 | Context dependent | Raw script
33 | OpData51 | Context dependent | Raw script
34 | OpData52 | Context dependent | Raw script
35 | OpData53 | Context dependent | Raw script
36 | OpData54 | Context dependent | Raw script
37 | OpData55 | Context dependent | Raw script
38 | OpData56 | Context dependent | Raw script
39 | OpData57 | Context dependent | Raw script
3a | OpData58 | Context dependent | Raw script
3b | OpData59 | Context dependent | Raw script
3c | OpData60 | Context dependent | Raw script
3d | OpData61 | Context dependent | Raw script
3e | OpData62 | Context dependent | Raw script
3f | OpData63 | Context dependent | Raw script
40 | OpData64 | Context dependent | Raw script
41 | OpData65 | Context dependent | Raw script
42 | OpData66 | Context dependent | Raw script
43 | OpData67 | Context dependent | Raw script
44 | OpData68 | Context dependent | Raw script
45 | OpData69 | Context dependent | Raw script
46 | OpData70 | Context dependent | Raw script
47 | OpData71 | Context dependent | Raw script
48 | OpData72 | Context dependent | Raw script
49 | OpData73 | Context dependent | Raw script
4a | OpData74 | Context dependent | Raw script
4b | OpData75 | Context dependent | Raw script
4c | OpPushData1 | Context dependent | Raw script
4d | OpPushData2 | Context dependent | Raw script
4e | OpPushData4 | Context dependent | Raw script
4f | Op1Negate | Context dependent | Raw script
50 | OpReserved | Fails if executed | Raw script
51 | OpTrue | Context dependent | Raw script
52 | Op2 | Context dependent | Raw script
53 | Op3 | Context dependent | Raw script
54 | Op4 | Context dependent | Raw script
55 | Op5 | Context dependent | Raw script
56 | Op6 | Context dependent | Raw script
57 | Op7 | Context dependent | Raw script
58 | Op8 | Context dependent | Raw script
59 | Op9 | Context dependent | Raw script
5a | Op10 | Context dependent | Raw script
5b | Op11 | Context dependent | Raw script
5c | Op12 | Context dependent | Raw script
5d | Op13 | Context dependent | Raw script
5e | Op14 | Context dependent | Raw script
5f | Op15 | Context dependent | Raw script
60 | Op16 | Context dependent | Raw script
61 | OpNop | Context dependent | Raw script
62 | OpVer | Fails if executed | Raw script
63 | OpIf | Context dependent | age
64 | OpNotIf | Context dependent | Raw script
65 | OpVerIf | Always illegal | Refused
66 | OpVerNotIf | Always illegal | Refused
67 | OpElse | Context dependent | age
68 | OpEndIf | Context dependent | age
69 | OpVerify | Context dependent | age
6a | OpReturn | Fails if executed | age
6b | OpToAltStack | Context dependent | alt-stack
6c | OpFromAltStack | Context dependent | alt-stack
6d | Op2Drop | Context dependent | Raw script
6e | Op2Dup | Context dependent | Raw script
6f | Op3Dup | Context dependent | Raw script
70 | Op2Over | Context dependent | Raw script
71 | Op2Rot | Context dependent | six-rotate
72 | Op2Swap | Context dependent | pair-swap
73 | OpIfDup | Context dependent | Raw script
74 | OpDepth | Context dependent | Raw script
75 | OpDrop | Context dependent | age
76 | OpDup | Context dependent | age
77 | OpNip | Context dependent | append-one
78 | OpOver | Context dependent | all-of-3
79 | OpPick | Context dependent | all-of-3
7a | OpRoll | Context dependent | buried-int
7b | OpRot | Context dependent | older-int
7c | OpSwap | Context dependent | append-one
7d | OpTuck | Context dependent | Raw script
7e | OpCat | Context dependent | append-one
7f | OpSubstr | Context dependent | slice
80 | OpLeft | Disabled | Refused
81 | OpRight | Disabled | Refused
82 | OpSize | Context dependent | all-of-3
83 | OpInvert | Context dependent | Raw script
84 | OpAnd | Context dependent | byte-and
85 | OpOr | Context dependent | byte-or
86 | OpXor | Context dependent | byte-xor
87 | OpEqual | Context dependent | age
88 | OpEqualVerify | Context dependent | Raw script
89 | OpReserved1 | Fails if executed | Raw script
8a | OpReserved2 | Fails if executed | Raw script
8b | Op1Add | Context dependent | Raw script
8c | Op1Sub | Context dependent | Raw script
8d | Op2Mul | Disabled | Refused
8e | Op2Div | Disabled | Refused
8f | OpNegate | Context dependent | negate
90 | OpAbs | Context dependent | Raw script
91 | OpNot | Context dependent | logic-not
92 | Op0NotEqual | Context dependent | bool-flag
93 | OpAdd | Context dependent | conserve
94 | OpSub | Context dependent | fee-left
95 | OpMul | Context dependent | arithmetic
96 | OpDiv | Context dependent | append-one
97 | OpMod | Context dependent | blake2b
98 | OpLShift | Disabled | Refused
99 | OpRShift | Disabled | Refused
9a | OpBoolAnd | Context dependent | range
9b | OpBoolOr | Context dependent | any-of-3
9c | OpNumEqual | Context dependent | append-one
9d | OpNumEqualVerify | Context dependent | all-of-3
9e | OpNumNotEqual | Context dependent | not-this
9f | OpLessThan | Context dependent | bool-path
a0 | OpGreaterThan | Context dependent | greater
a1 | OpLessThanOrEqual | Context dependent | arithmetic
a2 | OpGreaterThanOrEqual | Context dependent | at-least
a3 | OpMin | Context dependent | Raw script
a4 | OpMax | Context dependent | Raw script
a5 | OpWithin | Context dependent | age
a6 | OpZkPrecompile | Context dependent | groth16-byte
a7 | OpBlake2bWithKey | Context dependent | blake2b-keyed
a8 | OpSHA256 | Context dependent | sha256
a9 | OpCheckMultiSigECDSA | Context dependent | Raw script
aa | OpBlake2b | Context dependent | blake2b
ab | OpCheckSigECDSA | Context dependent | ecdsa
ac | OpCheckSig | Context dependent | all-of-3
ad | OpCheckSigVerify | Context dependent | Raw script
ae | OpCheckMultiSig | Context dependent | Raw script
af | OpCheckMultiSigVerify | Context dependent | Raw script
b0 | OpCheckLockTimeVerify | Context dependent | deadline
b1 | OpCheckSequenceVerify | Context dependent | age
b2 | OpTxVersion | Context dependent | version
b3 | OpTxInputCount | Context dependent | one-input
b4 | OpTxOutputCount | Context dependent | arithmetic
b5 | OpTxLockTime | Context dependent | tx-locktime
b6 | OpTxSubnetId | Context dependent | subnet-id
b7 | OpTxGas | Context dependent | tx-gas
b8 | OpTxPayloadSubstr | Context dependent | payload-slice
b9 | OpTxInputIndex | Context dependent | arithmetic
ba | OpOutpointTxId | Context dependent | outpoint-id
bb | OpOutpointIndex | Context dependent | outpoint-index
bc | OpTxInputScriptSigSubstr | Context dependent | sigscript-slice
bd | OpTxInputSeq | Context dependent | input-seq
be | OpTxInputAmount | Context dependent | arithmetic
bf | OpTxInputSpk | Context dependent | input-script
c0 | OpTxInputDaaScore | Context dependent | input-daa
c1 | OpTxInputIsCoinbase | Context dependent | coinbase-input
c2 | OpTxOutputAmount | Context dependent | arithmetic
c3 | OpTxOutputSpk | Context dependent | output-script
c4 | OpTxPayloadLen | Context dependent | payload-len
c5 | OpTxInputSpkLen | Context dependent | input-script-len
c6 | OpTxInputSpkSubstr | Context dependent | input-script-slice
c7 | OpTxOutputSpkLen | Context dependent | output-script-len
c8 | OpTxOutputSpkSubstr | Context dependent | output-script-slice
c9 | OpTxInputScriptSigLen | Context dependent | sigscript-len
ca | OpUnknown202 | Unassigned | Refused
cb | OpAuthOutputCount | Context dependent | auth-count
cc | OpAuthOutputIdx | Context dependent | auth-index
cd | OpNum2Bin | Context dependent | pack-int
ce | OpBin2Num | Context dependent | unpack-int
cf | OpInputCovenantId | Context dependent | Raw script
d0 | OpCovInputCount | Context dependent | Raw script
d1 | OpCovInputIdx | Context dependent | Raw script
d2 | OpCovOutputCount | Context dependent | Raw script
d3 | OpCovOutputIdx | Context dependent | Raw script
d4 | OpChainblockSeqCommit | Context dependent | seq-commit
d5 | OpOutputCovenantId | Context dependent | Raw script
d6 | OpOutputAuthorizingInput | Context dependent | Raw script
d7 | OpCheckSigFromStack | Context dependent | msg-sig
d8 | OpCheckSigFromStackECDSA | Context dependent | msg-sig-ecdsa
d9 | OpBlake3 | Context dependent | blake3
da | OpBlake3WithKey | Context dependent | blake3-keyed
db | OpUnknown219 | Unassigned | Refused
dc | OpUnknown220 | Unassigned | Refused
dd | OpUnknown221 | Unassigned | Refused
de | OpUnknown222 | Unassigned | Refused
df | OpUnknown223 | Unassigned | Refused
e0 | OpUnknown224 | Unassigned | Refused
e1 | OpUnknown225 | Unassigned | Refused
e2 | OpUnknown226 | Unassigned | Refused
e3 | OpUnknown227 | Unassigned | Refused
e4 | OpUnknown228 | Unassigned | Refused
e5 | OpUnknown229 | Unassigned | Refused
e6 | OpUnknown230 | Unassigned | Refused
e7 | OpUnknown231 | Unassigned | Refused
e8 | OpUnknown232 | Unassigned | Refused
e9 | OpUnknown233 | Unassigned | Refused
ea | OpUnknown234 | Unassigned | Refused
eb | OpUnknown235 | Unassigned | Refused
ec | OpUnknown236 | Unassigned | Refused
ed | OpUnknown237 | Unassigned | Refused
ee | OpUnknown238 | Unassigned | Refused
ef | OpUnknown239 | Unassigned | Refused
f0 | OpUnknown240 | Unassigned | Refused
f1 | OpUnknown241 | Unassigned | Refused
f2 | OpUnknown242 | Unassigned | Refused
f3 | OpUnknown243 | Unassigned | Refused
f4 | OpUnknown244 | Unassigned | Refused
f5 | OpUnknown245 | Unassigned | Refused
f6 | OpUnknown246 | Unassigned | Refused
f7 | OpUnknown247 | Unassigned | Refused
f8 | OpUnknown248 | Unassigned | Refused
f9 | OpUnknown249 | Unassigned | Refused
fa | OpSmallInteger | Unassigned | Refused
fb | OpPubKeys | Unassigned | Refused
fc | OpUnknown252 | Unassigned | Refused
fd | OpPubKeyHash | Unassigned | Refused
fe | OpPubKey | Unassigned | Refused
ff | OpInvalidOpCode | Unassigned | Refused
