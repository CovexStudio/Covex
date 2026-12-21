// Evidence for one instruction boundary. Never count its immediate operand bytes.
// The Python checker compares activation and names against the pinned native table.
import sources from './opcodeFixtureIndex.js';
import { FAILS_WHEN_RUN } from './opcodeReference.js';

const visual = {
  savings:'042051adb0', vault:'0420515253636768adafb0', escrow:'04205163676888aaadb0',
  restricted:'0004202451889dadb4c2c3', successor:'00202551889dadb4c3', delay:'022051adb1',
  guarded:'0003042024515253636768697688949da1a2a8adafb0b3b4b9bebfc2c3',
};
function byInstruction(programs) {
  const result = Array.from({length:256},()=>[]);
  for (const [name,hex] of Object.entries(programs)) {
    for(let n=0;n<hex.length;n+=2) result[parseInt(hex.slice(n,n+2),16)].push(name);
  }
  return result;
}
const index = Object.fromEntries(['build','studio','argent','visual'].map(k=>[
  k,byInstruction(k==='visual' ? visual : sources[k])
]));

function activation(i) {
  if ([0xb3,0xb4,0xb9,0xbe,0xbf,0xc2,0xc3].includes(i)) return 'Crescendo';
  if ([0x7e,0x7f,0x83,0x84,0x85,0x86,0x95,0x96,0x97,0xa6,0xa7].includes(i) || i>=0xb2) return 'Toccata';
  return 'Base';
}

function requirements(i) {
  if (i===0xa6) return 'Groth16 requires n public inputs pushed in reverse order, count, proof, compressed verification key and tag 0x20. R0 uses claim, control index, digests, seal, journal, image ID, control ID, hash function and tag 0x21. Both require the proof budget.';
  if (i===0xd4) return 'A 32-byte block hash and a selected-chain accessor. The block must be selected, retained and within lookup depth.';
  if ([0xa9,0xae,0xaf].includes(i)) return '0 ≤ m ≤ n ≤ 20. Ordered signatures include the sighash byte. '+(i===0xa9?'33-byte compressed ECDSA':'32-byte x-only Schnorr')+' keys. No dummy item.';
  if ([0xab,0xac,0xad].includes(i)) return 'A 64-byte signature with a sighash byte and a '+(i===0xab?'33-byte compressed ECDSA':'32-byte x-only Schnorr')+' key. '+(i===0xad?'An empty signature fails verification.':'An empty signature pushes false.');
  if (i===0xd7 || i===0xd8) return 'A 64-byte signature without a sighash suffix, a 32-byte message digest and a '+(i===0xd7?'32-byte x-only Schnorr':'33-byte compressed ECDSA')+' key.';
  if (i===0xb0 || i===0xb1) return 'Unsigned little-endian operand, 0 to 8 bytes. '+(i===0xb0?'The input sequence must be below its maximum.':'A disabled operand skips the check. Otherwise the input must enable sequence locks.');
  if (i===0xcd) return 'The signed magnitude must fit the specified width of 0 to 8 bytes.';
  if (i===0xce || (i>=0x8b && i<=0xa5)) return 'Signed-magnitude little-endian integers up to 8 bytes. '+([0x96,0x97].includes(i)?'The divisor must be nonzero.':'Arithmetic must stay in range.');
  if ([0xd0,0xd1,0xd2,0xd3].includes(i)) return 'A 32-byte covenant ID.'+([0xd1,0xd3].includes(i)?' The zero-based position must exist in the group.':'');
  if (i===0xcc) return 'A valid input index and a zero-based position in its authorized outputs.';
  if ([0x7f,0xb8,0xbc,0xc6,0xc8].includes(i)) return ([0xbc,0xc6,0xc8].includes(i)?'Select an existing index. ':'')+'Use 0 ≤ start ≤ end ≤ byte length. End is exclusive.';
  if ([0xbf,0xc3,0xc5,0xc7].includes(i)) return 'Select an existing index. The script public key includes its two-byte big-endian version.';
  if (i>=0xba && i<=0xd6 && i!==0xc4) return 'Select an existing input or output by zero-based index.';
  if (i===0x79 || i===0x7a) return 'Index n starts at zero after the index itself has been popped.';
  if (i===0x67 || i===0x68) return 'Requires an open conditional block.';
  if (i===0x6c) return 'The alternate stack must hold at least one item.';
  if (i===0x63 || i===0x64) return 'An active branch consumes a boolean. Close the conditional with OpEndIf.';
  if (i>=1 && i<=78) return 'Payload bytes are opaque. An incomplete length or payload rejects the script.';
  if (i===0xa7 || i===0xda) return i===0xa7 ? 'Key length 0 to 64 bytes.' : 'Key length exactly 32 bytes.';
  if (i>=0x84 && i<=0x86) return 'Both byte strings must have equal length.';
  return '';
}

