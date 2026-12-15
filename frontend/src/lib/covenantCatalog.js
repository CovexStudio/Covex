// Architectures the Build page can load. SilverScript rows are sources the
// pinned silverc accepts. Sequencing and the hash step are Kaspa script.
// This page does not fund those two, and it does not turn the hash step
// into a Merkle tree or a KIP-22 receive.

import { WINNER_PAYOUT_SOURCE } from './winnerPayout.js';

export const PLAIN_SOURCE = `pragma silverscript ^0.1.0;

contract PlainVault(pubkey owner) {
    entry spend(sig s) {
        require(checkSig(s, owner));
    }
}
`;

export const SIBLING_SOURCE = `pragma silverscript ^0.1.0;

contract Sibling(int marker) {
    int tag = marker;

    entry touch() {
        byte[32] covid = OpInputCovenantId(this.activeInputIndex);
        int n = OpCovInputCount(covid);
        require(n >= 2);
    }

    entry alone() {
        byte[32] covid = OpInputCovenantId(this.activeInputIndex);
        int n = OpCovInputCount(covid);
        require(n == 1);
    }
}
`;

export const GATE_SOURCE = `pragma silverscript ^0.1.0;

contract Gate(int marker) {
    int tag = marker;

    entry join() {
        byte[32] covid = OpInputCovenantId(this.activeInputIndex);
        int n = OpCovInputCount(covid);
        require(n >= 3);
        int first = OpCovInputIdx(covid, 0);
        require(first == 0);
    }
}
`;

export const NAMED_SOURCE = `pragma silverscript ^0.1.0;

contract Named(byte[] amountLock) {
    entry see() {
        byte[32] covid = OpInputCovenantId(this.activeInputIndex);
        int n = OpCovInputCount(covid);
        require(n >= 2);
        require(tx.inputs[0].scriptPubKey == amountLock);
    }
}
`;

export const PAIR_SOURCE = `pragma silverscript ^0.1.0;

contract Pair(byte[] amountLock, byte[] siblingLock) {
    entry both() {
        byte[32] covid = OpInputCovenantId(this.activeInputIndex);
        int n = OpCovInputCount(covid);
        require(n >= 3);
        require(tx.inputs[0].scriptPubKey == amountLock);
        require(tx.inputs[1].scriptPubKey == siblingLock);
    }
}
`;

export const OUTPUT_BOUND_SOURCE = `pragma silverscript ^0.1.0;

contract OutputBound(int maxOuts) {
    entry bound() {
        byte[32] covid = OpInputCovenantId(this.activeInputIndex);
        int n = OpCovOutputCount(covid);
        require(n <= maxOuts);
    }
}
`;

export const INPUT_BOUND_SOURCE = `pragma silverscript ^0.1.0;

contract InputBound(int maxIns) {
    entry limit() {
        byte[32] covid = OpInputCovenantId(this.activeInputIndex);
        int n = OpCovInputCount(covid);
        require(n <= maxIns);
    }
}
`;

export const CONSERVE_SOURCE = `pragma silverscript ^0.1.0;

contract Conserve(int maxIns, int maxOuts) {
    int amount = 1000;

    entry keep(int[] outputAmounts) {
        byte[32] covid = OpInputCovenantId(this.activeInputIndex);
        int inCount = OpCovInputCount(covid);
        require(inCount <= maxIns);
        int inSum = 0;
        for(i, 0, inCount, maxIns) {
            int inIdx = OpCovInputIdx(covid, i);
            State { amount: int inAmount } = readInputState(inIdx);
            inSum = inSum + inAmount;
        }
        int outSum = 0;
        for(i, 0, outputAmounts.length, maxOuts) {
            outSum = outSum + outputAmounts[i];
        }
        require(inSum >= outSum);
    }
}
`;

export const LINEAGE_SOURCE = `pragma silverscript ^0.1.0;

contract CovenantId(int maxIns, int maxOuts, int initAmount) {
    int amount = initAmount;

    entry main(int[] outputAmounts) {
        require(outputAmounts.length <= maxOuts);
        byte[32] covid = OpInputCovenantId(this.activeInputIndex);
        int inCount = OpCovInputCount(covid);
        require(inCount <= maxIns);
        int outCount = OpCovOutputCount(covid);
        require(outCount <= maxOuts);
        int inSum = 0;
        for(i, 0, inCount, maxIns) {
            int inIdx = OpCovInputIdx(covid, i);
            State { amount: int inAmount } = readInputState(inIdx);
            inSum = inSum + inAmount;
        }
        int outSum = 0;
        for(i, 0, outputAmounts.length, maxOuts) {
            int outIdx = OpCovOutputIdx(covid, i);
            int outAmount = outputAmounts[i];
            outSum = outSum + outAmount;
            validateOutputState(outIdx, State { amount: outAmount });
        }
        require(inSum >= outSum);
    }
}
`;

export const GROTH16_SOURCE = `pragma silverscript ^0.1.0;

contract Groth16Check(byte[] verifyingKey) {
    entry verify(byte[] proof, byte[32] publicInput) {
        g16.verify(verifyingKey, proof, publicInput);
    }
}
`;

export const RISC0_SOURCE = `pragma silverscript ^0.1.0;

contract Risc0Check(byte[32] imageId) {
    entry verify(byte[32] journalHash, byte[] proof) {
        r0.g16.verify(journalHash, proof, imageId);
    }
}
`;

