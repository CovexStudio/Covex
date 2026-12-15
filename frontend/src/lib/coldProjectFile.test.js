import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { exportProject } from './covenantProjectFile.js';
import { parseColdProject } from './coldProjectFile.js';

const CLOSED = 'This file does not deploy and does not fund.';
const SCRIPT = readFileSync(
  fileURLToPath(new URL('../../tools/cold-recovery/family-project.js', import.meta.url)),
  'utf8',
);
const TEMPLATE = readFileSync(
  fileURLToPath(new URL('../../tools/cold-recovery/covex-cold-recovery.template.html', import.meta.url)),
  'utf8',
);

function family(contracts, extra = {}) {
  return JSON.stringify({
    kind: 'covex-covenant-family',
    version: 1,
    deploys: false,
    fundable: false,
    contracts,
    ...extra,
  });
}

describe('cold project file', () => {
  it('lists each title and says the file does not deploy or fund', () => {
    const text = exportProject([
      { title: 'Vault', source: 'contract Vault { }' },
      { title: 'Spend', source: 'contract Spend { }' },
    ]);
    expect(parseColdProject(text)).toEqual({
      ok: true,
      titles: ['Vault', 'Spend'],
      report: `Vault\nSpend\n${CLOSED}`,
    });
  });

  it('defaults a missing title to Contract and keeps an empty source', () => {
    const parsed = parseColdProject(family([
      { source: 'contract Plain { }' },
      { title: 'Blank', source: '' },
    ]));
    expect(parsed).toEqual({
      ok: true,
      titles: ['Contract', 'Blank'],
      report: `Contract\nBlank\n${CLOSED}`,
    });
  });

  it('still refuses to deploy or fund when the file says otherwise', () => {
    const parsed = parseColdProject(family(
      [{ title: 'Vault', source: 'contract Vault { }' }],
      { deploys: true, fundable: true },
    ));
    expect(parsed.ok).toBe(true);
    expect(parsed.report.endsWith(CLOSED)).toBe(true);
  });

  it('does not return a private key or a seed', () => {
    const parsed = parseColdProject(family([
      { title: 'Vault', source: 'contract Vault { }', privateKey: 'secret-key', seed: 'secret-seed' },
    ], { privateKey: 'file-key', seed: 'file-seed' }));
    const packed = JSON.stringify(parsed);
    expect(parsed.ok).toBe(true);
    expect(packed).not.toContain('secret-key');
    expect(packed).not.toContain('secret-seed');
    expect(packed).not.toContain('file-key');
    expect(packed).not.toContain('file-seed');
    expect(packed).not.toContain('privateKey');
  });

  it('rejects invalid JSON, the wrong kind, the wrong version, a bad contract list, and a missing source', () => {
    expect(parseColdProject('{')).toEqual({ ok: false, error: 'Invalid JSON.', report: 'Invalid JSON.' });
    expect(parseColdProject('[]').error).toBe('Invalid JSON.');
    expect(parseColdProject(JSON.stringify({
      kind: 'other-file',
      version: 1,
      contracts: [{ source: 'contract A { }' }],
    })).error).toBe('Wrong kind.');
    expect(parseColdProject(JSON.stringify({
      kind: 'covex-covenant-family',
      version: 2,
      contracts: [{ source: 'contract A { }' }],
    })).error).toBe('Wrong version.');
    expect(parseColdProject(JSON.stringify({
      kind: 'covex-covenant-family',
      version: 1,
      contracts: { source: 'contract A { }' },
    })).error).toBe('Contracts must be an array.');
    expect(parseColdProject(family([{ title: 'No source' }])).error).toBe('Each contract needs a source.');
  });

  it('keeps those sentences in the classic script, which is not a module', () => {
    const errors = [
      'Invalid JSON.',
      'Wrong kind.',
      'Wrong version.',
      'Contracts must be an array.',
      'Each contract needs a source.',
      CLOSED,
      'Contract',
    ];
    for (const sentence of errors) expect(SCRIPT).toContain(sentence);
    expect(SCRIPT).not.toMatch(/^\s*(import|export)\b/m);
    expect(SCRIPT).toContain('familyProjectFile');
    expect(SCRIPT).toContain('familyProjectReport');
    expect(SCRIPT).not.toMatch(/privateKey|mnemonic|seedPhrase/);
  });

  it('points the cold page at the classic script and a report element', () => {
    expect(TEMPLATE).toContain('<script src="family-project.js"></script>');
    expect(TEMPLATE).toContain('id="familyProjectFile"');
    expect(TEMPLATE).toContain('id="familyProjectReport"');
  });
});
