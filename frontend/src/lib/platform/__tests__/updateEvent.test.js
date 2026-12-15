// Owner bug 2026-12-04: Update on an event loaded nothing and compiled empty sources (POST /api/compile
// answered 400 missing source), because the owner list leaves sources out. Update must read the full
// stored event, load everything, and compile only the loaded sources.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { eventToFlow, buildRecord } from '../workbench.js';

const full = {
  id: 'ab'.repeat(32),
  record: {
    name: 'Board event', summary: 'Two players', listed: true,
    contracts: [{ name: 'Table', source: 'contract Table(int a) {}', ctor_args: [{ kind: 'int', value: 1 }] }, { name: 'Vault', source: 'contract Vault() {}', ctor_args: [] }],
    roots: [{ contract: 'Table', txid: 'cd'.repeat(32), index: 0, covenant_id: 'ef'.repeat(32) }],
    kind: { slug: 'board-1a2b3c', title: 'Tables', instance: 'Table', action: 'Join', fields: [{ key: 'v', label: 'Stake', from: 'value', format: 'kas' }], phases: { field: 'state:p', open: [0], live: [1], done: [2] } },
    steps: [{ contract: 'Table', entry: 'end' }],
    attesters: [],
    fee_vault: null,
  },
};
const listShaped = { id: full.id, record: { ...full.record, contracts: full.record.contracts.map(({ name }) => ({ name })) } };

describe('Update an event', () => {
  it('refuses a list shaped event (no sources) instead of compiling empty sources', () => {
    expect(() => eventToFlow(listShaped)).toThrow(/no source for Table/);
  });

  it('loads every contract with source and constructor values, the coins and the details', () => {
    const f = eventToFlow(full);
    expect(f.id).toBe(full.id);
    expect(f.contracts.map((c) => [c.name, c.source, c.ctorArgs.length])).toEqual([['Table', 'contract Table(int a) {}', 1], ['Vault', 'contract Vault() {}', 0]]);
    expect(f.contracts.every((c) => c.useJson && JSON.parse(c.json))).toBe(true);
    expect(f.roots).toEqual([{ contract: 'Table', txid: 'cd'.repeat(32), index: 0, covenant_id: 'ef'.repeat(32) }]);
    expect(f.meta.name).toBe('Board event');
    expect(JSON.parse(f.meta.steps)).toEqual(full.record.steps);
    expect(f.kind.slug).toBe('board-1a2b3c');
    expect(f.kind.open).toBe('0');
  });

  it('round trips: the loaded flow rebuilds the same contracts, roots and kind', () => {
    const f = eventToFlow(full);
    const rec = buildRecord({ ...f.meta, steps: full.record.steps, contracts: f.contracts, roots: f.roots, kind: f.kind });
    expect(rec.contracts.map((c) => [c.name, c.source, c.ctor_args])).toEqual(full.record.contracts.map((c) => [c.name, c.source, c.ctor_args]));
    expect(rec.roots).toEqual(full.record.roots);
    expect(rec.kind.slug).toBe(full.record.kind.slug);
  });

  it('Studio reads the full event before it loads or compiles anything', () => {
    const src = readFileSync(path.resolve(__dirname, '../../../pages/StudioPublish.jsx'), 'utf8');
    const body = src.slice(src.indexOf('const loadEvent = async'), src.indexOf('const compile = async'));
    const iGet = body.indexOf('await getProject(p.id)');
    const iFlow = body.indexOf('eventToFlow(full)');
    const iSet = body.indexOf('setContracts(flow.contracts)');
    const iCompile = body.indexOf('postCompile(');
    expect(iGet).toBeGreaterThan(-1);
    expect(iGet).toBeLessThan(iFlow);
    expect(iFlow).toBeLessThan(iSet);
    expect(iSet).toBeLessThan(iCompile);
    expect(body).toContain('setProjectId(flow.id)');
    expect(src).toContain("data-flow-mode={workspace ? 'workspace' : projectId ? 'update' : 'new'}");
  });
});
