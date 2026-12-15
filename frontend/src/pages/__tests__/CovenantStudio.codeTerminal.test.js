import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// THE CODE TERMINAL, AND THE ONE PROPERTY THAT MAKES IT SAFE TO OFFER.
//
// The terminal lets a creator write arbitrary HTML, CSS and JS and see it render immediately,
// so a covenant page is not limited to the block catalog. On a surface that holds money that is
// only acceptable because of HOW the result is framed:
//
//   sandbox="allow-scripts"  and  NEVER allow-same-origin
//
// Those two together put the framed document in an OPAQUE ORIGIN. Its scripts run, but they
// cannot read the parent page's cookies, its localStorage, or the injected wallet provider.
// Adding allow-same-origin would turn any pasted snippet into full account takeover.
//
// frontend/scripts/check-sandbox.mjs enforces this across the whole tree and is part of the
// build (it runs in `prebuild`), so this file is not the only line of defence. These tests pin
// the specific decisions the terminal makes, which that gate cannot see.

const studio = readFileSync(new URL('../CovenantStudio.jsx', import.meta.url), 'utf8');
const publicPage = readFileSync(new URL('../CovenantInteractive.jsx', import.meta.url), 'utf8');

describe('the preview frame is sandboxed the same way the live page frames it', () => {
  it('renders the code in an iframe, never through dangerouslySetInnerHTML', () => {
    expect(studio).toContain('src={CREATOR_FRAME_SRC}');
    expect(studio).toContain('sendCreatorDocument(event.currentTarget, preview)');
    // The one construct that would bypass the sandbox entirely.
    expect(studio).not.toMatch(/dangerouslySetInnerHTML[\s\S]{0,200}?(preview|custom_ui_code|custom_ui_html)/);
  });

  it('never grants allow-same-origin in an actual sandbox attribute', () => {
    // Deliberately matched against the ATTRIBUTE, not the raw string: the module comment
    // explains why allow-same-origin is forbidden, and a test that banned the words would
    // punish the file for documenting its own safety property.
    const grants = studio.match(/sandbox="[^"]*allow-same-origin[^"]*"/g) || [];
    expect(grants, `sandbox attributes granting same-origin: ${grants.join(', ')}`).toEqual([]);
  });

  it('uses the SAME sandbox attribute the public covenant page uses', () => {
    // If these two ever diverge, the creator is previewing under different rules than their
    // visitors get, which is the whole class of bug the preview exists to prevent.
    expect(studio).toMatch(/sandbox="allow-scripts"/);
    expect(publicPage).toMatch(/sandbox="allow-scripts"/);
  });

  it('keeps the Explorer thumbnail inert while executable full previews use the runner', () => {
    expect(studio).toMatch(/title="Explorer card preview"[\s\S]{0,220}sandbox=""/);
    expect(studio).toMatch(/src=\{CREATOR_FRAME_SRC\}[\s\S]{0,260}sandbox="allow-scripts"/);
  });

  it('tells the creator the frame cannot reach their wallet', () => {
    expect(studio).toMatch(/no wallet access/i);
  });
});

describe('live covenant data still resolves inside the code', () => {
  it('passes the code through resolveTokens before it reaches the frame', () => {
    // Without this the terminal is a plain HTML box and {{total_locked}} renders literally.
    expect(studio).toContain('resolveTokens(code, liveData)');
  });
});

describe('the size cap is shown, not discovered by a failed save', () => {
  it('mirrors the backend constant', () => {
    expect(studio).toContain('const MAX_CODE_BYTES = 256 * 1024;');
    const backend = readFileSync(new URL('../../../../backend/src/main.rs', import.meta.url), 'utf8');
    expect(backend).toContain('const MAX_CUSTOM_UI_BYTES: usize = 256 * 1024;');
  });

  it('counts real bytes rather than characters, because the cap is in bytes', () => {
    // A page of non-ASCII copy is bigger than its length suggests; counting characters would
    // let a creator sail past the cap and take a 413 on save.
    expect(studio).toContain('new TextEncoder().encode(code).length');
  });

  it('disables the save when the code is over the cap', () => {
    expect(studio).toMatch(/disabled=\{saving \|\| overCap\}/);
  });
});

describe('which surface a visitor sees is the creator decision', () => {
  it('the Studio records the choice explicitly', () => {
    expect(studio).toContain("surface: makeLive ? 'code' : 'puck'");
  });

  it('the public page honours an explicit choice of code', () => {
    expect(publicPage).toContain("chosen === 'code' && hasCreatorUI");
  });

  it('and still falls back to the historic rule when no choice was ever made', () => {
    // Every page published before the terminal existed has no `surface` key, and must render
    // exactly as it did: a designed page wins.
    expect(publicPage).toMatch(/hasPuck\s*\?\s*'puck'\s*:\s*\(hasCreatorUI \? 'iframe' : null\)/);
  });

  it('the backend stores only the two known values', () => {
    const backend = readFileSync(new URL('../../../../backend/src/main.rs', import.meta.url), 'utf8');
    expect(backend).toContain('if v == "code" || v == "puck"');
  });
});

describe('the terminal is reachable', () => {
  it('opens from More, which stays on the one-row bar', () => {
    expect(studio).toContain('Code terminal');
    expect((studio.match(/openDrawer\('code'\)/g) || []).length).toBe(1);
  });

  it('opens with whatever the creator saved last, not an empty box', () => {
    expect(studio).toContain("covenant?.custom_ui_source === 'creator'");
  });
});

describe('the editor is usable from the keyboard', () => {
  it('Tab indents instead of escaping the editor', () => {
    // Without this the only way out of a code box is a mouse.
    expect(studio).toMatch(/if \(e\.key !== 'Tab'\) return;/);
    expect(studio).toContain('e.preventDefault()');
  });

  it('the code area carries an accessible name', () => {
    expect(studio).toMatch(/aria-label="Page code"/);
  });
});
