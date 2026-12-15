import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { METHODS } from '../bridge.js';

const page = readFileSync(new URL('../../../sites/CreatorEventPage.jsx', import.meta.url), 'utf8');
const sdk = readFileSync(new URL('../../../../public/site-sdk/v1.js', import.meta.url), 'utf8');

describe('Studio phase 1 and 2 reach the creator page and the site kit', () => {
  it('the page mounts the wallet, net and store handlers and tells the site about wallet changes', () => {
    expect(page).toContain("...walletHandlers(");
    expect(page).toContain("...netHandlers(");
    expect(page).toContain("...storeHandlers(");
    expect(page).toContain("stop.emit('wallet'");
  });
  it('every new bridge method has a call in the site kit', () => {
    for (const m of ['wallet.info', 'wallet.connect', 'net.get', 'store.get', 'store.set', 'store.delete', 'store.keys']) {
      expect(Object.keys(METHODS)).toContain(m);
      expect(sdk).toContain(`'${m}'`);
    }
  });
});
