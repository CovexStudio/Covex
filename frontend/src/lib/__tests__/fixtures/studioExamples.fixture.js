// Test fixture only (grokbot3 CC-55, owner t220u). Build ships no starter code;
// these sources stay here so the helper tests keep real inputs.
export const WALLET_VALUE = '@wallet';

export const FIXTURE_EXAMPLES = Object.freeze([
  Object.freeze({
    id: 'timelocked-vault',
    label: 'Timelocked Vault',
    note: 'KAS stays locked until a DAA score. Then your key can withdraw.',
    source: `pragma silverscript ^0.1.0;

contract Vault(pubkey owner) {
    entry withdraw(sig s) {
        require(tx.daa >= 1000000);
        require(checkSig(s, owner));
    }
}
`,
    values: Object.freeze({ owner: WALLET_VALUE }),
  }),
  Object.freeze({
    id: 'stateful-counter',
    label: 'Stateful Counter',
    note: 'Keeps a count in its own state. The owner adds 1 to 10 per call.',
    source: `pragma silverscript ^0.1.0;

contract Counter(int init_count, byte[32] init_owner) {
    int count = init_count;
    byte[32] owner = init_owner;

    entry bump(sig s, int step) {
        require(checkSig(s, pubkey(owner)));
        require(step >= 1 && step <= 10);
        require(this.activeInputIndex == 0);
        byte[32] cid = OpInputCovenantId(this.activeInputIndex);
        require(OpCovInputCount(cid) == 1);
        require(OpAuthOutputCount(this.activeInputIndex) == 1);
        require(OpAuthOutputIdx(this.activeInputIndex, 0) == 0);
        require(tx.outputs[0].value >= tx.inputs[0].value - 1000000);
        validateOutputState(0, State { count: count + step, owner: owner });
    }

    entry close(sig s) {
        require(checkSig(s, pubkey(owner)));
        require(tx.daa >= 5000000);
    }
}
`,
    values: Object.freeze({ init_count: '0', init_owner: WALLET_VALUE }),
  }),
  Object.freeze({
    id: 'hashlock-escrow',
    label: 'Hashlock Escrow',
    note: 'Pays the payee up to a cap when the right secret is revealed.',
    source: `pragma silverscript ^0.1.0;

contract Escrow(byte[32] lock, pubkey payee, int cap) {
    entry release(byte[] secret, bool confirm, int amount, sig s) {
        require(confirm);
        require(blake2b(secret) == lock);
        require(checkSig(s, payee));
        require(amount <= cap);
        byte[36] pay_spk = new ScriptPubKeyP2PK(payee);
        require(tx.outputs[0].scriptPubKey == byte[](pay_spk));
        require(tx.outputs[0].value >= amount);
    }
}
`,
    // lock is blake2b-256 of the text "open sesame". cap is 1 KAS in sompi.
    values: Object.freeze({
      lock: '928db2d7bd4e793d9cc22938b5a960aaf601d4409c2bafb096d95046f61f65ad',
      payee: WALLET_VALUE,
      cap: '100000000',
    }),
  }),
]);
