// CC-POLISH-SWITCH (grokbot2): the switch list shows when each heir can be paid, the Check in tab
// shows real switches (no browser clock), the DAA ticker never runs backwards, the back button does
// not float over text on phones, and the theme is a one line switch.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { nextDeadline, lobbyRow } from '../siteKinds.js';
import { SITE_THEME_MODE, siteThemeOf, siteAccentOf, COVEX_ACCENT } from '../siteTheme.js';

const SRC = (p) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const row = (extra = {}) => ({
  covenant_id: 'ab'.repeat(32), kind: 'dead_switch', placement: 'active',
  current_coin: { value_sompi: 2009400000, tx_id: 'cd'.repeat(32), address: 'kaspa:x', index: 0 },
  state: { interval: 25920000, holder_pk: 'f6'.repeat(32), heir_pk: '99'.repeat(32) }, ...extra,
});

describe('switch deadline', () => {
  it('is the coin block DAA score plus the interval, once the coin DAA is known', () => {
    expect(nextDeadline('dead_switch', row(), 610000000)).toBe(null);
    expect(nextDeadline('dead_switch', row({ coin_daa: 609551866 }), 610000000)).toEqual(['Heir can be paid from', 635471866]);
    expect(nextDeadline('dead_switch', row({ coin_daa: 609551866, placement: 'finished' }), 610000000)).toBe(null);
  });

  it('the list row carries the deadline as DAA score with a UTC estimate', () => {
    const l = lobbyRow('dead_switch', row({ coin_daa: 609551866 }), 610000000);
    expect(l.time).toMatch(/^Heir can be paid from, DAA score 635,471,866/);
    expect(l.time).toMatch(/UTC/);
    expect(l.stake).toMatch(/^20\.09\d* KAS in$/);
  });
});

describe('switch page source', () => {
  const site = SRC('CovenantSite.jsx');
  it('has no browser countdown on the Check in tab', () => {
    expect(site).not.toMatch(/function PracticeSwitch/);
    expect(site).not.toMatch(/A 60 second interval here/);
    expect(site).toMatch(/<SwitchCheckIn game=\{game\} daa=\{daa\} onStart=\{onStart\} \/>/);
  });
  it('reads each armed coin block DAA score from the node and labels the ids', () => {
    expect(site).toMatch(/function useCoinDaa\(rows, enabled\)/);
    expect(site).toMatch(/\/address\/\$\{encodeURIComponent\(c\.address\)\}\/utxos/);
    expect(site).toMatch(/\{sw \? 'Holder' : 'Opened by'\}/);
    expect(site).toMatch(/<SwitchSummary rows=\{\[\.\.\.open, \.\.\.live\]\}/);
  });
  it('wears its theme through siteTheme.js', () => {
    expect(site).toMatch(/data-site-kind=\{kind\} data-theme=\{siteThemeOf\(kind\)\}/);
    expect(SRC('SiteExploreCard.jsx')).toMatch(/data-theme=\{siteThemeOf\(kind\)\}/);
    expect(SRC('eventLayout.css')).not.toMatch(/\[data-theme/);
  });
  it('the back button scrolls away on phones', () => {
    expect(SRC('SiteBackBar.css')).toMatch(/@media \(max-width: 767px\)[\s\S]*\.cs-backbar[\s\S]*position: relative; top: 0 !important;/);
  });
  it('the DAA ticker eases from what is on screen and never counts down', () => {
    const b = SRC('siteBoards.jsx');
    expect(b).toMatch(/if \(value <= from\) return undefined;/);
    expect(b).toMatch(/ref\.current = v;/);
  });
});

describe('theme switch', () => {
  it('kind keeps each event theme, covex puts every event on the one green theme', () => {
    expect(SITE_THEME_MODE).toBe('kind');
    expect(siteThemeOf('dead_switch')).toBe('dead_switch');
    expect(siteThemeOf('dead_switch', 'covex')).toBe('covex');
    expect(siteAccentOf('#FF3B30')).toBe('#FF3B30');
    expect(siteAccentOf('#FF3B30', 'covex')).toBe(COVEX_ACCENT);
  });
});
