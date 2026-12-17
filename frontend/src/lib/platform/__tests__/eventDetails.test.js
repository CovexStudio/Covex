// the Details model every creator event page shows.
import { describe, it, expect } from 'vitest';
import { detailsFixture as project, OWNER, SCRIPT, STATE, SRC, hashOf } from './eventDetailsFixture.js';
import { buildEventDetails, scriptChecks, expectedLock, conditionText, payeeText, ctorText, exprText, tokenizeLine, utcText } from '../eventDetails.js';
import { stripComments } from '../stripComments.js';

describe('event details model', () => {
  it('shows every source as code only, whoever the creator is, and keeps the recorded file for the hash check', () => {
    const own = buildEventDetails({ ...project(), owner_address: 'kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm' }).contracts[0];
    expect(own.source).toBe(stripComments(SRC));
    expect(own.source).not.toMatch(/\/\/|\/\*/);
    expect(own.recordSource).toBe(SRC);
    const other = buildEventDetails({ ...project(), owner_address: 'kaspa:qother' }).contracts[0];
    expect(other.source).toBe(stripComments(SRC));
    expect(other.source).not.toMatch(/\/\/|\/\*/);
    expect(other.recordSource).toBe(SRC);
  });
  it('carries every contract source, constructor values with names, script facts and entries', () => {
    const d = buildEventDetails(project());
    expect(d.contracts).toHaveLength(1);
    const c = d.contracts[0];
    expect(c.recordSource).toBe(SRC);
    expect(c.source).toBe(stripComments(SRC));
    expect(c.file).toBe('Lock.sil');
    expect(c.ctor.map((a) => a.name)).toEqual(['init_owner', 'init_deadline']);
    expect(c.ctor[0]).toMatchObject({ hex: true, text: OWNER });
    expect(c.scriptBytes).toBe(SCRIPT.length / 2);
    expect(c.entries.map((e) => e.name)).toEqual(['take', 'push']);
    expect(c.entries[0].keyless).toBe(false);
    expect(c.entries[1].keyless).toBe(true);
    expect(c.entries[1].line).toBeGreaterThan(0);
    expect(c.roles).toContain('holds a root coin of this event');
    expect(c.summary.join(' ')).toMatch(/2 ways to spend/);
  });

  it('says the steps anyone can run in words, with declared status names and payees', () => {
    const d = buildEventDetails(project());
    expect(d.steps[0].when).toEqual(['deadline is at most the current DAA score', 'phase is 5 (Finished)']);
    expect(d.steps[0].pays[0].to).toBe('the wallet key held in the owner field');
    expect(d.steps[0].pays[0].value).toBe("the coin's value - the network fee");
    expect(d.steps[0].pays[1].to).toMatch(/^Lock \(kaspa:/);
    expect(d.steps[0].fee).toBe('0.03 KAS network fee, paid from the coin');
  });

  it('decodes followed coins, totals what is locked and reads DAA deadlines with a UTC estimate', () => {
    const tip = { daa: '600000000', at: Date.UTC(2026, 11, 5, 0, 0) };
    const d = buildEventDetails(project(), { tip, instances: [{ contract: 'Lock', covenant_id: '12'.repeat(32), txid: 'ef'.repeat(32), index: 0, value: '250000000', state_hex: STATE }, { contract: 'Lock', value: '5', unspent: false }] });
    expect(d.lockedSompi).toBe('250000000');
    const st = Object.fromEntries(d.coins[0].state.map((s) => [s.name, s]));
    expect(st.owner.hex).toBe(OWNER);
    expect(st.deadline.text).toBe("DAA 700000000 (about 2027-03-30 17:46 UTC)");
  });

  it('keeps the deploy log as revisions with UI reviews', () => {
    const d = buildEventDetails(project(), { history: [{ at: 1, event: 'project', rev: 1, digest: 'aa' }, { at: 2, event: 'site', version: 1, flags: ['app.js: asks for a secret'] }, { at: 3, event: 'site', version: 2, flags: [] }] });
    expect(d.revisions.map((r) => [r.kind, r.review])).toEqual([['deploy', ''], ['ui', 'flagged'], ['ui', 'passed']]);
    expect(d.ui.files[0]).toMatchObject({ name: 'index.html', size: 300 });
    expect(d.attesters[0]).toMatchObject({ label: 'signer-1', hash: 'sha256', source: 'https://data.example.org/a.json' });
  });

  it('checks the stored script against its hash and address, and names the lock a root must carry', () => {
    const p = project();
    expect(scriptChecks(p).Lock).toMatchObject({ hashOk: true, addressOk: true });
    const bad = project({ compiled: { Lock: { ...p.compiled.Lock, script_hash: '00'.repeat(32) } } });
    expect(scriptChecks(bad).Lock.hashOk).toBe(false);
    expect(expectedLock(p, { contract: 'Lock' })).toBe(`aa20${hashOf(SCRIPT)}87`);
    expect(expectedLock(p, { contract: 'Lock', state_hex: STATE })).toBe(`aa20${hashOf(`6b${STATE}6c7651`)}87`);
  });

  it('writes plain words without dashes or the banned word', () => {
    const d = buildEventDetails(project(), { history: [{ at: 1, event: 'project', rev: 1 }] });
    const text = JSON.stringify({ ...d, contracts: d.contracts.map((c) => ({ ...c, source: '' })) });
    expect(text).not.toMatch(/[\u2013\u2014]/);
    expect(text.toLowerCase()).not.toContain('template');
  });

  it('small helpers', () => {
    expect(ctorText({ kind: 'int', value: 7 }).text).toBe('7');
    expect(ctorText({ kind: 'bytes', value: [1, 255] })).toMatchObject({ text: '01ff', hex: true });
    expect(exprText('state.a*2+coin_daa')).toBe("a * 2 + the coin's DAA score");
    expect(conditionText({ left: 'state.stake', op: '>=', right: '300000000' })).toBe('stake is at least 300000000 sompi (3 KAS)');
    expect(payeeText('self')).toMatch(/same contract/);
    expect(payeeText(`key:${OWNER}`)).toBe(`the wallet key ${OWNER}`);
    const line = '    require(checkSig(s, owner)); // only the owner';
    expect(tokenizeLine(line).map((t) => t.t).join('')).toBe(line);
    expect(tokenizeLine(line).some((t) => t.c === 'kw' && t.t === 'require')).toBe(true);
    expect(tokenizeLine(line).at(-1)).toEqual({ t: '// only the owner', c: 'com' });
    expect(utcText(0)).toBe('');
    expect(utcText(1796421354)).toMatch(/ UTC$/);
  });
});

