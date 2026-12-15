// Recognizes Argent source and SilverScript. This module does not run the
// Argent compiler, lower a .ag file, fund a lock, or build a runtime transaction.

// The .ag text and the .sil text are the checked-in pair from
// argent-lang/argent tests/fixtures/emit/single_actor_self_consume.
// argentc commit 0cf5b30b3e9c443bea378cab9175c3638092ef94 lowered that .ag to this .sil with an empty diff.
// Pinned silverc then emitted 189 bytes. This module does not run argentc.
// The same commit lowered tests/fixtures/emit/entry_range_outputs Account.sil.
// silverc compiled that Account contract to 34 bytes. The Batch contract in
// that file is not compiled here. The same commit lowered
// tests/fixtures/emit/in_app_observe_routes Target.sil. silverc compiled that
// Target contract to 36 bytes. Foreign and Local in that file are not compiled
// here. Other .ag files stay off this page.

export const ARGENT_HOLD_WITNESS = '04c5350aa3';

/** Request for the hold tag. It has no node url and no outputs. */
export function holdTagBody(silver) {
  return {
    source: String(silver || ''),
    entry: 'hold',
    witness_hex: ARGENT_HOLD_WITNESS,
    constructor_args: [{ kind: 'int', value: 0, data: 0 }],
  };
}

/** Read the hold-tag response. A true engine accept is shown as the route sent it. */
export function holdTagReading(body) {
  return {
    engineAccepted: !!(body && body.engineAccepted === true),
    submitted: !!(body && body.submitted === true),
    broadcast: !!(body && body.broadcast === true),
    indexed: !!(body && body.indexed === true),
    witnessHex: body && typeof body.witnessHex === 'string' ? body.witnessHex : '',
    reason: body && typeof body.reason === 'string'
      ? body.reason
      : 'The hold tag check did not answer. This page does not submit.',
  };
}

export const ARGENTC_COMMIT = '0cf5b30b3e9c443bea378cab9175c3638092ef94';

export const ARGENT_COUNTER = `state CounterState {
    int count;
}

fn global_identity(CounterState value) -> CounterState {
    return value;
}

actor Counter owns CounterState {
    fn actor_identity(CounterState value) -> CounterState {
        return global_identity(value);
    }

    entry merge()
    consumes {
        other: Counter,
    }
    emits next: Counter {
        CounterState copied = actor_identity(global_identity(state(other)));
        copied = global_identity(state(other));
        CounterState next_state = {
            count: count + copied.count,
        };

        require(other.count >= 0);
        unrestricted(next.value);
        become next <- Counter(next_state);
    }

    entry hold() emits none {
        require(count >= 0);
    }
}

app Test {
    actor Counter;
}
`;

export const ARGENT_COUNTER_SILVER = `pragma silverscript ^0.1.0;

contract Counter(int init_count) {
    int count = init_count;

    function global_identity(State gen__glob_value): State {
        return(gen__glob_value);
    }

    function actor_identity(State value): State {
        return(global_identity(value));
    }

    entry merge() {
        byte[32] gen__cov_id = OpInputCovenantId(this.activeInputIndex);
        require(OpCovInputCount(gen__cov_id) == 2);
        require(OpCovInputIdx(gen__cov_id, 0) == this.activeInputIndex);
        int gen__other_input_idx = OpCovInputIdx(gen__cov_id, 1);
        State gen__other_state = readInputState(gen__other_input_idx);
        require(OpAuthOutputCount(this.activeInputIndex) == 1);
        int gen__next_output_idx = OpAuthOutputIdx(this.activeInputIndex, 0);
        require(OpCovOutputCount(gen__cov_id) == OpAuthOutputCount(this.activeInputIndex));
        State copied = actor_identity(global_identity(gen__other_state));
        copied = global_identity(gen__other_state);
        State next_state = State {count: count + copied.count};
        require(gen__other_state.count >= 0);
        validateOutputState(gen__next_output_idx, next_state);
    }

    entry hold() {
        require(OpAuthOutputCount(this.activeInputIndex) == 0);
        require(count >= 0);
    }
}
`;

export const ARGENT_COUNTER_CTOR = Object.freeze([
  Object.freeze({ kind: 'int', value: 0, data: 0 }),
]);

