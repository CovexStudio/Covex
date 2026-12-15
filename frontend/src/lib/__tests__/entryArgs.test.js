import { describe, expect, it } from 'vitest';
import { checkArgValue, defaultEntryButtonText, humanEntryLabel, lockStateView, parseArgType, stateFieldsFromCompile, stateFieldsFromSource, typeLabel, typeText } from '../entryArgs.js';
import { validateButtonLabel } from '../studioLabels.js';

describe('R1-G7 typed arguments', () => {
  it('keeps the full ABI type', () => {
    expect(typeText({ kind: 'fixed_bytes', len: 9 })).toBe('fixed_bytes(9)');
    expect(typeText({ kind: 'dynamic_array', item: { kind: 'struct', name: 'State' } })).toBe('array(State)');
    expect(typeText({ kind: 'dynamic_array', item: { kind: 'sig' } })).toBe('array(sig)');
    expect(typeText({ kind: 'pubkey' })).toBe('pubkey');
    expect(parseArgType('fixed_bytes(9)')).toEqual({ kind: 'fixed_bytes', len: 9 });
    expect(parseArgType('array(State)')).toEqual({ kind: 'array', item: { kind: 'state' }, len: null });
    expect(parseArgType('byte[32]')).toEqual({ kind: 'fixed_bytes', len: 32 });
    expect(typeText({ kind: 'byte' })).toBe('fixed_bytes(1)');
    expect(parseArgType('byte')).toEqual({ kind: 'fixed_bytes', len: 1 });
    expect(typeLabel('byte')).toBe('1 byte as hex');
    expect(typeLabel('array(pubkey)')).toBe('list of public key, 32 bytes');
  });
  it('checks each kind', () => {
    expect(checkArgValue('int', '12').ok).toBe(true);
    expect(checkArgValue('int', '1.5').ok).toBe(false);
    expect(checkArgValue('bool', 'true').ok).toBe(true);
    expect(checkArgValue('pubkey', 'ab'.repeat(32)).ok).toBe(true);
    expect(checkArgValue('pubkey', 'ab'.repeat(31)).reason).toBe('Enter exactly 32 bytes (64 hex characters).');
    expect(checkArgValue('datasig', 'cd'.repeat(64)).ok).toBe(true);
    expect(checkArgValue('fixed_bytes(9)', '00'.repeat(9)).ok).toBe(true);
    expect(checkArgValue('sig', '')).toEqual({ ok: true, value: '', wallet: true });
    expect(checkArgValue('array(int)', ['1', '2'])).toEqual({ ok: true, value: ['1', '2'] });
    expect(checkArgValue('array(int,2)', ['1']).ok).toBe(false);
    const fields = [{ name: 'amount', type: 'int' }, { name: 'owner', type: 'fixed_bytes(32)' }];
    expect(checkArgValue('array(State)', [{ amount: '5', owner: '11'.repeat(32) }], fields)).toEqual({ ok: true, value: [{ amount: '5', owner: '11'.repeat(32) }] });
    expect(checkArgValue('State', { amount: 'x' }, fields).reason).toBe('amount: Enter a whole number.');
  });
});

describe('R1-G8 readable entry names', () => {
  it('reads generated names as the policy function', () => {
    expect(humanEntryLabel('__covenant_entrypoint_auth_increment', { cov_decl_to_abi: { increment: '__covenant_entrypoint_auth_increment' } })).toMatchObject({ label: 'Increment', role: 'policy', raw: '__covenant_entrypoint_auth_increment' });
    expect(humanEntryLabel('__covenant_entrypoint_auth_increment').label).toBe('Increment');
    expect(humanEntryLabel('__leader_transfer', { cov_decl_to_abi: { transfer: '__leader_transfer' } })).toMatchObject({ label: 'Transfer', role: 'leader' });
    expect(humanEntryLabel('__delegate')).toMatchObject({ label: 'Companion input', role: 'delegate' });
    expect(humanEntryLabel('handOver').label).toBe('Hand over');
  });
});

describe('R2-G1 default button text passes the label rule', () => {
  it('falls back to Run <entry> for a refused name', () => {
    for (const name of ['settle', 'refund', 'lock', '__leader_transfer', 'handOver', 'door1']) {
      const text = defaultEntryButtonText(name);
      expect(validateButtonLabel(text).ok, `${name} -> ${text}`).toBe(true);
    }
    expect(defaultEntryButtonText('handOver')).toBe('Hand over');
  });
});

describe('R1-G11 state view', () => {
  it('reads state fields from source and compile', () => {
    const src = 'pragma silverscript ^0.1.0;\ncontract Stepper(int initStep, pubkey initHolder) {\n    int step = initStep;\n    pubkey holder = initHolder;\n    entry advance(sig s) {\n        int x = 1;\n    }\n}';
    expect(stateFieldsFromSource(src)).toEqual([{ name: 'step', type: 'int' }, { name: 'holder', type: 'pubkey' }]);
    expect(stateFieldsFromCompile({ fields: [{ name: 'cells', type: { kind: 'fixed_bytes', len: 16 } }, { name: 'turn', type: { kind: 'int' } }] })).toEqual([{ name: 'cells', type: 'fixed_bytes(16)' }, { name: 'turn', type: 'int' }]);
  });
  it('decodes the prefix into named rows', () => {
    // 6b, int 7 (08 + 8 LE bytes), 4 bytes 01020304, 6c, then OP_TRUE.
    const redeem = '6b' + '08' + '0700000000000000' + '04' + '01020304' + '6c' + '51';
    const view = lockStateView({ redeemHex: redeem, fields: [{ name: 'amount', type: 'int' }, { name: 'mark', type: 'fixed_bytes(4)' }], span: { offset: 1, len: 14 } });
    expect(view.ok).toBe(true);
    expect(view.rows).toEqual([{ name: 'amount', type: 'int', value: '7' }, { name: 'mark', type: 'fixed_bytes(4)', value: '01020304' }]);
    expect(lockStateView({ redeemHex: '51' }).ok).toBe(false);
  });
});