export const CONTINUE_SOURCE = `pragma silverscript ^0.1.0;

contract Continue(byte[] nextLock) {
    entry spend() {
        require(tx.outputs[0].scriptPubKey == nextLock);
        require(tx.outputs[0].value == tx.inputs[this.activeInputIndex].value - 1000);
    }
}
`;

export const ROUTE_SOURCE = `pragma silverscript ^0.1.0;

contract Route(byte[] otherLock) {
    entry spend() {
        require(this.activeInputIndex == 0);
        require(tx.outputs[1].scriptPubKey == otherLock);
        require(tx.inputs[1].scriptPubKey == otherLock);
    }
}
`;

export const ALLOWANCE_SOURCE = `pragma silverscript ^0.1.0;

contract Allowance(pubkey recipient, byte[32] funder, int pledge) {
    entry receive() {
        require(tx.outputs[0].scriptPubKey == byte[](new ScriptPubKeyP2PK(recipient)));
        int minerFee = 1000;
        int currentValue = tx.inputs[this.activeInputIndex].value;
        int changeValue = currentValue - pledge - minerFee;
        if (changeValue <= pledge + minerFee) {
            require(tx.outputs[0].value == currentValue - minerFee);
        } else {
            require(tx.outputs[0].value == pledge);
            require(tx.outputs[1].scriptPubKey == tx.inputs[this.activeInputIndex].scriptPubKey);
            require(tx.outputs[1].value == changeValue);
        }
    }

    entry reclaim(pubkey pk, sig s) {
        require(blake2b(byte[](pk)) == funder);
        require(checkSig(s, pk));
    }
}
`;

export const COVENANT_ARCHITECTURES = Object.freeze([
  {
    id: 'plain',
    title: 'Stateless',
    source: PLAIN_SOURCE,
    sentence: 'One signature opens the coin. The rule does not carry a counter or a covenant id into the next output.',
  },
  {
    id: 'lineage',
    title: 'Stateful lineage',
    source: LINEAGE_SOURCE,
    sentence: 'The pinned compiler emits this amount-state program at 710 bytes. A local engine run accepted a continuation that keeps the amount and one that lowers it from 1000 to 900. The next output carries the same program. That run is not a broadcast. Covex does not lock KAS to this pattern, and this page does not build that transaction.',
  },
  {
    id: 'fanout',
    title: 'Fan-out',
    source: LINEAGE_SOURCE,
    sentence: 'The same 710-byte lineage program accepts several outputs in one spend, up to the maximum fixed at compile time. This page does not build the state output.',
  },
  {
    id: 'merge',
    title: 'Merge',
    source: LINEAGE_SOURCE,
    sentence: 'The same 710-byte lineage program reads several inputs that carry its covenant id and checks that their amounts cover the outputs. This page does not build the state output.',
  },
  {
    id: 'groth16',
    title: 'Groth16 proof',
    source: GROTH16_SOURCE,
    sentence: 'The verifying key is fixed when this covenant is compiled. The creator connects the circuit that matches that key. This page does not build that proof. A compile is not a checked proof.',
  },
  {
    id: 'winner-payout',
    title: 'Winner payout',
    source: WINNER_PAYOUT_SOURCE,
    sentence: 'The constructor holds the blake2b of the verifying key. Pay checks that key, one proof, and one statement, then pays that winner the input minus the fee. Refund pays the funder after the timeout. This page does not build the proof and does not lock KAS.',
  },
  {
    id: 'risc0',
    title: 'RISC Zero proof',
    source: RISC0_SOURCE,
    sentence: 'The image id is fixed when this covenant is compiled. The spend brings a RISC Zero Groth16 receipt for that image. The creator connects that circuit. This page does not build that proof. A compile is not a checked proof.',
  },
  {
    id: 'continue',
    title: 'Continue',
    source: CONTINUE_SOURCE,
    sentence: 'The next output must pay the locking script named at compile time, minus a fee of 1000 sompi. Pass this contract\'s own lock to continue it.',
  },
  {
    id: 'route',
    title: 'Routed',
    source: ROUTE_SOURCE,
    sentence: 'Input 0 spends this contract. Input 1 and output 1 must carry the other locking script named at compile time.',
  },
  {
    id: 'allowance',
    title: 'Allowance',
    source: ALLOWANCE_SOURCE,
    sentence: 'Each receive pays a fixed pledge to the recipient. What remains continues under this same locking script. The funder key can reclaim the coin.',
  },
  {
    id: 'sequencing',
    title: 'Sequencing commitment',
    source: `pragma silverscript ^0.1.0;

contract SeqCommit() {
    entry spend() {
        byte[32] block = byte[32](0x1111111111111111111111111111111111111111111111111111111111111111);
        require(OpChainblockSeqCommit(block).length == 32);
    }
}
`,
    sentence: 'The compiler emits OpChainblockSeqCommit for one 32-byte block id. This page does not invent a proof and does not fund the address.',
  },
  {
    id: 'merkle',
    title: 'Merkle-root lock',
    source: 'OP_CAT\nOP_BLAKE2B\n<0000000000000000000000000000000000000000000000000000000000000000>\nOP_EQUAL\n',
    sentence: 'This is one hash step written as opcode names. The satisfier pushes two values. The redeem joins them, hashes them, and checks one 32-byte root. This compiler does not emit a Merkle tree of spending paths. The KIP-22 receive in your wallet is a public-key hash inside P2SH, not this script. This page does not fund the address.',
  },
]);

export function architectureById(id) {
  return COVENANT_ARCHITECTURES.find((row) => row.id === id) || null;
}