export const ARGENT_ACCOUNT = `const int MAX_ACCOUNTS = 3;

state BatchState {
    int marker;
}

state AccountState {
    int balance;
}

actor Batch owns BatchState {
    entry distribute()
    emits {
        first: Account,
        next: Account[1..=MAX_ACCOUNTS],
        last: Account,
    } {
        AccountState first_state = {
            balance: 0,
        };
        AccountState[] next_states;
        for (i, 0, next.length, MAX_ACCOUNTS) {
            AccountState next_state = {
                balance: i + 1,
            };
            next_states = next_states.append(next_state);
            require(next[i].value >= 0);
        }
        AccountState last_state = {
            balance: next.length + 1,
        };

        unrestricted(first.value);
        unrestricted(last.value);
        become {
            first <- Account(first_state),
            next <- Account[](next_states),
            last <- Account(last_state),
        };
    }
}

actor Account owns AccountState {
    entry hold() emits none {
        require(balance >= 0);
    }
}

app EntryRangeOutputs {
    actor Batch;
    actor Account;
}
`;

export const ARGENT_ACCOUNT_SILVER = `pragma silverscript ^0.1.0;

contract Account(int init_balance) {
    struct BatchState {
        int marker;
    }

    int balance = init_balance;

    int constant MAX_ACCOUNTS = 3;

    entry hold() {
        require(OpAuthOutputCount(this.activeInputIndex) == 0);
        require(balance >= 0);
    }
}
`;

export const ARGENT_TARGET = `state ForeignState {
    int amount;
}

state LocalState {
    cov_id foreign_id;
    int steps;
}

state TargetState {
    int units;
}

fn add_one(int value) -> int {
    return value + 1;
}

actor Foreign owns ForeignState {
    fn amount_is_valid() -> bool {
        return amount >= 0;
    }

    fn route_units() -> int {
        return 0;
    }

    entry hold() emits next: Foreign {
        require(amount_is_valid());
        unrestricted(next.value);
        become next <- self;
    }

    entry route() emits next: Target {
        TargetState next_state = {
            units: route_units(),
        };
        unrestricted(next.value);
        become next <- Target(next_state);
    }
}

actor Local owns LocalState {
    fn foreign_identity(ForeignState value) -> ForeignState {
        return value;
    }

    fn snapshot() -> LocalState {
        return LocalState {
            foreign_id: foreign_id,
            steps: steps,
        };
    }

    fn read_steps(LocalState value) -> int {
        return value.steps;
    }

    fn incremented_steps() -> int {
        return add_one(read_steps(snapshot()));
    }

    fn next_state(int extra_steps) -> LocalState {
        return LocalState {
            foreign_id: foreign_id,
            steps: incremented_steps() + extra_steps,
        };
    }

    entry step()
    observes remote by self.foreign_id {
        inputs {
            src: Foreign,
        }

        outputs {
            remote_next: Foreign,
        }
    }
    emits next: Local {
        ForeignState next_foreign = foreign_identity(state(remote.inputs.src));
        require remote.outputs become {
            remote_next <- Foreign(next_foreign),
        };

        unrestricted(next.value);
        become next <- Local(next_state(0));
    }
}

actor Target owns TargetState {
    fn units_are_valid() -> bool {
        return units >= 0;
    }

    entry hold() emits none {
        require(units_are_valid());
    }
}

app Test {
    actor Foreign;
    actor Local;
    actor Target;
}
`;

export const ARGENT_TARGET_SILVER = `pragma silverscript ^0.1.0;

contract Target(int init_units) {
    struct ForeignState {
        int amount;
    }

    struct LocalState {
        byte[32] foreign_id;
        int steps;
    }

    int units = init_units;

    function add_one(int gen__glob_value): int {
        return(gen__glob_value + 1);
    }

    function units_are_valid(): bool {
        return(units >= 0);
    }

    entry hold() {
        require(OpAuthOutputCount(this.activeInputIndex) == 0);
        require(units_are_valid());
    }
}
`;

const ACTOR = /\bactor\s+([A-Za-z_][A-Za-z0-9_]*)/g;
const ENTRY = /\bentry\s+([A-Za-z_][A-Za-z0-9_]*)/g;
const APP = /\bapp\s+([A-Za-z_][A-Za-z0-9_]*)/g;

