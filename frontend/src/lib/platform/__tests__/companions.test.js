// Companion contracts: extra contracts of an event whose coins are made by a main contract. They
// are compiled and shown, handed to the site, and never followed, rooted, listed or stepped.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { companionRows, isCompanion, followedNames, companionProblem, companionsOf, hashHex } from '../companions.js';
import { buildRecord, eventToFlow, parseSteps } from '../workbench.js';
import { METHODS } from '../bridge.js';
import { hintOutputs } from '../generated.js';
import { buildEventDetails } from '../eventDetails.js';

const SRC_A = 'pragma silverscript ^0.1.0;\ncontract Main(int a) {\n  entrypoint function go() { require(a == a); }\n}\n';
const SRC_B = 'pragma silverscript ^0.1.0;\ncontract Ticket(int b) {\n  entrypoint function use() { require(b == b); }\n}\n';
const int = (v) => ({ kind: 'int', value: v, data: v });

const record = () => ({
  name: 'Two contracts',
  contracts: [
    { name: 'Main', source: SRC_A, ctor_args: [int(1)] },
    { name: 'Ticket', source: SRC_B, ctor_args: [int(2)], companion_of: 'Main' },
  ],
  roots: [{ contract: 'Main', txid: 'a'.repeat(64), index: 0, covenant_id: 'c'.repeat(64) }],
  steps: [],
});
const compiledRow = (pre, suf, len) => ({
  code_prefix_hex: pre, code_suffix_hex: suf, state_len: len, state_offset: pre.length / 2,
  state_fields: [{ name: 'x', type: { kind: 'int' } }], entries: { use: { params: [] } },
  template_hash: 'ab'.repeat(32), script_hash: 's'.repeat(64), script_hex: `${pre}${'00'.repeat(len)}${suf}`,
  source_sha256: '1'.repeat(64), compiler_sha256: '2'.repeat(64), address: 'kaspa:pzmain',
});
const project = () => ({ id: 'ev1', record: record(), compiled: { Main: compiledRow('51', '75', 8), Ticket: compiledRow('52', '76', 8) } });

describe('companion contracts', () => {
  it('reads companions from the record', () => {
    const r = record();
    expect(companionRows(r).map((c) => c.name)).toEqual(['Ticket']);
    expect(isCompanion(r, 'Ticket')).toBe(true);
    expect(isCompanion(r, 'Main')).toBe(false);
    expect(followedNames(r)).toEqual(['Main']);
    expect(companionRows({})).toEqual([]);
  });

  it('flags companions that point nowhere, at themselves, at another companion, or leave no main', () => {
    expect(companionProblem([{ name: 'A' }, { name: 'B', companionOf: 'A' }])).toBe('');
    expect(companionProblem([])).toBe('');
    expect(companionProblem([{ name: 'A' }, { name: 'B', companionOf: 'Z' }])).toMatch(/B is a companion of Z/);
    expect(companionProblem([{ name: 'A' }, { name: 'B', companionOf: 'B' }])).toMatch(/B is a companion of B/);
    expect(companionProblem([{ name: 'A' }, { name: 'B', companionOf: 'A' }, { name: 'C', companionOf: 'B' }])).toMatch(/C is a companion of B/);
    expect(companionProblem([{ name: 'A', companionOf: 'B' }, { name: 'B', companionOf: 'A' }])).toBeTruthy();
  });

  it('hands the site every compiled fact of each companion, from the server compile', () => {
    const [t] = companionsOf(project());
    expect(t.name).toBe('Ticket');
    expect(t.companion_of).toBe('Main');
    expect(t.source).toBe(SRC_B);
    expect(t.ctor_args).toEqual([int(2)]);
    expect(t.code_prefix_hex).toBe('52');
    expect(t.code_suffix_hex).toBe('76');
    expect(t.state_len).toBe(8);
    expect(t.code_hash).toBe('ab'.repeat(32));
    expect(t.script_hex).toBe(`52${'00'.repeat(8)}76`);
    expect(companionsOf({ record: { contracts: [{ name: 'Main', source: SRC_A }] } })).toEqual([]);
    expect(companionsOf(null)).toEqual([]);
  });

  it('keeps companion_of through the record and back into the flow', () => {
    const rec = buildRecord({ name: 'x', summary: '', contracts: [{ name: 'Main', source: SRC_A, ctorArgs: [int(1)] }, { name: 'Ticket', source: SRC_B, ctorArgs: [int(2)], companionOf: 'Main' }], roots: [], kind: null, steps: [] });
    expect(rec.contracts[0].companion_of).toBeUndefined();
    expect(rec.contracts[1].companion_of).toBe('Main');
    const flow = eventToFlow({ id: 'ev1', record: rec });
    expect(flow.contracts[1].companionOf).toBe('Main');
    expect(flow.contracts[0].companionOf).toBeUndefined();
  });

  it('lets no step run on a companion coin', () => {
    const compiled = [
      { name: 'Main', facts: { entryAbi: { go: { params: [] } } } },
      { name: 'Ticket', companionOf: 'Main', facts: { entryAbi: { use: { params: [] } } } },
    ];
    expect(() => parseSteps(JSON.stringify([{ label: 'Use', contract: 'Ticket', entry: 'use', outputs: [] }]), compiled)).toThrow();
  });

  it('is a bridge method and part of the site kit', () => {
    expect(Object.keys(METHODS)).toContain('registry.companions');
    const kit = readFileSync(new URL('../../../../public/site-sdk/v1.js', import.meta.url), 'utf8');
    expect(kit).toMatch(/registry\.companions/);
    expect(kit).toMatch(/companion\(name\)|companion: /);
  });

  it('never hints a companion coin as a coin of the event', () => {
    const p = project();
    const redeemTicket = `52${'ab'.repeat(8)}76`;
    const redeemMain = `51${'cd'.repeat(8)}75`;
    const recall = (h) => ({ [`${'e'.repeat(64)}`]: redeemTicket, [`${'f'.repeat(64)}`]: redeemMain })[h] || '';
    const outs = [{ index: 0, script_public_key: `aa20${'e'.repeat(64)}87` }, { index: 1, script_public_key: `aa20${'f'.repeat(64)}87` }];
    const got = hintOutputs(p, outs, recall);
    expect(got.map((g) => g.contract)).toEqual(['Main']);
    expect(got[0].index).toBe(1);
  });

  it('gives the code hash as hex whether the compiler wrote bytes or hex', () => {
    expect(hashHex([0, 15, 255])).toBe('000fff');
    expect(hashHex('ABcd')).toBe('abcd');
    expect(hashHex([300])).toBe('');
    expect(hashHex(null)).toBe('');
    const p = project();
    p.compiled.Ticket.template_hash = Array.from({ length: 32 }, (_, i) => i);
    const hex = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0')).join('');
    expect(companionsOf(p)[0].code_hash).toBe(hex);
    expect(buildEventDetails(p).contracts.find((c) => c.name === 'Ticket').codeHash).toBe(hex);
  });

  it('shows the companion in Details with its role and source', () => {
    const d = buildEventDetails({ ...project(), owner_address: 'kaspa:qtest' });
    const t = d.contracts.find((c) => c.name === 'Ticket');
    expect(t.companionOf).toBe('Main');
    expect(t.source).toBe(SRC_B);
    expect(t.codeHash).toBe('ab'.repeat(32));
    expect(t.roles.join(' ')).toMatch(/companion of Main/);
    expect(d.contracts.find((c) => c.name === 'Main').companionOf).toBe('');
  });
});
