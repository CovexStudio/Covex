import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { visitorTapped } from '../CreatorEventPage.jsx';

const frame = { tagName: 'IFRAME' };

describe('event page opens the wallet only after a tap in the event', () => {
  it('no frame focus means no wallet', () => {
    expect(visitorTapped(frame, { activeElement: { tagName: 'BODY' } }, { userActivation: { isActive: true } })).toBe(false);
  });
  it('frame focus without a fresh activation means no wallet', () => {
    expect(visitorTapped(frame, { activeElement: frame }, { userActivation: { isActive: false } })).toBe(false);
  });
  it('frame focus with a fresh activation opens the wallet', () => {
    expect(visitorTapped(frame, { activeElement: frame }, { userActivation: { isActive: true } })).toBe(true);
  });
  it('no frame at all means no wallet', () => {
    expect(visitorTapped(null, { activeElement: frame }, {})).toBe(false);
  });
  it('wallet.address and wallet.connect both check for the tap', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'CreatorEventPage.jsx'), 'utf8');
    expect(src).toMatch(/if \(!visitorTapped\(frameRef\.current\)\) throw new Error\('Connect a wallet first\.'\)/);
    expect(src).toMatch(/'wallet\.connect': async \(\) => \{\s*if \(!walletRef\.current\?\.address && !visitorTapped\(frameRef\.current\)\)/);
  });
});

describe('Copy on a hash stays inside its row', () => {
  it('ChainId.css drops the inline margin from the site wide Copy rule', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', '..', 'components', 'ChainId.css'), 'utf8');
    expect(css).toMatch(/html body button\.cvx-id-copy \{ margin-inline: 0 !important; \}/);
  });
});
