// Owner t296u: the signature rule's settings panel renders both modes and its plain summary.
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ResultSettings, { budgetFor } from '../ResultSettings.jsx';

describe('ResultSettings', () => {
  it('starts on the spend, as the rule always did', () => {
    const html = renderToStaticMarkup(<ResultSettings value={undefined} onChange={() => {}} />);
    expect(html).toContain('What the signers sign');
    expect(html).toContain('data-result-settings="spend"');
    expect(html).not.toContain('Challenge window');
  });
  it('shows every option for a value with a window', () => {
    const html = renderToStaticMarkup(<ResultSettings value={{ attest: 'value', signers: 3, needed: 2, window: '600', onConflict: 'backup', backupSigners: 3, backupNeeded: 2, bondKas: '5', refundDaa: '700000000' }} onChange={() => {}} scriptBytes={17000} />);
    for (const t of ['How many must agree', 'Challenge window (DAA)', 'Signers on another value that stop it', 'Challenger bond (KAS)', 'Backup signers who must agree', 'What the covenant will do', 'res_final()', 'compute budget']) expect(html).toContain(t);
    expect(html).not.toMatch(/[\u2013\u2014]|template/i);
  });
  it('says what is wrong in plain words', () => {
    const html = renderToStaticMarkup(<ResultSettings value={{ attest: 'value', signers: 3, needed: 2, window: '600', onConflict: 'backup', backupSigners: 3, backupNeeded: 2 }} onChange={() => {}} />);
    expect(html).toContain('needs a refund DAA score');
  });
  it('budgets cover the measured units', () => {
    expect(budgetFor(17391, 3) * 10000).toBeGreaterThan(406775);
    expect(budgetFor(35577, 5) * 10000).toBeGreaterThan(716910);
    expect(budgetFor(17391, 0) * 10000).toBeGreaterThan(104987);
  });
});
