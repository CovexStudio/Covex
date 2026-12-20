import { describe, it, expect } from 'vitest';
import { verifyUpdateLink } from '../studio-ide/publicationRoot.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p) => readFileSync(join(process.cwd(), p), 'utf8');
const pub = read('src/pages/StudioPublish.jsx');
const ide = read('src/pages/studio-ide/StudioIDE.jsx');
const panel = read('src/components/BuildReviewPanel.jsx');

describe('checks for updating an already funded event', () => {
  it('runs the checks without a wallet, using only existing outputs', () => {
    expect(pub).toMatch(/data-testid="sp-run-checks" disabled=\{busy === 'test'\}/);
    expect(pub).toContain('data-testid="sp-check-list"');
    expect(pub).toContain('roots.length > 0 && roots.every');
    expect(pub).toContain('recordDigest(proposed)');
    expect(pub).not.toContain('placeholderRoot');
  });
  it('updates authorize publication only and cannot fund before signing', () => {
    expect(pub).not.toMatch(/fundRoot|planRoot|sp-plan-root|sp-fund-at-deploy|signTransaction|broadcastTransaction|rootForm\.kas|planned\.length/);
    expect(pub).toContain('signMessage: wallet.signMessage');
    expect(pub).toContain('deployEvent({ isCurrent, record: rec, projectId,');
    expect(pub).toContain('setRoots(flow.roots)');
    expect(pub).toContain('verifyUpdateLink(contract?.facts');
  });
  it('requires the loaded event ID and refuses an unfunded update', () => {
    expect(pub).toContain('Update your event');
    expect(pub).not.toContain('Put your event on Covex');
    expect(pub).toContain('if (!projectId || projectId !== updateParam) return');
    expect(pub).toContain('flow.id !== p.id || !flow.roots.length');
  });
  it('links only the verified existing output and leaves the index untouched', async () => {
    const txid = 'ab'.repeat(32);
    const facts = { contract:'Vault', address:'test', spk:'aa20'+'12'.repeat(32)+'87' };
    const coin = {txid, index:4, daa:42, script:facts.spk, amount:'120000000'};
    const link = (row, index=4) => verifyUpdateLink(facts,'Vault',txid,index,'',async()=>({checked:true,coins:[row]}));
    await expect(link(coin)).resolves.toEqual({contract:'Vault',txid,index:4,covenant_id:''});
    for (const patch of [{index:3},{txid:'fe'.repeat(32)},{script:'51'},{unspent:false},{reorged:true},{covenant_id:'ef'.repeat(32)}]) {
      await expect(link({...coin,...patch})).rejects.toThrow(/verify/);
    }
    await expect(link(coin,65536)).rejects.toThrow(/output index/);
  });
  it('lists every zip problem', () => {
    expect(pub).toContain('readZipReport');
    expect(ide).toContain('readZipReport');
  });
  it('reviews old drafts in Build and requires a verified root for publication', () => {
    const draft = read('src/pages/studio-ide/DraftFunding.jsx');
    expect(panel).not.toContain('Design the interface first');
    expect(draft).toContain('readDraftCovenant(id)');
    expect(draft).toContain('compileForFunding(');
    expect(draft).toContain('<BuildCustomFund');
    expect(draft).not.toContain('deployEvent(');
    expect(ide).toContain('verifiedRoot(');
    expect(ide).toContain('deployEvent(');
    expect(ide).not.toContain('fundRootCoin(');
  });
});
