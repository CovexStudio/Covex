import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildStudioRecipe } from '../studioRecipes.js';
import { studioTokenStyle } from '../studioTools.jsx';

const css = readFileSync(new URL('../../styles/covexPuck.css', import.meta.url), 'utf8');
const puck = readFileSync(new URL('../puckConfig.jsx', import.meta.url), 'utf8');
const extra = readFileSync(new URL('../puckCatalogExtra.jsx', import.meta.url), 'utf8');
const page = readFileSync(new URL('../../pages/CovenantInteractive.jsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../../App.jsx', import.meta.url), 'utf8');
const studio = readFileSync(new URL('../../pages/StudioWorkspace.jsx', import.meta.url), 'utf8');
const sandbox = readFileSync(new URL('../../pages/Sandbox.jsx', import.meta.url), 'utf8');
const editor = readFileSync(new URL('../../pages/CovenantStudio.jsx', import.meta.url), 'utf8');

describe('Studio interface chrome', () => {
  it('keeps title, body, muted, and faint as distinct dark colors', () => {
    expect(css).toContain('.cvx-title { color: #f7f8fa; }');
    expect(css).toContain('.cvx-body { color: #f2f4f7; }');
    expect(css).toContain('.cvx-muted { color: #d8dce3; }');
    expect(css).toContain('.cvx-faint { color: #c5cad3; }');
    expect(css).not.toContain('.cvx-muted { color: #f3f5f8; }');
  });

  it('starts new pages empty with root tokens, not a cover interface or a stack of cards', () => {
    expect(puck).toContain('fields: {\n      ...STUDIO_TOKEN_FIELDS,');
    expect(puck).toContain("? props.surfaceStyle : 'solid'");
    expect(() => buildStudioRecipe({ id: 'cooling', name: 'Output age' })).toThrow(/no recipes/i);
    const tokens = studioTokenStyle({});
    expect(tokens['--tok-max']).toBe('1120px');
    expect(tokens['--tok-bg']).toBe('#05050A');
    expect(studioTokenStyle({ colorBackground: '#ffffff' })['--tok-bg']).toBe('#05050A');
    expect(studioTokenStyle({ contentWidth: 'full' })['--tok-max']).toBe('100%');
  });

  it('renders lock actions as a flush bar with body copy, not a same-color dump', () => {
    expect(puck).toContain('cvx-lock-bar');
    expect(puck).toContain('cvx-faint');
    expect(extra).toContain('cvx-title');
    expect(page).toContain('text-[#c8c8cc]');
    expect(page).toContain('What this lock can do');
    const helper = page.slice(page.indexOf('data-testid="opcode-spend-bar"'), page.indexOf('These buttons follow the redeem script'));
    expect(helper).toContain('text-[#c8c8cc]');
    expect(helper).not.toMatch(/t\.helper \? <p className="mt-2 text-\[12px\] leading-relaxed text-\[#f7f8fa\]"/);
    expect(page).toContain('data-opcode-tech="1"');
    expect(page).toContain('data-logic-stage="1"');
    expect(page).toContain('Technical view');
    expect(page).not.toContain('max-h-[120px]');
    expect(extra).toContain('Show QR');
    expect(extra).toContain('Hide QR');
    expect(extra).toContain('This is a script address. Send only if the page says so.');
    expect(extra).toContain('size={192}');
    expect(extra).toContain("import { liveShown, resolveTokens } from './puckShared.jsx'");
    expect(extra).toContain('function ProofBarView');
    expect(extra).toContain('aria-label="Show the lock address as a QR code"');
    expect(extra).toContain('liveShown(caption, live)');
    expect(page).not.toContain("d.type !== 'COVENANT_UI_HEIGHT'");
  });

  it('sends the lock list to the pool registry by the registry name', () => {
    const block = extra.slice(extra.indexOf('function PoolLocksLive'), extra.indexOf('function ChessClaimLive'));
    // Pre-made pages are gone (t42u): no link to /pools from a Studio block.
    expect(block).not.toContain('to="/pools"');
    expect(block).not.toContain('Open the two-pool event');
    expect(block).toContain('No lock address is saved on this page yet.');
    expect(block).not.toContain('No other lock is saved on this page yet.');
    expect(block).toContain('This page does not send KAS.');
    expect(block).toContain('does not spend one lock to pay another');
  });

  it('keeps Build, Studio, and the lock page as three different jobs', () => {
    const landing = readFileSync(new URL('../../pages/studio-ide/StudioLanding.jsx', import.meta.url), 'utf8');
    expect(landing).toContain('build && !spend && <div className="build-title-row"><h1 className="bd-heading">');
    expect(landing).toContain('Build a <strong>covenant</strong>');
    expect(landing).toContain('</h1></div>');
    expect(landing).not.toMatch(/VprogWorkspace|[?]vprog=|Start a local vProg/);
    expect(landing).toContain("params.get('mode')==='spend'");
    expect(landing).not.toContain('to="/studio"');
    expect(sandbox).not.toContain('<h1');
    expect(sandbox).toContain('aria-label="Source languages"');
    expect(editor).toContain('{gateName}');
    expect(studio).toContain('Navigate to={`/covenant/${bound}/studio`}');
    expect(studio).toContain('<StudioCanvas');
    expect(studio).not.toContain('Navigate to="/sandbox"');
    expect(app).toContain('path="/studio"');
    expect(app).toContain('path="/covenant/:id/studio"');
    expect(app).toContain('path="/sandbox"');
    expect(app).toContain('path="/templates"');
    expect(sandbox).not.toContain('Covenant Studio');
  });
});
