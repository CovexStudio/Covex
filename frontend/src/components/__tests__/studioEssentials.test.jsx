import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import StudioEssentials from '../StudioEssentials.jsx';
import { STUDIO_ESSENTIAL_GROUPS } from '../../lib/studioEssentialGroups.js';
import puckConfig from '../../lib/puckConfig.jsx';
import { STUDIO_TOOL_IDS } from '../../lib/studioTools.jsx';

describe('essential Studio page tools', () => {
  it('names only blocks the editor can actually insert', () => {
    expect(STUDIO_ESSENTIAL_GROUPS.map((group) => group.title)).toEqual(['Layout', 'Text', 'Media', 'Lock']);
    const titles = STUDIO_ESSENTIAL_GROUPS.map((group) => group.title);
    expect(titles).not.toContain('Spend boards');
    const ids = STUDIO_ESSENTIAL_GROUPS.flatMap((group) => group.tools.map(([id]) => id));
    expect([...ids].sort()).toEqual([...STUDIO_TOOL_IDS].sort());
    expect(ids).not.toContain('ShineCTA');
    expect(ids).not.toContain('OpcodeActionBar');
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(puckConfig.components[id], id).toBeTruthy();
    }
  });

  it('renders every tool as its own button', () => {
    const html = renderToStaticMarkup(<StudioEssentials onAdd={() => {}} />);
    expect(html).toContain('Tools');
    for (const group of STUDIO_ESSENTIAL_GROUPS) {
      expect(html).toContain(group.title);
      for (const [, label] of group.tools) expect(html).toContain(label);
    }
  });
});
