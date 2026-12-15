import { describe, expect, it } from 'vitest';
import { exportProject, importProject } from './covenantProjectFile.js';

describe('covenant project file', () => {
  it('round trips a family and keeps the file closed', () => {
    const contracts = [
      { title: 'Vault', source: 'contract Vault { }' },
      { title: 'Spend', source: 'contract Spend { }' },
    ];
    const text = exportProject(contracts);
    const parsed = JSON.parse(text);
    expect(parsed).toEqual({
      kind: 'covex-covenant-family',
      version: 1,
      deploys: false,
      fundable: false,
      contracts,
    });
    expect(importProject(text)).toEqual({ ok: true, contracts });
  });

  it('omits a missing or empty source on export', () => {
    const text = exportProject([
      { title: 'Kept', source: 'contract Kept { }' },
      { title: 'Dropped' },
      { title: 'Blank', source: '' },
    ]);
    const parsed = JSON.parse(text);
    expect(parsed.contracts).toEqual([{ title: 'Kept', source: 'contract Kept { }' }]);
    expect(parsed.deploys).toBe(false);
    expect(parsed.fundable).toBe(false);
    expect(JSON.parse(exportProject([])).contracts).toEqual([]);
  });

  it('defaults a missing title to Contract', () => {
    const text = JSON.stringify({
      kind: 'covex-covenant-family',
      version: 1,
      contracts: [{ source: 'contract Plain { }' }],
    });
    expect(importProject(text)).toEqual({
      ok: true,
      contracts: [{ title: 'Contract', source: 'contract Plain { }' }],
    });
  });

  it('rejects invalid JSON', () => {
    expect(importProject('{')).toEqual({ ok: false, error: 'Invalid JSON.' });
  });

  it('rejects the wrong kind', () => {
    const text = JSON.stringify({
      kind: 'other-file',
      version: 1,
      contracts: [{ source: 'contract A { }' }],
    });
    expect(importProject(text)).toEqual({ ok: false, error: 'Wrong kind.' });
  });

  it('rejects the wrong version', () => {
    const text = JSON.stringify({
      kind: 'covex-covenant-family',
      version: 2,
      contracts: [{ source: 'contract A { }' }],
    });
    expect(importProject(text)).toEqual({ ok: false, error: 'Wrong version.' });
  });

  it('keeps a page design closed and omits it when absent', () => {
    const contracts = [{ title: 'Counter', source: 'contract Counter { }' }];
    const page = {
      title: 'Counter',
      sentence: 'This page describes the covenant. It does not send KAS.',
      bytes: 189,
      buttons: [{ label: 'merge' }, { label: 'hold' }],
      publishes: true,
    };
    const text = exportProject(contracts, page);
    const loaded = importProject(text);
    expect(loaded.page.publishes).toBe(false);
    expect(loaded.page.buttons.map((button) => button.label)).toEqual(['merge', 'hold']);
    expect(JSON.parse(exportProject(contracts)).page).toBeUndefined();
  });

  it('rejects a contracts value that is not an array', () => {
    const text = JSON.stringify({
      kind: 'covex-covenant-family',
      version: 1,
      contracts: { source: 'contract A { }' },
    });
    expect(importProject(text)).toEqual({ ok: false, error: 'Contracts must be an array.' });
  });
});
