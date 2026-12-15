// CC-POLISH-CONNECT4 (grokbot2): labelled ids on one line in the live state panel, and the hero
// board left out wherever the hero is one column.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { creatorOf } from '../siteKinds.js';

const SRC = (p) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('connect4 polish', () => {
  it('the live state panel lists Opened by, Coin and Covenant on their own lines', () => {
    const site = SRC('CovenantSite.jsx');
    expect(site).toMatch(/<dl className="cs-ids">/);
    expect(site).toMatch(/<dt>Coin<\/dt>/);
    expect(site).toMatch(/<dt>Covenant<\/dt>/);
    expect(site).not.toMatch(/\{', '\}covenant <ChainId/);
    expect(creatorOf('connect4', { state: { p1_pk: 'ab'.repeat(32) } })).toBe('ab'.repeat(32));
  });
  it('ids stay on one line and the hero board hides below 1024 px', () => {
    const css = SRC('eventLayout.css');
    expect(css).toMatch(/\.cs-ids dd \{[^}]*white-space: nowrap;/);
    expect(css).toMatch(/@media \(max-width: 1023px\) \{\s*\.cs-site\[data-site-kind\] \.cs-hero-boarded \.cs-hero-board \{ display: none; \}/);
  });
});
