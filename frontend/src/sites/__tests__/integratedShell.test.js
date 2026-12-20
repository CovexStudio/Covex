import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = readFileSync(join(process.cwd(), 'src/sites/CreatorEventPage.jsx'), 'utf8');
const CSS = readFileSync(join(process.cwd(), 'src/sites/eventShell.css'), 'utf8');

describe('integrated event shell (CC-51 SHELL.md gates)', () => {
  it('draws the Covex row with Back and Details on every event, integrated or plain', () => {
    const at = SRC.indexOf('<SiteBackBar');
    expect(at).toBeGreaterThan(0);
    const before = SRC.slice(Math.max(0, at - 80), at);
    expect(before).not.toMatch(/integrated\s*\?|&&\s*$/);
    expect(SRC).toMatch(/<SiteBackBar[\s\S]{0,240}?details=\{<EventDetails project=\{project\} embedded /);
    expect(SRC).toContain('by its creator');
  });
  it('hides only the plain strip and cover block in integrated mode', () => {
    expect(SRC).toMatch(/integrated \|\| \(live && !left && !layoutKnown\) \? null : <div className="ps-trust"/);
    expect(SRC).toMatch(/cover && !integrated/);
  });
  it('themes informational Details and keeps payment and permission reviews under Covex control', () => {
    expect(SRC).toContain("'page.details': async (p) => { openDetails(p?.part); return true; }");
    expect(CSS).toMatch(/body\[data-ev-theme\] \.cxd-sheet/);
    expect(CSS).not.toMatch(/body\[data-ev-theme\][^{]*\.ps-(?:sheet|row|totals)/);
  });
  it('keeps the row controls at 44 px', () => {
    expect(CSS).toMatch(/data-layout="integrated"\] \.cxd-btn \{[^}]*height: 44px/);
  });
});
