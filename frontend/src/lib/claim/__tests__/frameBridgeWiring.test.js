// CC-47: the creator frame bridge exposes generic calls, and the host page routes them through
// runFrameCall (wallet review, engine check, then send). Source level pins, no DOM.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '../../../..');
const page = readFileSync(resolve(root, 'src/pages/CovenantInteractive.jsx'), 'utf8');
const bridge = readFileSync(resolve(root, 'public/custom-ui-bridge.js'), 'utf8');

describe('creator frame generic call bridge', () => {
  it('routes COVENANT_CALL and COVENANT_COIN_GET to the generic handlers', () => {
    expect(page).toMatch(/d\.type === 'COVENANT_CALL'\) \{\s*handleStudioCall\(d\)/);
    expect(page).toMatch(/d\.type === 'COVENANT_COIN_GET'\) \{\s*handleStudioCoin\(d\)/);
    expect(page).toContain("job.kind === 'call'");
  });
  it('builds calls only through runFrameCall with the connected wallet', () => {
    const body = page.slice(page.indexOf('const handleStudioCall'), page.indexOf('const handleStudioCoin'));
    expect(body).toContain('runFrameCall(req');
    expect(body).toContain('hostedWalletNeedsClick');
    expect(body).not.toMatch(/covenant\/broadcast/);
  });
  it('gives creator pages Covex.call and Covex.coin', () => {
    expect(bridge).toContain("covexReq('COVENANT_CALL'");
    expect(bridge).toContain("'COVENANT_CALLED'");
    expect(bridge).toContain("covexReq('COVENANT_COIN_GET'");
  });
});
