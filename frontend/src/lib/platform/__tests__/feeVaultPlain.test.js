// a plain script vault (no covenant id) as the creator fee vault.
import { describe, it, expect } from 'vitest';
import { detailsFixture as project } from './eventDetailsFixture.js';
import { buildEventDetails } from '../eventDetails.js';
import { buildRecord, plainVaultName, feeVaultChoice, argHex, eventToFlow } from '../workbench.js';

const H = 'b3f6554436459d2a'.padEnd(64, '0');
const contracts = [
  { name: 'Lobby', source: 'contract Lobby() {}', ctorArgs: [{ kind: 'bytes', value: Array.from({ length: 32 }, (_, i) => parseInt(H.slice(i * 2, i * 2 + 2), 16)) }] },
  { name: 'Game', source: 'contract Game() {}', ctorArgs: [], companionOf: 'Lobby' },
  { name: 'FeeVault', source: 'contract FeeVault() {}', ctorArgs: [] },
];
const roots = [{ contract: 'Lobby', txid: 'a'.repeat(64), index: 0, covenant_id: 'c'.repeat(64) }];

describe('plain script fee vault', () => {
  it('reads the contract name of a plain vault choice', () => {
    expect(plainVaultName('contract:FeeVault')).toBe('FeeVault');
    expect(plainVaultName('c'.repeat(64))).toBe('');
    expect(plainVaultName('')).toBe('');
  });
  it('writes fee_vault with an empty covenant id for a plain vault', () => {
    const rec = buildRecord({ name: 'E', summary: '', contracts, roots, feeVault: 'contract:FeeVault' });
    expect(rec.fee_vault).toEqual({ contract: 'FeeVault', covenant_id: '' });
  });
  it('never names a companion or an unknown contract as the vault', () => {
    expect(buildRecord({ name: 'E', contracts, roots, feeVault: 'contract:Game' }).fee_vault).toBeUndefined();
    expect(buildRecord({ name: 'E', contracts, roots, feeVault: 'contract:Nope' }).fee_vault).toBeUndefined();
  });
  it('keeps covenant vaults as before', () => {
    expect(buildRecord({ name: 'E', contracts, roots, feeVault: 'c'.repeat(64) }).fee_vault).toEqual({ contract: 'Lobby', covenant_id: 'c'.repeat(64) });
  });
  it('loads a stored record back into the same choice', () => {
    expect(feeVaultChoice({ contract: 'FeeVault', covenant_id: '' })).toBe('contract:FeeVault');
    expect(feeVaultChoice({ contract: 'Lobby', covenant_id: 'c'.repeat(64) })).toBe('c'.repeat(64));
    expect(feeVaultChoice(null)).toBe('');
  });
  it('reads bytes constructor values as hex', () => {
    expect(argHex(contracts[0].ctorArgs[0])).toBe(H);
    expect(argHex(H)).toBe(H);
    expect(argHex({ kind: 'int', value: 200 })).toBe('');
  });
  it('Details show the address of a plain vault', () => {
    const p = project();
    const name = p.record.contracts[0].name;
    const d = buildEventDetails({ ...p, record: { ...p.record, fee_vault: { contract: name, covenant_id: '' } } });
    expect(d.feeVault.contract).toBe(name);
    expect(d.feeVault.plain).toBe(true);
    expect(d.feeVault.address).toBe(p.compiled[name].address);
  });
  it('a stored plain vault survives an update round trip', () => {
    const p = project();
    const name = p.record.contracts[0].name;
    const flow = eventToFlow({ ...p, record: { ...p.record, fee_vault: { contract: name, covenant_id: '' } } });
    expect(flow.meta.feeVault).toBe('contract:' + name);
  });
});
