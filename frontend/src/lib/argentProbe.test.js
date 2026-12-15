import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ARGENT_ACCOUNT, ARGENT_ACCOUNT_SILVER, ARGENT_COUNTER, ARGENT_COUNTER_CTOR, ARGENT_HOLD_WITNESS, ARGENT_TARGET, ARGENT_TARGET_SILVER, ARGENTC_COMMIT, holdTagBody, holdTagReading, probeSource } from './argentProbe.js';
import { resolveSilverc } from './testPinnedBinaries.js';

const SILVERC = resolveSilverc();

describe.skipIf(!SILVERC)('argent tester', () => {
  it('recognizes the checked-in counter and keeps its lowered SilverScript', () => {
    const probe = probeSource(ARGENT_COUNTER);
    expect(probe.language).toBe('argent');
    expect(probe.actors).toEqual(['Counter']);
    expect(probe.entries).toEqual(['merge', 'hold']);
    expect(probe.apps).toEqual(['Test']);
    expect(probe.known).toBe(true);
    expect(probe.compilesHere).toBe(true);
    expect(probe.silver).toContain('contract Counter(int init_count)');
    expect(ARGENTC_COMMIT).toBe('0cf5b30b3e9c443bea378cab9175c3638092ef94');
    expect(probe.sentence).toContain(ARGENTC_COMMIT);
    expect(probe.sentence).toContain('lowered this file');
    expect(probe.sentence).toContain('does not run argentc');
    expect(probe.sentence).toContain('does not fund');
    expect(probe.sentence).toContain('does not broadcast');
    expect(probe.holdWitness).toBe(ARGENT_HOLD_WITNESS);
    expect(probe.sentence).toContain('does not submit it');
  });

  it('recognizes the checked-in account fixture and refuses Batch on this page', () => {
    const probe = probeSource(ARGENT_ACCOUNT);
    expect(probe.known).toBe(true);
    expect(probe.fixture).toBe('account');
    expect(probe.compilesHere).toBe(true);
    expect(probe.silver).toBe(ARGENT_ACCOUNT_SILVER);
    expect(probe.silver).toContain('contract Account(int init_balance)');
    expect(probe.silver).not.toContain('contract Batch');
    expect(probe.bytes).toBe(34);
    expect(probe.designEntries).toEqual(['hold']);
    expect(probe.sentence).toContain('not compiled on this page');
    expect(probe.sentence).toContain(ARGENT_HOLD_WITNESS);
    expect(probe.sentence).toContain('does not fund');
    expect(probe.sentence).toContain('does not broadcast');
    const dir = mkdtempSync(join(tmpdir(), 'argent-account-'));
    writeFileSync(join(dir, 'source.sil'), ARGENT_ACCOUNT_SILVER);
    writeFileSync(join(dir, 'ctor.json'), JSON.stringify([{ kind: 'int', value: 0, data: 0 }]));
    execFileSync(SILVERC, [
      join(dir, 'source.sil'), '--constructor-args', join(dir, 'ctor.json'), '-o', join(dir, 'out.json'),
    ], { stdio: 'pipe' });
    const doc = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
    const bytes = doc.contracts.Account.compiled.bytecode;
    expect(bytes.length).toBe(34);
    expect(doc.contracts.Account.entries.hold.dispatch_tag).toBe('c5350aa3');
  });

  it('recognizes the checked-in target fixture and leaves Foreign and Local off this page', () => {
    const probe = probeSource(ARGENT_TARGET);
    expect(probe.known).toBe(true);
    expect(probe.fixture).toBe('target');
    expect(probe.bytes).toBe(36);
    expect(probe.silver).toBe(ARGENT_TARGET_SILVER);
    expect(probe.silver).toContain('contract Target(int init_units)');
    expect(probe.silver).not.toContain('contract Foreign');
    expect(probe.silver).not.toContain('contract Local');
    expect(probe.sentence).toContain('not compiled on this page');
    expect(probe.sentence).toContain('does not submit');
    expect(probe.sentence).toContain('does not fund');
    const dir = mkdtempSync(join(tmpdir(), 'argent-target-'));
    writeFileSync(join(dir, 'source.sil'), ARGENT_TARGET_SILVER);
    writeFileSync(join(dir, 'ctor.json'), JSON.stringify(ARGENT_COUNTER_CTOR));
    execFileSync(SILVERC, [
      join(dir, 'source.sil'), '--constructor-args', join(dir, 'ctor.json'), '-o', join(dir, 'out.json'),
    ], { stdio: 'pipe' });
    const doc = JSON.parse(readFileSync(join(dir, 'out.json'), 'utf8'));
    expect(doc.contracts.Target.compiled.bytecode.length).toBe(36);
    expect(doc.contracts.Target.entries.hold.dispatch_tag).toBe('c5350aa3');
  });

  it('asks about the hold tag without a node url and does not call it an accept', () => {
    const body = holdTagBody(ARGENT_TARGET_SILVER);
    expect(body.entry).toBe('hold');
    expect(body.witness_hex).toBe(ARGENT_HOLD_WITNESS);
    expect(body).not.toHaveProperty('node_url');
    expect(body).not.toHaveProperty('outputs');
    expect(JSON.stringify(body)).not.toContain('covenant-submit');
    const reading = holdTagReading({
      engineAccepted: false,
      submitted: false,
      broadcast: false,
      indexed: false,
      witnessHex: ARGENT_HOLD_WITNESS,
      reason: 'This is the hold dispatch tag. It is not an engine accept.',
    });
    expect(reading.engineAccepted).toBe(false);
    expect(reading.submitted).toBe(false);
    expect(reading.witnessHex).toBe(ARGENT_HOLD_WITNESS);
    expect(reading.reason).toContain('not an engine accept');
  });

  it('recognizes SilverScript without calling it an Argent compile', () => {
    const probe = probeSource('pragma silverscript ^0.1.0;\n\ncontract Vault() {\n    entry spend() { require(true); }\n}\n');
    expect(probe.language).toBe('silverscript');
    expect(probe.compilesHere).toBe(true);
    expect(probe.sentence).toContain('not an Argent compile');
  });

  it('refuses an Argent file that is not the checked-in counter', () => {
    const probe = probeSource('actor Other owns S {\n    entry go() emits none { require(true); }\n}\n');
    expect(probe.language).toBe('argent');
    expect(probe.compilesHere).toBe(false);
    expect(probe.known).toBe(false);
    expect(probe.sentence).toContain(ARGENTC_COMMIT);
    expect(probe.sentence).toContain('checked-in target fixture');
    expect(probe.sentence).toContain('does not run argentc on other .ag files');
  });

  it('does not guess an empty paste', () => {
    const probe = probeSource('   ');
    expect(probe.language).toBe('unknown');
    expect(probe.compilesHere).toBe(false);
  });
});
