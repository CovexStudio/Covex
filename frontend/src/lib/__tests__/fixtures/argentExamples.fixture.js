// Test fixture only (grokbot3 CC-55, owner t220u). Build ships no starter code;
// these sources stay here so the helper tests keep real inputs.
export const FIXTURE_ARGENT = Object.freeze([
  Object.freeze({
    id: "argent-counter",
    label: "Counter",
    note: "Keeps a count in its own state. The owner adds 1 to 10 per call.",
    source: `state CounterState {
    int count;
    byte[32] owner;
}

actor Counter owns CounterState {
    entry bump(sig s, int step) emits next: Counter {
        require(checkSig(s, pubkey(owner)));
        require(step >= 1 && step <= 10);
        require(next.value >= self.value - 1000000);
        CounterState updated = { count: count + step, owner: owner };
        become next <- Counter(updated);
    }

    entry close(sig s) emits none {
        require(checkSig(s, pubkey(owner)));
        require(tx.daa >= 5000000);
    }
}

app CounterApp {
    actor Counter;
}
`,
    values: Object.freeze({"init_count": "0", "init_owner": "@wallet"}),
  }),
  Object.freeze({
    id: "argent-vault",
    label: "Timelocked Vault",
    note: "KAS stays locked until a DAA score. Then the owner key can withdraw.",
    source: `state VaultState {
    byte[32] owner;
}

actor Vault owns VaultState {
    entry withdraw(sig s) emits none {
        require(tx.daa >= 1000000);
        require(checkSig(s, pubkey(owner)));
    }
}

app TimeVault {
    actor Vault;
}
`,
    values: Object.freeze({"init_owner": "@wallet"}),
  }),
  Object.freeze({
    id: "argent-pledge",
    label: "Pledge Jar",
    note: "The owner adds to a running pledge total and can release it at 100.",
    source: `state PledgeState {
    byte[32] owner;
    int pledged;
}

actor Pledge owns PledgeState {
    entry add(sig s, int amount) emits next: Pledge {
        require(checkSig(s, pubkey(owner)));
        require(amount > 0);
        require(next.value >= self.value);
        PledgeState updated = { owner: owner, pledged: pledged + amount };
        become next <- Pledge(updated);
    }

    entry release(sig s) emits none {
        require(checkSig(s, pubkey(owner)));
        require(pledged >= 100);
    }
}

app PledgeApp {
    actor Pledge;
}
`,
    values: Object.freeze({"init_owner": "@wallet", "init_pledged": "0"}),
  }),
]);
