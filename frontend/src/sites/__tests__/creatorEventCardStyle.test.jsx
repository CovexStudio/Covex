// the creator designs the Explore card; Covex adds only its button.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { MemoryRouter } from 'react-router-dom';
import CreatorEventCard from '../CreatorEventCard.jsx';

const ID = 'ab'.repeat(32);
const row = (record, extra = {}) => ({ project: { id: ID, record: { name: 'Night swim', summary: 'Swim at night.', ...record }, ...extra }, creator_tier: 'pro', sompi: 300000000, instances: [{ value: 300000000, unspent: true }], counts: { open: 2, live: 1, done: 0 } });
const render = (r) => renderToStaticMarkup(h(MemoryRouter, null, h(CreatorEventCard, { row: r })));
const SRC = (p) => readFileSync(resolve(__dirname, '..', p), 'utf8');

describe('creator designed Explore cards', () => {
  it('without a design: the platform tier and locked KAS row, no description on the card, one action and Details', () => {
    const html = render(row({ kind: { action: 'Join' } }));
    expect(html).not.toContain('cx-xbadge');
    expect(html).toContain('data-platform-meta="1"');
    expect(html).toMatch(/cx-pmeta-tier[^>]*>Pro</);
    expect(html).toMatch(/cx-pmeta-tvl[^>]*>3 KAS</);
    // Owner 2026-12-24: the event description lives on the Details page, not on the Explore card.
    expect(html).not.toContain('Swim at night.');
    expect(html).not.toContain('cs-xcard-status');
    expect((html.match(/data-covex-action="1"/g) || []).length).toBe(1);
    expect(html).toContain('>Join</a>');
    expect(html).toContain('>Details</a>');
  });

  it('preserves creator titles without inferring an official replacement from their text', () => {
    const card = { mode: 'code', code: { sha256: 'cd'.repeat(32), size: 100 }, accent: '#49eacb' };
    for (const style of [undefined, card]) {
      for (const suffix of ['(Superseded)', '(Replaced)']) {
        const name = 'Night swim ' + suffix;
        const r = row({ name, card: style }, { card_code: { review: 'passed', sha256: 'cd'.repeat(32) } });
        for (const replaced of [false, true]) {
          const html = render({ ...r, replaced });
          expect(html).toContain(name);
          expect(html).not.toContain('data-event-replaced');
          expect(html).toContain('>Details</a>');
          expect(html).toContain('data-covex-action="1"');
        }
      }
    }
    expect(render({ ...row({}), replaced: true })).toContain('data-event-replaced="1"');
    expect(render({ ...row({}), replaced: 'false' })).not.toContain('data-event-replaced');
  });

  it('a simple design draws the creator choices and only the figures picked', () => {
    const card = { accent: '#ff3366', label: 'Dive', button: 'outline', bg: 'gradient', bg_a: '#101828', bg_b: '#301020', badge: 'Season 2', hover: 'glow', fit: 'contain', focus_x: 20, focus_y: 80, show: ['pot'] };
    const html = render(row({ card }));
    expect(html).toContain('data-card-style="style"');
    expect(html).toContain('data-card-button="outline"');
    expect(html).toContain('data-card-hover="glow"');
    expect(html).toContain('--cxc-bg:linear-gradient(180deg, #101828, #301020)');
    expect(html).toContain('>Dive</a>');
    expect(html).toContain('Season 2');
    expect(html).toContain('data-card-figure="pot"');
    expect(html).toContain('3 KAS');
    expect(html).not.toContain('data-card-figure="tier"');
    expect(html).not.toContain('cx-xbadge');
  });

  it('a design that breaks the rules falls back to the Covex card', () => {
    const html = render(row({ card: { label: 'Official' } }));
    expect(html).not.toContain('data-card-style');
    expect(html).not.toContain('Official');
  });

  it('a code card runs sealed under the Covex button', () => {
    const card = { mode: 'code', code: { sha256: 'cd'.repeat(32), size: 100 }, accent: '#49eacb' };
    const html = render(row({ card }, { card_code: { review: 'passed', sha256: 'cd'.repeat(32) } }));
    expect(html).toContain('data-card-style="code"');
    expect(html).toContain('>Details</a>');
    expect(html).toContain('data-covex-action="1"');
    expect(html).not.toContain('cx-xbadge');
    // Until the file arrives the card shows Covex art; the frame component is sealed in source.
    expect(html).toContain('cx-ev-art');
    const src = SRC('CreatorEventCard.jsx');
    expect(src).toContain('sandbox="allow-scripts" src={CARD_FRAME_SRC}');
    expect(src).toContain('sandbox="" srcDoc={doc}');
    expect(src).not.toMatch(/allow-same-origin|allow-top-navigation|allow-popups|allow-forms/);
    expect(src).toMatch(/loads\.current > 1\) \{ setGone\(true\)/);
    const css = SRC('creatorEventCard.css');
    expect(css).toMatch(/\.cxc-code \.cxc-frame \{[^}]*pointer-events: none/);
    expect(css).toMatch(/\.cxc-code \.cxc-btn \{[^}]*z-index: 5/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.cs-site[^}]*cxc-card:hover \{ transform: none/);
  });

  it('the card frame is the creator runner, which has no network', () => {
    expect(SRC('../lib/platform/cardFrame.js')).toContain("CARD_FRAME_SRC = '/creator-frame.html'");
    const runner = readFileSync(resolve(__dirname, '../../../public/creator-frame.html'), 'utf8');
    expect(runner).toContain("connect-src 'none'");
    expect(runner).toContain("form-action 'none'");
  });
});
