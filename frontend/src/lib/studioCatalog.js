// Full Studio catalog. Capabilities only: every block, every lock kind, every
// opcode that can sit on a button. No menu of other people's pages.

import { PAGE_BLOCKS } from './tools-catalog.js';
import { BLOCKS_BY_KIND, BUTTON_OPCODE_NAMES } from './studioOpcodeKit.js';
import { STUDIO_SPEND_BLOCKS } from './covenantOrigin.js';
import { STUDIO_RECIPES, RECIPE_GROUPS } from './studioRecipes.js';

export function studioBlockGroups() {
  const groups = [];
  const seen = new Set();
  for (const block of PAGE_BLOCKS) {
    const title = block.category || 'Blocks';
    let group = groups.find((row) => row.title === title);
    if (!group) {
      group = { title, items: [] };
      groups.push(group);
    }
    group.items.push(block);
    seen.add(block.id);
  }
  return groups;
}

export function studioKindCatalog() {
  return Object.entries(BLOCKS_BY_KIND).map(([kind, blocks]) => ({
    kind,
    blocks: [...blocks],
  }));
}

export function studioSpendCatalog() {
  return {
    buttons: [...STUDIO_SPEND_BLOCKS],
    opcodes: [...BUTTON_OPCODE_NAMES],
    recipes: STUDIO_RECIPES.map((recipe) => ({ id: recipe.id, title: recipe.title, detail: recipe.detail })),
    groups: RECIPE_GROUPS.map((group) => ({ id: group.id, title: group.title, ids: [...group.ids] })),
  };
}