function names(text, pattern) {
  const found = [];
  for (const match of String(text || '').matchAll(pattern)) {
    if (!found.includes(match[1])) found.push(match[1]);
  }
  return found;
}

export function probeSource(source) {
  const text = String(source || '');
  const actors = names(text, ACTOR);
  const entries = names(text, ENTRY);
  const apps = names(text, APP);
  const argent = actors.length > 0 || /\bbecome\b/.test(text) || apps.length > 0 || /\bowns\b/.test(text);
  const trimmed = text.trim();
  const fixture = trimmed === ARGENT_COUNTER.trim()
    ? 'counter'
    : trimmed === ARGENT_ACCOUNT.trim()
      ? 'account'
      : trimmed === ARGENT_TARGET.trim()
        ? 'target'
        : '';
  const known = fixture !== '';
  if (argent) {
    const actorList = actors.length ? actors.join(', ') : 'none named';
    const entryList = entries.length ? entries.join(', ') : 'none named';
    const silver = fixture === 'counter'
      ? ARGENT_COUNTER_SILVER
      : fixture === 'account'
        ? ARGENT_ACCOUNT_SILVER
        : fixture === 'target'
          ? ARGENT_TARGET_SILVER
          : '';
    return {
      language: 'argent',
      compilesHere: known,
      known,
      fixture,
      title: fixture === 'account' ? 'Account' : fixture === 'counter' ? 'Counter' : fixture === 'target' ? 'Target' : '',
      bytes: fixture === 'account' ? 34 : fixture === 'counter' ? 189 : fixture === 'target' ? 36 : 0,
      designEntries: fixture === 'account' || fixture === 'target' ? ['hold'] : fixture === 'counter' ? ['merge', 'hold'] : entries,
      actors,
      entries,
      apps,
      silver,
      holdWitness: known ? ARGENT_HOLD_WITNESS : '',
      sentence: fixture === 'counter'
        ? `This is the checked-in Argent counter. Actors: ${actorList}. Entries: ${entryList}. argentc commit ${ARGENTC_COMMIT} lowered this file to the SilverScript below. Compile sends that SilverScript to the pinned compiler. Entry hold uses witness ${ARGENT_HOLD_WITNESS}. This page does not submit it. This page does not run argentc on other .ag files. This page does not fund the result and does not broadcast it.`
        : fixture === 'account'
          ? `This is the checked-in Argent account fixture. Actors: ${actorList}. Entries: ${entryList}. argentc commit ${ARGENTC_COMMIT} lowered the Account contract to the SilverScript below. The Batch contract in the same file is not compiled on this page. Compile sends the Account SilverScript to the pinned compiler. Entry hold uses witness ${ARGENT_HOLD_WITNESS}. This page does not submit it. This page does not run argentc on other .ag files. This page does not fund the result and does not broadcast it.`
          : fixture === 'target'
            ? `This is the checked-in Argent target fixture. Actors: ${actorList}. Entries: ${entryList}. argentc commit ${ARGENTC_COMMIT} lowered the Target contract to the SilverScript below. Foreign and Local in the same file are not compiled on this page. Compile sends the Target SilverScript to the pinned compiler. The redeem is 36 bytes. Entry hold uses witness ${ARGENT_HOLD_WITNESS}. This page does not submit it. This page does not run argentc on other .ag files. This page does not fund the result and does not broadcast it.`
            : `This is Argent. Actors: ${actorList}. Entries: ${entryList}. argentc commit ${ARGENTC_COMMIT} lowered the checked-in counter, the checked-in account fixture, and the checked-in target fixture. This page does not run argentc on other .ag files. This page does not fund a paste and does not build the runtime transaction.`,
    };
  }
  if (/pragma\s+silverscript\b/.test(text) || /\bcontract\s+[A-Za-z_]/.test(text)) {
    return {
      language: 'silverscript',
      compilesHere: true,
      known: false,
      actors: [],
      entries,
      apps: [],
      silver: text,
      sentence: 'This is SilverScript. Build can compile it with the pinned silverc. Argent is the layer that emits a file like this. This paste is not an Argent compile.',
    };
  }
  return {
    language: 'unknown',
    compilesHere: false,
    known: false,
    actors: [],
    entries: [],
    apps: [],
    silver: '',
    sentence: 'Paste Argent actor source, or SilverScript. This page does not guess.',
  };
}
