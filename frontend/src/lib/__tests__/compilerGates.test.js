import { describe, expect, it } from 'vitest';
import { applyBuildFunction } from '../buildFunctions.js';
import { buildConstructorArgs, constructorArgsReady } from '../silverContract.js';

// The C1-C6 sources. Live calls stay off unless COVEX_LIVE_COMPILE=1, so a
// normal unit run does not hit the public compiler.

const API = process.env.COVEX_API || 'https://covex.studio/api';
const LIVE = process.env.COVEX_LIVE_COMPILE === '1';
const OWNER = 'a6d6092ddefaa01458cbd3017333c740197db0a5de534d03bda4f0758550d628';
const IMAGE = 'ab'.repeat(32);

const DEADLINE_ONE = 'contract Deadline() { entry withdraw() { require(tx.daa >= 560000000); } }';
const VESTING_ONE = 'contract Vesting() { entry withdraw() { require(this.ageDaa >= 2592000); } }';
const CONST_ONE = 'contract Const() { int constant LIMIT = 1000; entry spend(int amount) { require(amount <= LIMIT); } }';
const DSL = 'Covenant Demo';
const BROKEN = 'Broken(';
const DEADLINE_PRETTY = `pragma silverscript ^0.1.0;

contract Deadline() {
    entry withdraw() {
        require(tx.daa >= 560000000);
    }
}
`;
const VESTING_PRETTY = `pragma silverscript ^0.1.0;

contract Vesting() {
    entry withdraw() {
        require(this.ageDaa >= 2592000);
    }
}
`;
const CONST_PRETTY = `pragma silverscript ^0.1.0;

contract Const() {
    int constant LIMIT = 1000;

    entry spend(int amount) {
        require(amount <= LIMIT);
    }
}
`;
const AGE = `pragma silverscript ^0.1.0;

contract Age() {
    entry spend() {
        require(this.age >= 1);
    }
}
`;
const OWNED = `pragma silverscript ^0.1.0;

contract Owned(pubkey owner) {
    entry spend(sig s) {
        require(checkSig(s, owner));
    }
}
`;
const BLAKE_BAD = `pragma silverscript ^0.1.0;

contract Bad() {
    entry spend(byte[32] pre) {
        require(blake2b(pre) == byte[32](0x${IMAGE}));
    }
}
`;

const pause = () => new Promise((resolve) => setTimeout(resolve, 450));

async function compile(source, extra) {
  await pause();
  const response = await fetch(`${API}/compile`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://covex.studio',
    },
    body: JSON.stringify({ source, ...extra }),
  });
  const data = await response.json();
  return { status: response.status, data };
}

describe('compiler gate sources', () => {
  it('keeps compile ready when the contract has no constructor', () => {
    expect(constructorArgsReady([], {})).toBe(true);
  });

  it('waits for a pubkey constructor before compile is ready', () => {
    const params = [{ type: 'pubkey', name: 'owner' }];
    expect(constructorArgsReady(params, {})).toBe(false);
    expect(constructorArgsReady(params, { owner: '' })).toBe(false);
    expect(constructorArgsReady(params, { owner: OWNER })).toBe(true);
  });

  it('encodes a pubkey constructor as bytes', () => {
    const built = buildConstructorArgs(
      [{ type: 'pubkey', name: 'owner' }],
      { owner: OWNER },
      'portable',
    );
    expect(built.errors).toBeUndefined();
    expect(built.args).toHaveLength(1);
    expect(built.args[0].kind).toBe('bytes');
    expect(built.args[0].value).toHaveLength(32);
    expect(built.args[0].kind).not.toBe('pubkey');
  });

  it('emits blake2b of a byte array compared with a byte[32] image', () => {
    const source = applyBuildFunction('', 'blake2b', { image: IMAGE });
    expect(source).toContain('byte[] pre');
    expect(source).toContain(`blake2b(pre) == byte[32](0x${IMAGE})`);
    expect(source).not.toContain('byte[32] pre');
  });

  describe.skipIf(!LIVE)('live compiler', () => {
    it('covers the one-line sources, the pretty sources, and the refusal sources', async () => {
      const deadline = await compile(DEADLINE_ONE);
      expect(deadline.data.success, 'HTTP '+deadline.status+' · '+(deadline.data.compiler_message||deadline.data.error||'deadline')).toBe(true);
      expect(deadline.data.language).toBe('silverscript');
      expect(deadline.data.bytecode_len).toBe(29);
      expect(deadline.data.compiler_message || '').toBe('');

      const vesting = await compile(VESTING_ONE);
      expect(vesting.data.success).toBe(true);
      expect(vesting.data.bytecode_len).toBe(28);

      const named = await compile(CONST_ONE);
      expect(named.data.success).toBe(true);
      expect(named.data.bytecode_len).toBe(26);

      const dsl = await compile(DSL);
      expect(dsl.status).toBe(400);
      expect(dsl.data.success).toBe(false);
      expect(dsl.data.compiler_message).toContain('No Outcome branch was found');

      const prettyDeadline = await compile(DEADLINE_PRETTY);
      expect(prettyDeadline.data.success).toBe(true);
      expect(prettyDeadline.data.bytecode_len).toBe(29);
      const prettyVesting = await compile(VESTING_PRETTY);
      expect(prettyVesting.data.success).toBe(true);
      expect(prettyVesting.data.bytecode_len).toBe(28);
      const prettyConst = await compile(CONST_PRETTY);
      expect(prettyConst.data.success).toBe(true);
      expect(prettyConst.data.bytecode_len).toBe(26);

      for (const [compact, formatted] of [[deadline, prettyDeadline], [vesting, prettyVesting], [named, prettyConst]]) {
        expect(compact.data.script_hex).toMatch(/^[a-f0-9]+$/);
        expect(compact.data.script_hex).toBe(formatted.data.script_hex);
        expect(compact.data.p2sh_script_hex).toBe(formatted.data.p2sh_script_hex);
      }

      const blake = await compile(BLAKE_BAD);
      expect(blake.data.success).toBe(false);
      expect(blake.data.compiler_message).toContain("blake2b() argument 'data' expects byte[], got byte[32]");

      const bytes = buildConstructorArgs(
        [{ type: 'pubkey', name: 'owner' }],
        { owner: OWNER },
        'portable',
      ).args;
      const owned = await compile(OWNED, { constructor_args: bytes });
      expect(owned.data.success).toBe(true);
      expect(owned.data.bytecode_len).toBe(56);

      const pubkeyKind = await compile(OWNED, {
        constructor_args: [{ kind: 'pubkey', value: OWNER, data: OWNER }],
      });
      expect(pubkeyKind.data.success).toBe(false);
      expect(pubkeyKind.data.compiler_message).toContain('unknown variant `pubkey`');

      const missing = await compile(OWNED);
      expect(missing.data.compiler_message).toContain('declares 1 constructor parameter(s) but 0 were supplied');
      expect(missing.data.compiler_message).not.toContain('not SilverScript');

      const broken = await compile(BROKEN);
      expect(broken.data.compiler_message).toContain('not SilverScript');
      expect(broken.data.compiler_message).not.toContain('constructor parameter');

      const age = await compile(AGE);
      expect(age.data.compiler_message).toContain('undefined identifier: this');
      expect(age.data.compiler_message).toContain('this.ageDaa');
    }, 30000);
  });
});
