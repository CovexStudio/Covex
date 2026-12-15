// siteOrigin owns every absolute site URL the SPA emits (canonical, og:url, share
// fallback). The gate that matters is the DEFAULT: an unconfigured build must keep
// producing exactly what production produces today, so these tests pin both the default
// and the join behaviour. They mirror apiBase.test.js, including the module-cache reset
// that makes import.meta.env stubbing actually take effect.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Load siteOrigin.js with VITE_SITE_ORIGIN stubbed to `value` (undefined = unset). */
async function loadWith(value) {
  vi.resetModules();
  if (value === undefined) {
    vi.stubEnv('VITE_SITE_ORIGIN', '');
  } else {
    vi.stubEnv('VITE_SITE_ORIGIN', value);
  }
  return import('../siteOrigin.js');
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('SITE_ORIGIN', () => {
  it('defaults to the live site when VITE_SITE_ORIGIN is unset', async () => {
    const { SITE_ORIGIN } = await loadWith(undefined);
    expect(SITE_ORIGIN).toBe('https://covex.studio');
  });

  it('uses a configured origin', async () => {
    const { SITE_ORIGIN } = await loadWith('https://staging.example');
    expect(SITE_ORIGIN).toBe('https://staging.example');
  });

  it('strips trailing slashes so joins never double up', async () => {
    const { SITE_ORIGIN } = await loadWith('https://staging.example///');
    expect(SITE_ORIGIN).toBe('https://staging.example');
  });
});

describe('siteUrl', () => {
  it('returns the bare origin for the homepage', async () => {
    const { siteUrl } = await loadWith(undefined);
    expect(siteUrl('')).toBe('https://covex.studio');
    expect(siteUrl('/')).toBe('https://covex.studio');
    expect(siteUrl()).toBe('https://covex.studio');
  });

  it('normalizes a missing or repeated leading slash', async () => {
    const { siteUrl } = await loadWith(undefined);
    expect(siteUrl('/pricing')).toBe('https://covex.studio/pricing');
    expect(siteUrl('pricing')).toBe('https://covex.studio/pricing');
    expect(siteUrl('///pricing')).toBe('https://covex.studio/pricing');
  });

  it('never emits a double slash after the origin', async () => {
    const { siteUrl } = await loadWith('https://staging.example/');
    expect(siteUrl('/covenant/abc')).toBe('https://staging.example/covenant/abc');
    expect(siteUrl('/covenant/abc')).not.toContain('.example//');
  });
});

// ── The sweep: no shipped module pastes the production host into a string ────────────────
// This is what makes VITE_SITE_ORIGIN mean something. One missed literal silently pins that
// call site to production no matter how the build is configured, which is exactly the bug
// class this module was created to remove.
function shippedSources() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name === '__tests__') continue;
        walk(full);
        continue;
      }
      if (!/\.(js|jsx|ts|tsx)$/.test(name)) continue;
      if (/\.test\.(js|jsx|ts|tsx)$/.test(name)) continue;
      out.push(full);
    }
  };
  walk(SRC_ROOT);
  return out;
}

const rel = (f) => relative(SRC_ROOT, f).replace(/\\/g, '/');
const FILES = shippedSources();

// lib/siteOrigin.js holds the default; it is the definition, not a caller.
// (pages/Terms.jsx was exempted while its rewrite was in flight; the rewrite landed with
// no site-URL literal, so it is swept like everything else again.)
const ALLOWED = new Set(['lib/siteOrigin.js', 'lib/apiBase.js']);
const SWEEP = FILES.filter((f) => !ALLOWED.has(rel(f)));

describe('no shipped module hard-codes the production site host', () => {
  it('sanity: the sweep really enumerates src/ (non-vacuous)', () => {
    const names = FILES.map(rel);
    expect(names).toContain('lib/siteOrigin.js');
    expect(names).toContain('components/RouteMeta.jsx');
    expect(FILES.length).toBeGreaterThan(100);
    expect(SWEEP.length).toBeGreaterThan(100);
  });

  // Comment lines are dropped before matching. Several modules legitimately document an
  // example URL in prose (CovenantEmbed.jsx shows the iframe embed shape, Explorer.jsx
  // shows the query forms it parses), and a comment cannot pin a runtime request.
  const stripCommentLines = (src) =>
    src
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
      .join('\n');

  it('contains no "https://covex.studio" string literal', () => {
    const offenders = [];
    for (const f of SWEEP) {
      const src = stripCommentLines(readFileSync(f, 'utf8'));
      // STRING literals only: that is the shape an href, a fetch target or a meta value takes.
      for (const m of src.matchAll(/(['"`])https:\/\/(www\.)?covex\.studio[^'"`\n]*\1/g)) {
        offenders.push(`${rel(f)}: ${m[0]}`);
      }
    }
    expect(offenders, `hard-coded site URL(s): ${offenders.join(' | ')}`).toEqual([]);
  });

  it('sanity: the sweep can actually fail (it catches a planted literal)', () => {
    const planted = stripCommentLines('const x = "https://covex.studio/deploy";\n');
    const hits = [...planted.matchAll(/(['"`])https:\/\/(www\.)?covex\.studio[^'"`\n]*\1/g)];
    expect(hits).toHaveLength(1);
    // ...and a comment is correctly ignored, so the pass above is not just leniency.
    const commented = stripCommentLines('// see "https://covex.studio/deploy" for details\n');
    expect([...commented.matchAll(/(['"`])https:\/\/covex\.studio[^'"`\n]*\1/g)]).toHaveLength(0);
  });

  it('the canonical/og builder really routes through siteUrl (non-vacuous)', () => {
    const routeMeta = readFileSync(join(SRC_ROOT, 'components', 'RouteMeta.jsx'), 'utf8');
    expect(routeMeta).toContain('siteUrl(');
    expect(routeMeta).not.toContain('covex.studio');
    expect(routeMeta).toContain('const studioPage = /^\\/covenant\\/[^/]+\\/studio\\/?$/.test(pathname);');
    expect(routeMeta).toContain("t: 'Studio'");
  });
});
