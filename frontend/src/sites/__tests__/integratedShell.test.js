import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = readFileSync(join(process.cwd(), 'src/sites/CreatorEventPage.jsx'), 'utf8');
const CSS = readFileSync(join(process.cwd(), 'src/sites/eventShell.css'), 'utf8');

describe('integrated event shell (CC-51 SHELL.md gates)', () => {
  it('draws no platform strip above the event, always the compact Details icon', () => {
    expect(SRC).not.toContain('<SiteBackBar');
    expect(SRC).not.toContain('by its creator');
    expect(SRC).toMatch(/<DetailsSheet icon>\{project \? <EventDetails project=\{project\} embedded /);
    expect(SRC).toContain("'page.chrome': async () => true");
    expect(SRC).toContain("'page.explore': async () => { window.location.assign('/explore'); return true; }");
  });
  it('hides only the cover block in integrated mode', () => {
    expect(SRC).not.toContain('ps-trust');
    expect(SRC).toMatch(/cover && !integrated/);
  });
  it('themes informational Details and keeps payment and permission reviews under Covex control', () => {
    expect(SRC).toContain("'page.details': async (p) => { openDetails(p?.part); return true; }");
    expect(CSS).toMatch(/body\[data-ev-theme\] \.cxd-sheet/);
    expect(CSS).not.toMatch(/body\[data-ev-theme\][^{]*\.ps-(?:sheet|row|totals)/);
  });
  // Keep the original assertion identity. The icon now travels with the
  // header, whose layout reserves its full width outside the creator frame.
  it('keeps the floating Details icon at 44 px', () => {
    const sheet = readFileSync(join(process.cwd(), 'src/components/details/detailsSheet.css'), 'utf8');
    expect(sheet).toMatch(/\.cxd-btn-icon \{[^}]*width: 44px;[^}]*height: 44px;/);
    expect(sheet).toMatch(/\.cx-details-slot \{[^}]*flex: 0 0 44px;/);
    expect(SRC).not.toContain('ps-details-float');
  });
});
