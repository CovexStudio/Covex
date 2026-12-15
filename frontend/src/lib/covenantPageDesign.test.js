import { describe, expect, it } from 'vitest';
import { bindingState, designFor, pageHtml, preparePageButton } from './covenantPageDesign.js';
import { rememberPost } from './testnetPost.js';
import { exportProject } from './covenantProjectFile.js';

describe('covenant page design', () => {
  it('builds a script-free preview for the counter entries', () => {
    const design = designFor({ title: 'Counter', entries: ['merge', 'hold'], bytes: 189 });
    const html = pageHtml(design);
    expect(design.publishes).toBe(false);
    expect(html).toContain('<h1>Counter</h1>');
    expect(html).toContain('does not send KAS');
    expect(html).toContain('>Merge two counters</button>');
    expect(html).toContain('>Hold this counter</button>');
    expect(html).toContain('Entry merge');
    expect(html).toContain('Entry hold');
    expect(html).toContain('189 bytes');
    expect(html).not.toContain('<script');
  });

  it('keeps the keep button off until the id is indexed and the entry has a witness', () => {
    const id = '07'.repeat(32);
    const absent = preparePageButton({ entry: 'keep', covenantId: id, index: {} });
    expect(absent.enabled).toBe(false);
    expect(absent.broadcast).toBe(false);
    expect(absent.reason).toContain('not in the index');
    expect(absent.reason).toContain('does not send KAS');
    const saved = rememberPost({}, {
      covenantId: id,
      txId: 'ab'.repeat(32),
      scriptHash: 'cd'.repeat(32),
      address: 'kaspa:qqexample',
    });
    const noBuilder = preparePageButton({ entry: 'touch', covenantId: id, index: saved.store });
    expect(noBuilder.enabled).toBe(false);
    expect(noBuilder.reason).toContain('no tested witness');
    const pingOff = preparePageButton({ entry: 'ping', covenantId: id, index: {} });
    expect(pingOff.enabled).toBe(false);
    expect(pingOff.reason).toContain('not in the index');
    const ping = preparePageButton({ entry: 'ping', covenantId: id, index: saved.store });
    expect(ping.enabled).toBe(true);
    expect(ping.witnessHex).toBe('0481876f37');
    expect(ping.broadcast).toBe(false);
    expect(ping.fundable).toBe(false);
    expect(ping.publishes).toBe(false);
    expect(ping.reason).toContain('does not submit it');
    expect(ping.reason).toContain('does not send KAS');
    const noWallet = preparePageButton({ entry: 'keep', covenantId: id, index: saved.store, walletReady: false });
    expect(noWallet.enabled).toBe(false);
    expect(noWallet.reason).toContain('wallet path');
    const ready = preparePageButton({ entry: 'keep', covenantId: id, index: saved.store });
    expect(ready.enabled).toBe(true);
    expect(ready.signed).toBe(false);
    expect(ready.broadcast).toBe(false);
    expect(ready.publishes).toBe(false);
    expect(ready.witnessHex).toBe('08e80300000000000004249d2ebf');
    expect(ready.sighashHex).toMatch(/^[0-9a-f]{64}$/);
    expect(ready.reason).toContain('does not send KAS');
    expect(ready.reason).toContain('does not submit it');
    const html = pageHtml(designFor({ title: 'Amount', entries: ['keep'], bytes: 710 }), {
      covenantId: id,
      index: saved.store,
    });
    expect(html).toContain('>Keep the amount</button>');
    expect(html).not.toContain('<button type="button" disabled>Keep the amount</button>');
    expect(html).not.toContain('<script');
    const off = pageHtml(designFor({ title: 'Amount', entries: ['keep'] }));
    expect(off).toContain('<button type="button" disabled>Keep the amount</button>');
    expect(off).toContain('does not send KAS');
    const file = JSON.parse(exportProject([{ title: 'Amount', source: 'contract Amount() { entry main() { require(true); } }' }], {
      title: 'Amount',
      publishes: true,
      buttons: [{ label: 'keep' }],
    }));
    expect(file.page.publishes).toBe(false);
    expect(file.deploys).toBe(false);
    expect(file.fundable).toBe(false);
  });

  it('names the three binding states and enables only an indexed witness', () => {
    const id = '07'.repeat(32);
    const none = bindingState({ entry: 'move', covenantId: id, index: {} });
    expect(none.state).toBe('no-witness');
    expect(none.enabled).toBe(false);
    expect(none.reason).toContain('no tested witness');
    expect(none.reason).toContain('does not send KAS');
    const waiting = bindingState({ entry: 'keep', covenantId: id, index: {} });
    expect(waiting.state).toBe('witness-not-indexed');
    expect(waiting.enabled).toBe(false);
    expect(waiting.reason).toContain('not indexed');
    const saved = rememberPost({}, {
      covenantId: id,
      txId: 'ab'.repeat(32),
      scriptHash: 'cd'.repeat(32),
      address: 'kaspa:qqexample',
    });
    const ready = bindingState({ entry: 'keep', covenantId: id, index: saved.store });
    expect(ready.state).toBe('indexed-ready');
    expect(ready.enabled).toBe(true);
    expect(ready.submitted).toBe(false);
    expect(ready.sighashHex).toMatch(/^[0-9a-f]{64}$/);
    expect(ready.feeSompi).toBe(0);
    const file = JSON.parse(exportProject([{ title: 'Amount', source: 'contract Amount() { entry main() { require(true); } }' }], {
      title: 'Amount',
      publishes: true,
      buttons: [{ label: 'keep' }],
    }));
    expect(file.page.publishes).toBe(false);
  });

  it('drops a script tag typed into the title', () => {
    const html = pageHtml(designFor({ title: '<script>alert(1)</script>', entries: [] }));
    expect(html).not.toContain('<script');
  });
});
