import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const HERE = fileURLToPath(new URL('.', import.meta.url));

describe('DetailsRail stays off the SiteTerminal spend graph', () => {
  it('imports only the inspect button, never SiteTerminal.jsx', () => {
    const rail = readFileSync(join(HERE, '..', 'DetailsRail.jsx'), 'utf8');
    expect(rail).toContain("from './SiteTerminalInspectButton.jsx'");
    expect(rail).toContain('createPortal');
    expect(rail).not.toMatch(/from ['"]\.\/SiteTerminal\.jsx['"]/);
    expect(rail).not.toContain('siteTerminal.js');
    expect(rail).not.toContain('covenantProfile');
    expect(rail).toContain('z-[10001]');
    expect(rail).toContain('justify-end');
    expect(rail).not.toContain('sm:top-[38%]');
  });

  it('inspect button does not import the terminal or routeIcons barrel', () => {
    const btn = readFileSync(join(HERE, '..', 'SiteTerminalInspectButton.jsx'), 'utf8');
    expect(btn).toContain("from './details/DetailsSheet.jsx'");
    expect(btn).not.toMatch(/from ['"]\.\/SiteTerminal\.jsx['"]/);
    expect(btn).not.toContain('routeIcons');
    expect(btn).not.toContain('siteTerminal.js');
    expect(btn).toContain('<DetailsSheet icon terminal>');
    expect(btn).toContain('data-site-terminal="close"');
  });
});
