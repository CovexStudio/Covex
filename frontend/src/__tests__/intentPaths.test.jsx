import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as e } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { installBrowserEnvStub } from './helpers/browserEnvStub.js';
import IntentPaths from '../components/IntentPaths.jsx';
import Readme from '../pages/Readme.jsx';

// The guide offers four starting points. Explore keeps its own single action.

const srcRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(srcRoot, rel), 'utf8');

beforeAll(() => { installBrowserEnvStub(); });

describe('IntentPaths', () => {
  const html = () => renderToStaticMarkup(e(MemoryRouter, null, e(IntentPaths)));

  it('renders exactly four doors', () => {
    const links = html().match(/<a\b/g) ?? [];
    expect(links.length).toBe(4);
  });

  it('every door routes to a surface that exists', () => {
    const out = html();
    const hrefs = [...out.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).sort();
    expect(hrefs).toEqual(['/explore', '/build#claim', '/recover', '/build'].sort());
    // The routes are real: App.jsx declares each path (or the in-page anchor
    // target exists in Explorer).
    const app = read('App.jsx');
    expect(app).toContain('path="/build"');
    expect(app).toContain('path="/explore"');
    expect(read('pages/Sandbox.jsx')).toContain("location.hash === '#claim'");
    expect(app).toContain('path="/sandbox"');
    expect(app).toContain('path="/recover"');
    expect(read('pages/Explorer.jsx')).toContain('id="explorer-results"');
  });

  it('uses the four canonical doors', () => {
    const out = html();
    const doors = [
      ['Build a covenant', 'Write spending rules and test them with sample data.'],
      ['Claim a covenant', 'Verify a covenant you created outside Covex.'],
      ['Recover funds', 'Check supported spending paths.'],
      ['See live events', 'Browse public listings.'],
    ];
    for (const [title, body] of doors) {
      expect(title.split(/\s+/).length).toBeLessThanOrEqual(4);
      expect(body.length).toBeLessThanOrEqual(120);
      expect(out).toContain(title);
      expect(out).toContain(body);
    }
    for (const banned of ['Protect funds', 'Release funds under conditions', 'Stay in control', 'Browse everything', 'See how it works', 'unlock vault', 'we hold']) {
      expect(out.toLowerCase()).not.toContain(banned.toLowerCase());
    }
    expect(out).not.toMatch(/\bmagic\b/i);
    expect(out).not.toContain('<svg');
    expect(out).not.toContain('\u2014');
  });

  it('Learn How It Works carries the start-here doors', () => {
    const guide = renderToStaticMarkup(e(MemoryRouter, null, e(Readme)));
    expect(guide.match(/>Build a covenant</g)).toHaveLength(1);
    expect(guide.match(/class="covex-build-link"/g)).toHaveLength(1);
    expect(guide.match(/href="\/roadmap"/g)).toHaveLength(1);
    expect(guide.slice(0, guide.indexOf('</header>'))).not.toContain('href="/roadmap"');
    const readme = read('pages/Readme.jsx');
    expect(readme).toContain('<IntentPaths />');
    expect(read('pages/Explorer.jsx')).not.toContain('<IntentPaths />');
  });
});
