import { describe, it, expect } from 'vitest';
import puckConfig from '../puckConfig.jsx';
import { PAGE_BLOCKS, LEGACY_PAGE_BLOCKS } from '../tools-catalog.js';
import { STUDIO_TOOL_IDS } from '../studioTools.jsx';

// THE PALETTE AND THE REGISTRY MUST DESCRIBE THE SAME SET OF BLOCKS.
//
// Two independent lists claim to name the page blocks a creator can use:
//   - puckConfig.components, the registry the editor and the public renderer read;
//   - PAGE_BLOCKS in tools-catalog.js, which is what the ToolsPalette displays.
// Nothing checked that they agreed, and they did not.
//
// Both directions are real defects, with different symptoms:
//   - a component in the REGISTRY but not the CATALOG is invisible in the palette, so the
//     one-click "Add" path can never reach it (GoldenGrid was in this state: registered,
//     filed under the layout category, and unreachable from the palette);
//   - an id in the CATALOG but not the REGISTRY is worse, because the palette shows an Add
//     button for it and CovenantStudio's onAddBlock validates against the registry and
//     silently returns, so the button looks live and does nothing at all.
//
// This is the gate that keeps the two honest.

const registered = Object.keys(puckConfig.components || {});
const catalogIds = PAGE_BLOCKS.map((b) => b.componentId || b.id).filter(Boolean);
// Blocks a saved page may still name. They render, but the palette does not offer them:
// a new page is built from the tools only.
const legacyIds = LEGACY_PAGE_BLOCKS.map((b) => b.componentId || b.id).filter(Boolean);

describe('page block catalog parity', () => {
  it('both lists are non-empty, so a broken import cannot make this vacuously pass', () => {
    // Rule 7 shape: a check that graded nothing must not look like a pass.
    expect(registered.length).toBeGreaterThan(30);
    expect(legacyIds.length).toBeGreaterThan(30);
    expect(catalogIds).toEqual([...STUDIO_TOOL_IDS]);
  });

  it('every catalog entry names a component the editor can actually add', () => {
    const reg = new Set(registered);
    const orphans = catalogIds.filter((id) => !reg.has(id));
    expect(orphans, `catalog ids with no component: ${orphans.join(', ')}`).toEqual([]);
  });

  it('every registered component is a tool or a legacy block a saved page can name', () => {
    const cat = new Set([...catalogIds, ...legacyIds]);
    // Root is the page wrapper, not an insertable block, so it is not a palette entry.
    // UnknownBlock is the fallback safePuckData writes when a page names a block
    // this catalog does not ship. A creator does not add it.
    const insertable = registered.filter((id) => id !== 'Root' && id !== 'UnknownBlock');
    const unreachable = insertable.filter((id) => !cat.has(id));
    expect(unreachable, `components in neither list: ${unreachable.join(', ')}`).toEqual([]);
  });

  it('catalog ids are unique, so no block is listed twice in the palette', () => {
    expect(catalogIds.length).toBe(new Set(catalogIds).size);
  });

  it('every catalog entry carries the copy the palette renders', () => {
    for (const b of PAGE_BLOCKS) {
      const id = b.componentId || b.id;
      expect(typeof b.name, `${id} name`).toBe('string');
      expect(b.name.length, `${id} name is empty`).toBeGreaterThan(0);
      expect(typeof b.category, `${id} category`).toBe('string');
    }
  });

  it('keeps the fallback block out of the insert drawer', () => {
    expect(puckConfig.categories.other?.visible).toBe(false);
    for (const cat of Object.values(puckConfig.categories || {})) {
      if (cat.visible === false) continue;
      expect(cat.components || []).not.toContain('UnknownBlock');
    }
  });

  it('every component the editor lists in a category really exists', () => {
    // puckConfig.categories drives the grouped sidebar; a stale id there renders an empty
    // group rather than an error, so it rots silently.
    const reg = new Set(registered);
    const bad = [];
    for (const [key, cat] of Object.entries(puckConfig.categories || {})) {
      for (const id of cat.components || []) {
        if (!reg.has(id)) bad.push(`${key}:${id}`);
      }
    }
    expect(bad, `category entries with no component: ${bad.join(', ')}`).toEqual([]);
  });
});
