// buildform G6 and G14: Deploy to Covex and the site editor work before a coin exists.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (p) => readFileSync(join(process.cwd(), p), 'utf8');
const pub = read('src/pages/StudioPublish.jsx');
const ide = read('src/pages/studio-ide/StudioIDE.jsx');
const panel = read('src/components/BuildReviewPanel.jsx');

describe('checks and coins before funding', () => {
  it('runs the checks without a wallet or a coin and lists every one', () => {
    expect(pub).toMatch(/data-testid="sp-run-checks" disabled=\{busy === 'test'\}/);
    expect(pub).toContain('data-testid="sp-check-list"');
    expect(pub).toContain('placeholderRoot(');
  });
  it('can fund a planned coin at deploy, before the publish signature', () => {
    expect(pub).toContain('data-testid="sp-plan-root"');
    const deploy = pub.slice(pub.indexOf('const deploy = async'));
    expect(deploy.indexOf('fundRootCoin(')).toBeGreaterThan(-1);
    expect(deploy.indexOf('fundRootCoin(')).toBeLessThan(deploy.indexOf('deployEvent('));
  });
  it('names a new event and an update differently', () => {
    expect(pub).toContain("projectId ? 'Update your event' : 'Put your event on Covex'");
  });
  it('lists every zip problem', () => {
    expect(pub).toContain('readZipReport');
    expect(ide).toContain('readZipReport');
  });
  it('opens a draft in the Studio editor and funds it in the deploy', () => {
    expect(panel).toContain('Design the interface first');
    expect(ide).toContain('readDraftCovenant(cid)');
    expect(ide).toContain('simulatedCoin(');
    const pubFn = ide.slice(ide.indexOf('const doPublish = async'));
    expect(pubFn.indexOf('fundRootCoin(')).toBeLessThan(pubFn.indexOf('deployEvent('));
  });
});
