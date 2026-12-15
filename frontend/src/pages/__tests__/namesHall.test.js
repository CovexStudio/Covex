import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const board = read('../../components/NamesBoard.jsx');
const venue = read('../../lib/dotkVenue.js');
const adapter = read('../../lib/dotkHall.js');
const app = read('../../App.jsx');
const extra = read('../../lib/puckCatalogExtra.jsx');
const recipes = read('../../lib/studioRecipes.js');
const bridge = read('../../../public/custom-ui-bridge.js');
const css = read('../../components/namesBoard.css');
const interactive = read('../CovenantInteractive.jsx');

const BANNED = /\b(bet|wager|odds|pot|jackpot|players|casino|house edge|win big)\b/i;

describe('Studio names tools', () => {
  it('is a live Studio board that opens Covex Wallet on the same click', () => {
    expect(board).toContain('payerFromClick');
    expect(board).toContain('registerThroughHall');
    expect(board).toContain('finishPendingThroughHall');
    expect(board).toContain('creatorAddress');
    expect(board).toContain('data-testid="names-board-inscribe"');
    expect(board).toContain('data-testid="names-board-creator"');
    expect(board).toContain('Taken / already inscribed');
    expect(board).toContain('The length fee is not a listing price');
    expect(extra).toContain("id: 'NamesBoard'");
    expect(extra).toContain('<NamesBoard');
    // The board stays registered for saved pages; no recipe stamps it on a new page.
    expect(recipes).not.toContain("id: 'names'");
    expect(recipes).not.toContain("block('NamesBoard'");
    expect(adapter).toContain('injectVenueOutput');
    expect(adapter).toContain('DOTK_API_PROXY');
    expect(adapter).not.toContain('https://api.dotk.name');
    expect(board).not.toContain('https://api.dotk.name');
    expect(adapter).not.toContain('registrar.register(');
    expect(venue).toContain('venueScriptHexFromAddress');
  });

  it('does not restore a host Names route or Names nav', () => {
    expect(app).not.toContain("lazy(() => import('./pages/NamesHall'))");
    expect(app).not.toContain('path="/names/*"');
    expect(app).not.toContain('<NavLink to="/names"');
    expect(app).not.toContain("['Kaspa names', '/names']");
    expect(interactive).toContain('COVENANT_NAMES');
    expect(interactive).toContain('creator_addr');
    expect(bridge).toContain('names: {');
    expect(bridge).toContain("op: 'inscribe'");
    expect(bridge).toContain("op: 'directory'");
    expect(bridge).toContain("op: 'prices'");
    expect(css).toContain('min-height: 44px');
    expect(css).toContain('font-size: 16px');
    expect(board).toContain('loadHealth');
    expect(board).toContain('loadGenesis');
    expect(board).toContain('historySeq');
    expect(board).toContain('lookedName === name');
    expect(board).toContain('className="nb-lookup"');
    expect(board).not.toContain('className="search"');
    expect(board).toContain("['mine', 'Mine']");
    expect(board).toContain('nb-suggest');
    expect(board).toContain('nb-ladder');
    expect(interactive).toContain('readStudioDirectory');
  });

  it('stays honest about the live registry and uses no banned copy', () => {
    expect(board).toContain('The live registry receives the posted tier in full');
    expect(board).toContain('Live listings stay on the original venue');
    expect(board).toContain('Covex lists the page and does not take this KAS');
    expect(board).not.toMatch(BANNED);
    expect(venue).not.toMatch(BANNED);
    expect(adapter).not.toMatch(BANNED);
    expect(board).not.toContain('\u2014');
    expect(board).not.toContain('\u2013');
    expect(venue).not.toContain('\u2014');
    expect(venue).not.toContain('\u2013');
    expect(adapter).not.toContain('\u2014');
    expect(adapter).not.toContain('\u2013');
    expect(bridge).toContain('iframe clicks cannot open Covex Wallet');
  });
});
