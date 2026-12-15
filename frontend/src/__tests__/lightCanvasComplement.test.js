import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// ── THE LIGHT CANVAS IS THE COMPLEMENT OF THE DARK CANVAS, NOT WHITE ─────────
//
// Owner report (mobile landing page): "the white is being treated as pure /
// literal white". It was: --lm-surface / --lm-surface-solid / --lm-overlay were
// #ffffff, and the rest of the light ramp was a cool blue-grey, so the light
// theme was an unrelated white page rather than the other end of the dark one.
//
// This file is the gate on the correction. It re-derives the light canvas from
// the dark canvas THAT IS IN THE FILE (not from a copied literal), so the two
// cannot drift apart, and it re-measures every contrast pair the light ramp is
// responsible for. A regression here means either the ramp was re-whitened or a
// token moved far enough to break WCAG, and the failure message says which.

const css = readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8');
const dag = readFileSync(fileURLToPath(new URL('../components/DagBackground.jsx', import.meta.url)), 'utf8');

const token = (name) => {
  const m = css.match(new RegExp(`\\n\\s*${name}:\\s*([^;]+);`));
  if (!m) throw new Error(`token ${name} is not defined in index.css`);
  return m[1].trim();
};

const rgb = (hex) => {
  const h = hex.replace('#', '').toLowerCase();
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
};
const toHex = (c) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const channel = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const luminance = (hex) => {
  const [r, g, b] = rgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};
const contrast = (a, b) => {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};
// Hue in the HSL sense, used only to assert "warm" vs "cool" family membership.
const hue = (hex) => {
  const [r, g, b] = rgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  let h;
  if (max === r) h = 60 * (((g - b) / d) % 6);
  else if (max === g) h = 60 * ((b - r) / d + 2);
  else h = 60 * ((r - g) / d + 4);
  return h < 0 ? h + 360 : h;
};

const RAMP = {
  '--lm-surface': token('--lm-surface'),
  '--lm-surface-solid': token('--lm-surface-solid'),
  '--lm-overlay': token('--lm-overlay'),
  '--lm-surface-2': token('--lm-surface-2'),
  '--lm-canvas': token('--lm-canvas'),
  '--lm-surface-3': token('--lm-surface-3'),
  '--lm-canvas-deep': token('--lm-canvas-deep'),
};

