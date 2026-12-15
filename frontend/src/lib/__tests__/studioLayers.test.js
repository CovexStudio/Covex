import { describe, expect, it } from 'vitest';
import {
  duplicateStudioLayer,
  moveStudioLayer,
  removeStudioLayer,
  studioLayerLabel,
} from '../studioLayers.js';

const page = {
  root: { props: {} },
  content: [
    { type: 'HeroImage', props: { id: 'a', title: 'Vault' } },
    { type: 'OpcodeActionBar', props: { id: 'b' } },
    { type: 'Footer', props: { id: 'c' } },
  ],
};

describe('Studio layers', () => {
  it('names a block from its type and title', () => {
    expect(studioLayerLabel(page.content[0])).toBe('HeroImage, Vault');
    expect(studioLayerLabel(page.content[1])).toBe('OpcodeActionBar');
  });

  it('moves a layer without dropping the others', () => {
    const next = moveStudioLayer(page, 0, 2);
    expect(next.content.map((row) => row.props.id)).toEqual(['b', 'c', 'a']);
    expect(page.content[0].props.id).toBe('a');
  });

  it('duplicates a layer with a new id', () => {
    const next = duplicateStudioLayer(page, 0);
    expect(next.content).toHaveLength(4);
    expect(next.content[1].type).toBe('HeroImage');
    expect(next.content[1].props.id).not.toBe('a');
    expect(next.content[1].props.title).toBe('Vault');
  });

  it('removes a layer', () => {
    const next = removeStudioLayer(page, 1);
    expect(next.content.map((row) => row.type)).toEqual(['HeroImage', 'Footer']);
  });

  it('ignores out-of-range indexes', () => {
    expect(moveStudioLayer(page, 9, 0).content).toHaveLength(3);
    expect(duplicateStudioLayer(page, -1).content).toHaveLength(3);
    expect(removeStudioLayer(page, 8).content).toHaveLength(3);
  });
});