function depth(i,stack) {
  if (i===0xa6) return 'n + 4 or 9';
  if (i===0x79 || i===0x7a) return 'n + 2';
  if (i===0xa9 || i===0xae || i===0xaf) return 'm + n + 2';
  if (stack==='no change') return 0;
  const left=stack.split('→')[0].trim();
  return left ? left.split(/\s+/).length : 0;
}

const specific = {
  0xa6:'Proof verification requires a supported tag and a valid proof. Studio refuses proof programs.',
  0xd4:'The native fixture supplies selected blocks. Studio has no selected-chain accessor.',
  0xd7:'Provide a matching signed message. Studio does not issue signatures over external messages.',
  0xd8:'Provide a matching ECDSA message. Studio does not issue signatures over external messages.',
};

export function opcodeCapabilities({byte:i,name,klass,stack}) {
  const gate = klass==='disabled'?'Disabled':klass==='always-illegal'?'Illegal':
    klass==='reserved-unknown'?'Unassigned':FAILS_WHEN_RUN.has(name)?'Trap':activation(i);
  const refused = ['Disabled','Illegal','Unassigned'].includes(gate);
  const trap = gate==='Trap';
  const binding = [0xcb,0xcc,0xcf,0xd0,0xd1,0xd2,0xd3,0xd5,0xd6].includes(i);
  const signature = [0xa9,0xab,0xac,0xad,0xae,0xaf].includes(i);
  const mode = refused ? gate==='Unassigned'?'invalid if reached':'forbidden even if skipped' :
    trap?'fails if reached': i>=1 && i<=78?'data push':i<0x61?'constant':binding?'covenant context':
      i===0xd4?'selected block':i===0xa6?'proof verifier':i===0xd7||i===0xd8?'signed digest':
        signature?'input signature':(i>=0xb0 && i<=0xc9)?'transaction input':'stack program';
  const fixtures=Object.fromEntries(Object.entries(index).map(([k,all])=>[k,all[i]]));
  const barrier = refused || trap;
  return {
    version: sources.version,gate,mode,fixtures,
    mainItems:barrier ? null : depth(i,stack),altItems:i===0x6c?1:0,
    constraints:barrier ? 'An occurrence inside pushed data has no instruction effect.' : requirements(i),
    raw:i===0xa6?'Historical inspection only.':refused?'Inspection only. Covex refuses this instruction.':trap?'Keep in an untaken branch only.':
      'Raw instructions require a complete script and witness.',
    simulation:barrier?'No passing execution of this instruction.':specific[i] || (binding?
      'Bound cases use the v1 native harness. Studio v0 has no bindings.':
      'Synthetic v0 P2SH replay with the required stack and transaction context.'),
    wallet:barrier?'No executable approval path.':i===0xa6?'Historical inspection only. Do not fund new proof programs.':
      i===0xd7 || i===0xd8?'Supply a signed digest externally.':i===0xab || i===0xa9?
      'No ECDSA signature claim for Studio.':signature?'A recognized spend needs explicit input approval.':
      'No wallet action follows from a byte alone.',
    relay:refused?'Outside editor policy.':signature?'Standard P2SH permits up to 15 scanned sigops per input. Full transaction policy applies.':
      'Relay is decided for the complete transaction.',
    recovery:'Project JSON preserves raw hex, including unsupported bytes. Witness values are excluded.',
  };
}
