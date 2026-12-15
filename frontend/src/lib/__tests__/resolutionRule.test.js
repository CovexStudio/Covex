// Owner t296u: the signature rule's result settings. Generator, reader, plain words, Details and the
// review sentence. The engine suite (54 cases on the Toccata engine) lives with the build notes.
import { describe, it, expect } from 'vitest';
import { checkResolution, renderResolutionContract, applyResolution, readResolution, DEFAULT_RESOLUTION } from '../resolutionRule.js';
import { describeResolution, signedForm } from '../resolutionWords.js';
import { applyBuildFunction } from '../buildFunctions.js';
import { buildEventDetails } from '../platform/eventDetails.js';
import { resultStepText } from '../resolutionStep.js';
import FX from './resolution.fixture.json';

const FULL = { attest: 'value', signers: 3, needed: 2, agree: 'close', toleranceBps: 50, decimals: 4, min: '1', max: '1000000', fromDaa: '1000', window: '600', conflictNeeded: 1, onConflict: 'backup', backupSigners: 3, backupNeeded: 2, bondKas: '5', refundDaa: '50000' };
const gen = (x) => renderResolutionContract(checkResolution(x).settings);
const BAD = /[\u2013\u2014]|template|\u2022/i;

describe('result settings', () => {
  it('leave the plain Oracle rule exactly as before', () => {
    expect(applyBuildFunction('', 'oracle', {})).toContain('require(checkSig(oracleSig, oracle));');
    expect(applyBuildFunction('', 'oracle', { resolution: { ...DEFAULT_RESOLUTION } })).toContain('require(checkSig(oracleSig, oracle));');
  });
  it('write a value rule with every piece', () => {
    const src = applyBuildFunction('', 'oracle', { resolution: FULL });
    for (const e of ['res_post', 'res_finalize', 'res_conflict', 'res_challenge', 'res_backup', 'res_refund']) expect(src).toContain(`entry ${e}(`);
    expect(src).toContain('require(this.ageDaa >= RES_WINDOW);');
    expect(src).toContain('require(tx.daa >= RES_REFUND_DAA);');
    expect(src).toContain('checkMsgSig(');
    expect(src).not.toMatch(BAD);
  });
  it('only write what is chosen', () => {
    const src = gen({ attest: 'value', signers: 2, needed: 2 });
    expect(src).toContain('entry res_post(');
    expect(src).not.toContain('entry res_finalize(');
    expect(src).not.toContain('entry res_refund(');
    expect(src).not.toContain('entry res_backup(');
  });
  it('refuse settings that cannot work', () => {
    expect(checkResolution({ attest: 'value', signers: 3, needed: 4 }).ok).toBe(false);
    expect(checkResolution({ attest: 'value', signers: 8, needed: 1 }).ok).toBe(false);
    expect(checkResolution({ ...FULL, refundDaa: '' }).error).toMatch(/refund DAA/);
    expect(checkResolution({ ...FULL, min: '5', max: '4' }).ok).toBe(false);
    expect(checkResolution({ ...FULL, window: '4294967296' }).ok).toBe(false);
  });
  it('read back what was written, and notice hand edits', () => {
    const src = gen(FULL);
    const r = readResolution(src);
    expect(r.matches).toBe(true);
    expect(r.settings.signers).toBe(3);
    expect(r.settings.window).toBe(600n);
    expect(readResolution(src.replace('require(this.ageDaa >= RES_WINDOW);', '')).matches).toBe(false);
    expect(readResolution('contract X() { entry a() { require(true); } }')).toBeNull();
  });
  it('merge into a creator contract and keep its own state', () => {
    const own = 'pragma silverscript ^0.1.0;\n\ncontract Line(pubkey hi, int line) {\n    int round = 7;\n\n    entry touch() {\n        require(round == 7);\n    }\n}\n';
    const m = applyResolution(own, { attest: 'value', signers: 2, needed: 2, window: '10', conflictNeeded: 1, refundDaa: '99' });
    expect(m.ok).toBe(true);
    expect(m.source).toContain('contract Line(pubkey hi, int line, pubkey res_signer_1');
    expect(m.source).toContain('entry touch()');
    expect(m.source).toContain('res_bond: bond, round: round });');
    expect(readResolution(m.source).matches).toBe(true);
    expect(applyResolution(m.source, { attest: 'value', signers: 1, needed: 1 }).ok).toBe(false);
  });
  it('explain itself in plain words with DAA and a UTC estimate', () => {
    const rows = describeResolution(checkResolution(FULL).settings, { base: { daa: 1000, ms: Date.UTC(2027, 0, 1) } });
    const text = rows.map((r) => `${r.label} ${r.text}`).join(' ');
    expect(text).not.toMatch(BAD);
    expect(text).toContain('2 of them must sign values no more than 50 basis points');
    expect(text).toContain('DAA score 1,000 (about 1 Jan 2027, 00:00 UTC)');
    expect(text).toContain('600 DAA (about');
    expect(text).toContain('never for being too late');
    expect(text).toContain('5 KAS bond');
    expect(text).toContain('The signers only sign.');
    expect(signedForm(821, 4)).toBe('0.0821');
  });
});

describe('Details and review', () => {
  const project = { id: 'p', record: { name: 'Test', contracts: [{ name: 'Resolution', source: FX.source, ctor_args: FX.ctor_args }] }, compiled: { Resolution: FX.compiled } };
  it('Details explains the signer set, window and fallbacks', () => {
    const d = buildEventDetails(project);
    const r = d.contracts[0].resolution;
    expect(r.matches).toBe(true);
    const labels = r.rows.map((x) => x.label);
    for (const l of ['Signers', 'What they sign', 'Challenge window', 'Backup signers', 'Refunds', 'Who settles it']) expect(labels).toContain(l);
    expect(r.rows.find((x) => x.label === 'Signers').keys.every((k) => /^[0-9a-f]{64}$/.test(k.value))).toBe(true);
    expect(r.rows.find((x) => x.label === 'What they sign').text).toContain('"test-attest:"');
  });
  it('the review names a post and a bond challenge', () => {
    const post = resultStepText({ inputs: [{ signature_script_hex: FX.post, redeem_hex: FX.redeem }] }, project);
    expect(post).toContain('posts a signed result (0.0820, 0.0821)');
    const ch = resultStepText({ inputs: [{ signature_script_hex: FX.challenge, redeem_hex: FX.posted }] }, project);
    expect(ch).toContain('challenges the posted result 0.0820 and adds a 5 KAS bond');
    expect(`${post} ${ch}`).not.toMatch(BAD);
    expect(resultStepText({ inputs: [] }, { record: { contracts: [] } })).toBe('');
  });
});

import { daaSpan } from '../resolutionWords.js';
describe('daaSpan', () => {
  it('drops a zero seconds tail', () => {
    expect(daaSpan(600)).not.toMatch(/ 00 s/);
    expect(daaSpan(600)).toMatch(/^600 DAA \(about /);
  });
});
