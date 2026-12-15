import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PAGE_BLOCKS } from '../tools-catalog.js';
import { BLOCKS_BY_KIND, BUTTON_OPCODE_NAMES } from '../studioOpcodeKit.js';
import { STUDIO_SPEND_BLOCKS } from '../covenantOrigin.js';
import { STUDIO_RECIPES, RECIPE_GROUPS } from '../studioRecipes.js';
import { studioBlockGroups, studioKindCatalog, studioSpendCatalog } from '../studioCatalog.js';
import puckConfig from '../puckConfig.jsx';

const BANNED = [
  'Kaspa chess',
  'Kaspa Chess',
  'Lucky Kaspian',
  'Raffle King',
  'Lucky hall',
  'Ten ticket hall',
  'The Night Reveal',
  'The Year Gate',
];

describe('Studio catalog is capabilities, not named events', () => {
  it('does not title a layout after a live event', () => {
    const blob = JSON.stringify(STUDIO_RECIPES) + JSON.stringify(RECIPE_GROUPS);
    for (const name of BANNED) {
      expect(blob).not.toContain(name);
    }
    // A new page starts empty: there is no layout to title at all.
    expect(STUDIO_RECIPES).toEqual([]);
    expect(RECIPE_GROUPS).toEqual([]);
  });

  it('lists every palette block, lock kind, spend button, and opcode-backed path', () => {
    const groups = studioBlockGroups();
    const ids = groups.flatMap((group) => group.items.map((item) => item.id));
    for (const block of PAGE_BLOCKS) {
      expect(ids).toContain(block.id);
    }
    const kinds = studioKindCatalog();
    expect(kinds.map((row) => row.kind)).toEqual(Object.keys(BLOCKS_BY_KIND));
    const spend = studioSpendCatalog();
    expect(spend.buttons).toEqual([...STUDIO_SPEND_BLOCKS]);
    expect(spend.opcodes.length).toBe(BUTTON_OPCODE_NAMES.length);
    expect(spend.boards).toBeUndefined();
    const catalogUi = readFileSync(new URL('../../components/StudioCatalog.jsx', import.meta.url), 'utf8');
    expect(catalogUi).toContain('liveBoardAllowed(id, allowedRecipeId) && match(id)');
    expect(catalogUi).toContain('row.blocks.every((id) => liveBoardAllowed(id, allowedRecipeId))');
    expect(JSON.stringify(spend.groups)).not.toContain('Spend boards');
    for (const id of spend.buttons) {
      expect(puckConfig.components[id], id).toBeTruthy();
    }
  });
});
