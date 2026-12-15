import { beforeEach, describe, expect, it } from 'vitest';
import { claimLockAddress, claimScriptId, loadClaimSite, localCovenantFromClaim } from './claimSite.js';
import { builderReadinessPercent } from './communityReadiness.js';
import { addLockToPage, covenantPageDocument, entryNames, entryShapes, pageLockRows, saveExternalClaimPage, savePoolEventPage, saveScriptPage } from './covenantPage.js';
import { loadDraft, saveDraft } from './studioDraft.js';

const SOURCE = `contract Vault() {
  entry open() {
    require(tx.outputs.length == 1);
  }
}`;

beforeEach(() => {
  const map = new Map();
  globalThis.localStorage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    get length() { return map.size; },
    key: (index) => [...map.keys()][index] ?? null,
  };
});

describe('covenant page', () => {
  it('starts a compiled script page empty and keeps the entry names for the tools', () => {
    const page = covenantPageDocument({
      source: SOURCE,
      address: 'kaspa:qqexample',
      tools: [{ label: 'Open' }],
    });
    expect(page.content).toEqual([]);
    expect(page.zones || {}).toEqual({});
    expect(entryNames(SOURCE)).toEqual(['open']);
    expect(entryShapes(SOURCE)).toEqual([{ name: 'open', args: [] }]);
    const saved = saveScriptPage({ source: SOURCE, scriptHex: '51' });
    expect(saved.ok).toBe(true);
    expect(loadDraft(saved.id).data.content).toEqual([]);
    expect(localCovenantFromClaim(loadClaimSite(saved.id)).entries).toEqual([{ name: 'open', args: [] }]);
  });

  it('keeps a script page and a program page with no address, both empty', () => {
    const saved = saveScriptPage({ source: SOURCE, scriptHex: '51', tools: [] });
    expect(saved.ok).toBe(true);
    expect(saved.id).toBe(claimScriptId('51'));
    expect(saved.address).toBe(claimLockAddress('51'));
    expect(saved.address.startsWith('kaspa:')).toBe(true);
    const row = localCovenantFromClaim(loadClaimSite(saved.id));
    expect(row.id_kind).toBe('script');
    expect(row.local_only).toBe(true);
    expect(loadDraft(saved.id).data.content).toEqual([]);
    const template = saveScriptPage({
      source: '#[covenant]\ncontract Line() { entry keep() {} }',
      scriptHex: '61',
    });
    expect(template.ok).toBe(true);
    expect(template.address).toBe('');
    expect(template.id).toBe(claimScriptId('61'));
    const program = localCovenantFromClaim(loadClaimSite(template.id));
    expect(program.id_kind).toBe('program');
    expect(program.address).toBe('');
    expect(program.p2sh_address).toBe('');
    expect(program.entries.map((entry) => entry.name)).toEqual(['keep']);
    const templateDraft = loadDraft(template.id).data;
    expect(templateDraft.content).toEqual([]);
    expect(JSON.stringify(templateDraft)).not.toContain('kaspa:');
  });

  it('keeps the creator draft when the same script is saved again', () => {
    const saved = saveScriptPage({ source: SOURCE, scriptHex: '51' });
    const mine = { root: { props: {} }, content: [{ type: 'Heading', props: { id: 'Heading-1', text: 'Mine' } }] };
    saveDraft(saved.id, mine);
    saveScriptPage({ source: SOURCE, scriptHex: '51' });
    expect(loadDraft(saved.id).data.content.map((block) => block.type)).toEqual(['Heading']);
  });

  it('opens an empty page for a redeem that was not funded on this site', () => {
    const saved = saveExternalClaimPage({
      redeemHex: '51',
      name: 'Outside lock',
      description: 'Built somewhere else.',
    });
    expect(saved.ok).toBe(true);
    expect(saved.id).toBe(claimScriptId('51'));
    expect(saved.address.startsWith('kaspa:')).toBe(true);
    expect(loadDraft(saved.id).data.content).toEqual([]);
    expect(loadClaimSite(saved.id).name).toBe('Outside lock');
    const again = saveExternalClaimPage({ redeemHex: '51', name: 'Changed' });
    expect(again.id).toBe(saved.id);
    expect(loadDraft(saved.id).data.content).toEqual([]);
    const missing = saveExternalClaimPage({});
    expect(missing.ok).toBe(false);
  });

  it('lists a second lock beside this one, places nothing, and puts no cap on locks', () => {
    const clock = saveScriptPage({
      source: 'contract Clock() { entry timeout() { require(tx.outputs.length == 1); } }',
      scriptHex: '51',
    });
    const move = saveScriptPage({
      source: 'contract Move() { entry step(sig s) { require(tx.outputs.length == 1); } }',
      scriptHex: '52',
    });
    const added = addLockToPage(clock.id, move.id);
    expect(added.ok).toBe(true);
    expect(added.locks).toHaveLength(1);
    expect(loadDraft(clock.id).data.content).toEqual([]);
    expect(addLockToPage(clock.id, clock.id).ok).toBe(false);
    expect(addLockToPage(clock.id, move.id).ok).toBe(false);
    const covenant = localCovenantFromClaim(loadClaimSite(clock.id));
    expect(covenant.locks).toHaveLength(1);
    const rows = pageLockRows(covenant, { amountKas: null });
    expect(rows.map((row) => row.address)).toEqual([claimLockAddress('51'), claimLockAddress('52')]);
    expect(rows.map((row) => row.amount_kas)).toEqual([null, null]);
    expect(rows[1].script_hash).toBe(claimScriptId('52'));
    expect(rows[1].entries.map((entry) => entry.name)).toEqual(['step']);
    for (let i = 0; i < 20; i += 1) {
      const extra = saveScriptPage({ source: `contract X${i}() { entry go() {} }`, scriptHex: `${(0x10 + i).toString(16)}51` });
      addLockToPage(clock.id, extra.id);
    }
    const full = localCovenantFromClaim(loadClaimSite(clock.id));
    expect(full.locks).toHaveLength(21);
    expect(pageLockRows(full)).toHaveLength(22);
  });

  it('saves a two-pool event script with an empty page and its own entries', () => {
    const event = savePoolEventPage({ redeemHex: '53' });
    expect(event.ok).toBe(true);
    expect(loadDraft(event.id).data.content).toEqual([]);
    const row = localCovenantFromClaim(loadClaimSite(event.id));
    expect(row.entries.map((entry) => entry.name)).toEqual(['settle', 'refund']);
    expect(JSON.stringify(loadDraft(event.id).data)).not.toContain('High Table');
    const other = saveScriptPage({
      source: 'contract Seat() { entry hold() { require(tx.outputs.length == 1); } }',
      scriptHex: '54',
    });
    const added = addLockToPage(event.id, other.id);
    expect(added.ok).toBe(true);
    expect(loadDraft(event.id).data.content).toEqual([]);
  });

  it('counts the builder as complete only when all nine parts are present', () => {
    expect(builderReadinessPercent(9)).toBe(100);
    expect(builderReadinessPercent(8)).toBe(88);
  });
});
