// Owner t237: Build is the one editor. Deploy's Write new code opens Build; Build's Continue to deploy
// hands the compiled source and constructor values to Deploy; Edit in Build goes back into the event.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { saveDeployDraft, readDeployDraft, readBuildForDeploy, saveHandoff, handoffFrom, startBuildEdit, readBuildEdit, clearBuildEdit, deployPathOf } from '../publishHandoff.js';

const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const ID = 'ab'.repeat(32);

describe('Build to Deploy', () => {
  it('a compiled draft carries source, constructor values and contract, nothing secret', () => {
    const s = mem();
    expect(saveDeployDraft({ source: 'contract A(int x) {}', constructorArgs: [{ kind: 'int', value: 2 }], contract: 'A' }, s)).toBe(true);
    const d = readDeployDraft(s);
    expect(Object.keys(d).sort()).toEqual(['artifact', 'constructor_args', 'contract', 'edit', 'saved_at', 'source']);
    expect(d.constructor_args).toEqual([{ kind: 'int', value: 2 }]);
    expect(saveDeployDraft({ source: '  ' }, s)).toBe(false);
  });
  it('Deploy takes the newer of the funded handoff and the compiled draft', async () => {
    const s = mem();
    saveHandoff(handoffFrom({ source: 'old', scriptHash: 'cd'.repeat(32) }), s);
    await new Promise((r) => setTimeout(r, 5));
    saveDeployDraft({ source: 'new' }, s);
    expect(readBuildForDeploy(s).source).toBe('new');
  });
  it('an edit names the event and goes back to it', () => {
    const s = mem();
    startBuildEdit({ eventId: ID, index: 1, contract: 'Game' }, s);
    const e = readBuildEdit(s);
    expect(deployPathOf(e)).toBe(`/studio/publish?from=build&update=${ID}`);
    expect(deployPathOf(null)).toBe('/sandbox?step=fund');
    clearBuildEdit(s);
    expect(readBuildEdit(s)).toBe(null);
  });
  it('Deploy has no editor for new code and Build has Continue to deploy', () => {
    const sp = readFileSync(path.resolve(__dirname, '../../../pages/StudioPublish.jsx'), 'utf8');
    const step = sp.slice(sp.indexOf('id="covenant"'), sp.indexOf("id=\"coins\""));
    expect(step).not.toContain('<ContractCard');
    expect(step).toContain('<CompiledCard');
    expect(sp).toContain('>Edit in Build<');
    expect(sp).toContain("navigate('/sandbox')");
    const sb = readFileSync(path.resolve(__dirname, '../../../pages/Sandbox.jsx'), 'utf8');
    expect(sb).toContain('<BuildContinue compiled={compiled} source={code}');
  });
});
