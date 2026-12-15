import { describe, expect, it } from 'vitest';
import puckConfig from './puckConfig.jsx';
import { PAGE_BLOCKS } from './tools-catalog.js';
import { RECIPE_GROUPS, STUDIO_RECIPES } from './studioRecipes.js';
import { buildStudioSection } from './studioSections.js';
import {
  isLiveBoardId,
  liveBoardAliases,
  STUDIO_LIVE_BOARD_IDS,
  STUDIO_LIVE_BOARDS,
  STUDIO_LIVE_COMPANIONS,
} from './studioLiveBoards.js';

describe('Studio live boards', () => {
  it('names only registered blocks, kept for saved pages and not offered as tools', () => {
    const ids = [...STUDIO_LIVE_BOARDS, ...STUDIO_LIVE_COMPANIONS].map((row) => row.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const row of [...STUDIO_LIVE_BOARDS, ...STUDIO_LIVE_COMPANIONS]) {
      expect(puckConfig.components[row.id], row.id).toBeTruthy();
      expect(row.name).toBeTruthy();
      expect(row.oneLiner).toBeTruthy();
      expect(PAGE_BLOCKS.some((tool) => tool.id === row.id), row.id).toBe(false);
    }
    expect(STUDIO_RECIPES).toEqual([]);
    expect(STUDIO_LIVE_BOARD_IDS).toEqual(STUDIO_LIVE_BOARDS.map((row) => row.id));
    expect(isLiveBoardId('NamesBoard')).toBe(true);
    expect(isLiveBoardId('ChessLobby')).toBe(true);
    expect(isLiveBoardId('HeroImage')).toBe(false);
    expect(liveBoardAliases('NamesBoard')).toMatch(/inscribe/);
  });

  it('has no start-screen menu and inserts no hall as a section', () => {
    expect(RECIPE_GROUPS).toEqual([]);
    for (const id of ['names-hall', 'ticket-hall', 'switch-hall', 'outcome-hall', 'chess-hall', 'locks-on-page', 'grid-hall']) {
      expect(() => buildStudioSection(id), id).toThrow(/no sections/i);
    }
  });
});