describe('light canvas is derived from the dark canvas, never literal white', () => {
  it('--lm-surface is the exact per-channel complement of --ds-canvas', () => {
    const dark = token('--ds-canvas');
    const complement = toHex(rgb(dark).map((v) => 255 - v));
    expect(RAMP['--lm-surface']).toBe(complement);
    // Same statement from the other direction: hue rotates by 180 and lightness
    // inverts, which is what makes a cool near-black become a warm off-white.
    expect(Math.abs(((hue(RAMP['--lm-surface']) - hue(dark) + 360) % 360) - 180)).toBeLessThan(1);
  });

  it('no step of the light ramp is pure white', () => {
    for (const [name, value] of Object.entries(RAMP)) {
      expect(`${name}=${value.toLowerCase()}`).not.toMatch(/=(#fff|#ffffff|white)$/);
      expect(luminance(value), `${name} must sit below pure white`).toBeLessThan(1);
    }
  });

  it('the whole ramp is one warm family (hue 60), not the old cool blue-grey', () => {
    for (const [name, value] of Object.entries(RAMP)) {
      expect(hue(value), `${name} (${value}) left the warm ramp`).toBeCloseTo(60, 0);
    }
  });

  it('keeps its elevation direction and a real card lift off the page', () => {
    const order = ['--lm-surface', '--lm-surface-2', '--lm-canvas', '--lm-surface-3', '--lm-canvas-deep'];
    for (let i = 1; i < order.length; i += 1) {
      expect(luminance(RAMP[order[i]]), `${order[i]} must sit below ${order[i - 1]}`)
        .toBeLessThan(luminance(RAMP[order[i - 1]]));
    }
    // The measured step the light theme already fought for: a card must be a real
    // surface step off the page, not a border floating on the same sheet.
    expect(contrast(RAMP['--lm-surface'], RAMP['--lm-canvas'])).toBeGreaterThanOrEqual(1.13);
  });

  it('neither the body treatment nor the DAG backdrop falls back to literal white', () => {
    // Declarations only: prose in a comment may still say the word "white".
    const lightBody = (css.match(/\.light body \{[\s\S]*?\}/g) ?? [])
      .map((rule) => rule.replace(/\/\*[\s\S]*?\*\//g, ''));
    expect(lightBody.length).toBeGreaterThan(0);
    for (const rule of lightBody) {
      expect(rule).not.toMatch(/#ffffff|#fff\b|\bwhite\b/i);
    }
    // DagBackground paints the light backdrop, its placeholder and its vignette
    // in raw hex (it is inline style, not CSS), so it has to agree with the token.
    expect(dag).toContain(RAMP['--lm-canvas']);
    expect(dag).not.toMatch(/#eef2f7/i);
  });
});

describe('WCAG floors hold on the derived ramp', () => {
  const surfaces = ['--lm-surface', '--lm-surface-2', '--lm-canvas', '--lm-surface-3', '--lm-canvas-deep'];
  // Which inks actually render on which surfaces. --lm-amber / --lm-success /
  // --lm-brand-ink are panel + chip colours: they render inside a card, a tile or
  // a tinted well, never as bare text on a section gutter, so they are graded on
  // the surfaces they occur on. --lm-ink-4 is absent on purpose: it is the
  // DISABLED-only token (1.4.3 exempts disabled controls) and placeholders were
  // moved off it onto --lm-ink-3, which is graded here.
  //
  // THE NARROWED SURFACE LISTS WERE THE HOLE. --lm-brand-ink used to be graded on
  // surface/surface-2/canvas only and --lm-amber on surface/surface-2 only, on the
  // claim that a chip colour never lands lower down the ramp. Measured on the live
  // site, it does: amber caption text renders on the bare page (--lm-canvas, where
  // #b45309 was 4.23:1) and brand-ink renders at 11-14px on surface-3 and on
  // brand-tinted wells. Grading an ink on a chosen subset of surfaces grades the
  // claim, not the product, so every ink is now graded on the WHOLE ramp.
  const textPairs = [
    ['--lm-ink-1', surfaces],
    ['--lm-ink-2', surfaces],
    ['--lm-ink-3', surfaces],
    ['--lm-blue', surfaces],
    ['--lm-brand-ink', surfaces],
    ['--lm-success', surfaces],
    ['--lm-amber', surfaces],
  ];

  it.each(textPairs)('%s clears 4.5:1 as normal text on every surface it renders on', (ink, on) => {
    for (const surface of on) {
      const ratio = contrast(token(ink), token(surface));
      expect(`${ink} on ${surface}: ${ratio.toFixed(2)}:1`).toBe(`${ink} on ${surface}: ${ratio.toFixed(2)}:1`);
      expect(ratio, `${ink} (${token(ink)}) on ${surface} (${token(surface)})`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('--lm-border-control clears the 3:1 non-text floor on every surface', () => {
    for (const surface of surfaces) {
      const ratio = contrast(token('--lm-border-control'), token(surface));
      expect(ratio, `--lm-border-control on ${surface}`).toBeGreaterThanOrEqual(3);
    }
  });

  it('the focus indicator (border swaps to --lm-brand) clears 3:1 on surface and canvas', () => {
    expect(contrast(token('--lm-brand'), token('--lm-surface'))).toBeGreaterThanOrEqual(3);
    expect(contrast(token('--lm-brand'), token('--lm-canvas'))).toBeGreaterThanOrEqual(3);
  });

  // A BRAND TINT DOES NOT LIFT THE TEXT ON IT. The selected explorer tab and the
  // "+1 day" chip paint a brand wash over their host surface and then put
  // --lm-brand-ink text on the result. The composite is DARKER than the surface, so
  // an ink graded only against bare surfaces is not graded against what ships: the
  // measured case was rgba(15,118,110,0.08) over --lm-surface-2 = #e2eae2, where the
  // old #0f766e came out at 4.46:1 on 12px/600 text.
  //
  // The tints are READ OUT OF THE STYLESHEET rather than listed here, because a
  // hardcoded list is exactly the thing that goes stale: light mode flattens every
  // opacity-suffixed brand background through the `[class*="bg-kaspa-green/"]` rules,
  // so what a component asks for is not what it gets, and adding a stronger wash must
  // re-grade the ink sitting on it. Each rule is graded against the ink IT declares
  // when it declares one (a control that owns a strong fill may own a deeper ink),
  // and against --lm-brand-ink otherwise, which is what a brand-tinted panel gets by
  // default. Do NOT answer a failure here by tinting harder: a heavier wash lowers
  // the ratio, it does not raise it.
  const composite = (rgba, over) => {
    const [r, g, b, a] = rgba;
    const base = rgb(over.startsWith('--') ? token(over) : over);
    return toHex([r, g, b].map((v, i) => Math.round(v * a + base[i] * (1 - a))));
  };
  // Every CSS rule that paints a brand wash, with the ink it declares (if any).
  const brandTintRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(([, selector, body]) => {
      const bg = /background-color:\s*rgba\(\s*15\s*,\s*118\s*,\s*110\s*,\s*([\d.]+)\s*\)/.exec(body);
      if (!bg) return null;
      const ink = /(?:^|[;{\s])color:\s*(#[0-9a-fA-F]{3,8}|var\(--[a-z0-9-]+\))/.exec(body);
      return { selector: selector.trim().split('\n').pop().trim(), alpha: Number(bg[1]), ink: ink ? ink[1] : null };
    })
    .filter(Boolean);

  it('brand-tinted surfaces clear 4.5:1 against the ink that actually renders on them', () => {
    // Non-vacuity: if the tint rules are renamed away, this must not silently pass.
    expect(brandTintRules.length, 'no rgba(15,118,110,a) background found in index.css').toBeGreaterThan(0);
    for (const rule of brandTintRules) {
      const inkValue = rule.ink && rule.ink.startsWith('var(')
        ? token(rule.ink.slice(4, -1))
        : (rule.ink || token('--lm-brand-ink'));
      // A tinted chip, tab or control sits ON a card or a panel, which is where the
      // failing instances were measured; it is not painted into a page gutter.
      for (const base of ['--lm-surface', '--lm-surface-2']) {
        const bg = composite([15, 118, 110, rule.alpha], base);
        const ratio = contrast(inkValue, bg);
        expect(ratio, `${rule.selector}: ink ${inkValue} on rgba(15,118,110,${rule.alpha}) over ${base} (${bg})`)
          .toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('the brand palette holds its values', () => {
    // RE-TUNED AGAIN 2026-08-18 (owner: light mode reads washed). Every ink here
    // moved one stop darker, because the whole-ramp grading above was still only
    // grading a FLAT surface, and no page on this site is a flat surface: see the
    // DAG-composite block below for what the accent family was actually rendering
    // against. Previous values, all of which passed the flat grading and failed the
    // composite one: brand-ink #0f6f67, success #04704f, amber #a8490a,
    // blue #1d4ed8.
    expect(token('--lm-brand-vivid')).toBe('#49EACB');
    expect(token('--lm-brand-ink')).toBe('#0a5751');
    expect(token('--lm-brand')).toBe('#0d9488');
    expect(token('--lm-brand-bright')).toBe('#14b8a6');
    expect(token('--lm-success')).toBe('#045e42');
    expect(token('--lm-amber')).toBe('#8f3d07');
    expect(token('--lm-blue')).toBe('#1e40af');
    expect(token('--lm-red')).toBe('#a81919');
    expect(token('--lm-cta')).toBe('#49EACB');
    expect(token('--lm-cta-hover')).toBe('#3cd8b6');
  });

  it('the ink ramp holds its values and keeps three distinct steps', () => {
    // ink-2 and ink-3 each moved one slate stop darker in the same pass. Pinned
    // here so "the light theme got lighter again" cannot happen quietly.
    expect(token('--lm-ink-1')).toBe('#0f172a');
    expect(token('--lm-ink-2')).toBe('#334155');
    expect(token('--lm-ink-3')).toBe('#475569');
    expect(token('--lm-ink-4')).toBe('#94a3b8');
    // Darkening must not collapse the hierarchy into one ink: each step has to stay
    // a visible lightness move from the one above it, on the surface they share.
    const steps = ['--lm-ink-1', '--lm-ink-2', '--lm-ink-3'];
    for (let i = 1; i < steps.length; i += 1) {
      expect(luminance(token(steps[i])), `${steps[i]} must sit above ${steps[i - 1]}`)
        .toBeGreaterThan(luminance(token(steps[i - 1])));
      expect(contrast(token(steps[i]), token(steps[i - 1])), `${steps[i]} vs ${steps[i - 1]} is not a visible step`)
        .toBeGreaterThanOrEqual(1.3);
    }
  });

  // ── THE PAGE UNDER THE TEXT IS NOT --lm-canvas ──────────────────────────────
  //
  // Everything above grades an ink against a FLAT token, and for the hero, the
  // section gutters and the footer that is simply not what ships: DagBackground
  // composites a live Kaspa DAG frame over --lm-canvas with mix-blend-mode
  // multiply, so the real background under that copy is --lm-canvas DARKENED by
  // whatever the frame drew there. That gap is the whole reason light mode read as
  // washed while every flat-surface assertion in this file was green (owner report,
  // 2026-08-18): at the 0.34 the light theme shipped with, --lm-ink-3 measured
  // 3.84:1 and --lm-brand-ink 3.69:1 against the composite.
  //
  // The frame is cross-origin, so its pixels can never be sampled from a test. This
  // grades the DARKEST COMPOSITE THE BLEND CAN PRODUCE instead: multiply against a
  // black source pixel leaves --lm-canvas * (1 - opacity), and nothing the DAG draws
  // can go below that. Passing here therefore covers every frame it will ever serve.
  //
  // The opacity is READ OUT OF DagBackground.jsx, not restated, so raising it there
  // without moving the ramp fails here. Answer a failure by lowering the decoration
  // or darkening the ink; never by widening this floor.
  const dagLightOpacity = (() => {
    const m = /THEME_OPACITY\s*=\s*\{[^}]*[,{]\s*light:\s*([\d.]+)/.exec(dag);
    if (!m) throw new Error('light DAG opacity not found in DagBackground.jsx');
    return Number(m[1]);
  })();

  it('the light DAG decoration cannot darken the page past the ink ramp', () => {
    expect(dagLightOpacity).toBeGreaterThan(0);      // non-vacuity: the DAG is still painted
    expect(/light:\s*'multiply'/.test(dag), 'light blend is no longer multiply, re-derive this bound').toBe(true);
    const worst = toHex(rgb(token('--lm-canvas')).map((v) => Math.round(v * (1 - dagLightOpacity))));
    for (const ink of ['--lm-ink-1', '--lm-ink-2', '--lm-ink-3', '--lm-brand-ink', '--lm-success', '--lm-amber', '--lm-blue', '--lm-red']) {
      const ratio = contrast(token(ink), worst);
      expect(
        ratio,
        `${ink} (${token(ink)}) on the darkest composite the light DAG can paint `
        + `(${worst}, --lm-canvas at ${dagLightOpacity} multiply)`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('the green CTA keeps AA ink on the mint fill both themes share', () => {
    for (const stop of ['#49EACB', '#3cd8b6']) {
      expect(contrast('#000000', stop), `CTA ink on ${stop}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('the extra glow over the DAG stays removed', () => {
  it('no viewport-fixed brand radial is pinned to the route wrapper', () => {
    expect(css).not.toMatch(/\.relative\.z-10\.pt-16::before/);
  });

  it('the DAG visualisation itself is still there, framed from this origin', () => {
    expect(dag).toContain("'/dag/?theme=dark'");
    expect(dag).not.toContain('kgi.kaspad.net');
    expect(dag).toMatch(/Vignette/);
    expect(dag).toContain("background: isDark ? '#000' : '#ecece4'");
    expect(dag).not.toContain('dag-still');
    expect(dag).not.toMatch(/radial-gradient\(ellipse at 50% 30%, rgba\(73,234,203/);
  });
});
