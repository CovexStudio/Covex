import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import MobileStudioEditor, { appendMobileHistory, mobileAddBlock, mobileDuplicateBlock, mobileMoveBlock, mobileRemoveBlock, mobileUpdateBlock, studioSaveState } from '../MobileStudioEditor.jsx';
import puckConfig from '../../lib/puckConfig.jsx';

const page = {
  content: [
    { type: 'Hero', props: { id: 'hero-1', title: 'Before', keepMe: { nested: true } }, zones: { footer: ['keep'] } },
    { type: 'FAQItem', props: { id: 'faq-1', q: 'How?', a: 'Carefully.' } },
  ],
  root: { props: { backgroundPreset: 'aurora', unknownRoot: 'retained' } },
  zones: { sidebar: 'retained' },
};

describe('mobile Studio page-tree edits', () => {
  it('adds catalog blocks with unique IDs and keeps the rest of the page', () => {
    const first = mobileAddBlock(page, 'Paragraph');
    const second = mobileAddBlock(first, 'Paragraph');
    expect(second.content).toHaveLength(4);
    expect(second.content[2].type).toBe('Paragraph');
    expect(second.content[2].props.id).toBeTruthy();
    expect(second.content[3].props.id).not.toBe(second.content[2].props.id);
    expect(second.root).toBe(page.root);
    expect(second.zones).toBe(page.zones);
    expect(mobileAddBlock(page, 'NonexistentBlock')).toBe(page);
  });

  it('edits a known field without erasing unknown props or zones', () => {
    const next = mobileUpdateBlock(page, 0, { title: 'After' });
    expect(next.content[0].props.title).toBe('After');
    expect(next.content[0].props.keepMe).toEqual({ nested: true });
    expect(next.content[0].zones).toEqual({ footer: ['keep'] });
    expect(next.content[1]).toBe(page.content[1]);
    expect(page.content[0].props.title).toBe('Before');
  });

  it('reorders and removes blocks without changing their payloads', () => {
    const moved = mobileMoveBlock(page, 0, 1);
    expect(moved.content[0]).toBe(page.content[1]);
    expect(moved.content[1]).toBe(page.content[0]);
    expect(mobileMoveBlock(page, 0, -1)).toBe(page);
    const removed = mobileRemoveBlock(moved, 0);
    expect(removed.content).toEqual([page.content[0]]);
    expect(removed.root).toBe(page.root);
    expect(mobileRemoveBlock(page, 99)).toBe(page);
  });

  it('edits nested layout blocks and duplicates their child zones with new IDs', () => {
    const nested = {
      content: [{ type: 'GoldenGrid', props: { id: 'grid-1', ratio: 'golden' } }],
      root: { props: {} },
      zones: {
        'grid-1:left': [{ type: 'SectionBackground', props: { id: 'section-1', preset: 'aurora' } }],
        'grid-1:right': [{ type: 'Paragraph', props: { id: 'right-1', text: 'Right' } }],
        'section-1:section': [{ type: 'Heading', props: { id: 'child-1', text: 'Inside' } }],
      },
    };
    const edited = mobileUpdateBlock(nested, 0, { preset: 'midnight' }, 'grid-1:left');
    expect(edited.zones['grid-1:left'][0].props.preset).toBe('midnight');
    expect(edited.zones['grid-1:right']).toBe(nested.zones['grid-1:right']);
    const added = mobileAddBlock(nested, 'Paragraph', 'grid-1:left');
    expect(added.zones['grid-1:left']).toHaveLength(2);
    expect(added.content).toBe(nested.content);
    const movedChild = mobileMoveBlock(added, 1, -1, 'grid-1:left');
    expect(movedChild.zones['grid-1:left'][0].type).toBe('Paragraph');
    const copied = mobileDuplicateBlock(nested, 0);
    const copyId = copied.content[1].props.id;
    expect(copyId).not.toBe('grid-1');
    expect(copied.zones[`${copyId}:left`][0].props.id).not.toBe('section-1');
    const copiedSectionId = copied.zones[`${copyId}:left`][0].props.id;
    expect(copied.zones[`${copiedSectionId}:section`][0].props.text).toBe('Inside');
    expect(copied.zones['grid-1:left']).toBe(nested.zones['grid-1:left']);
    const copiedChild = mobileDuplicateBlock(nested, 0, 'grid-1:left');
    expect(copiedChild.zones['grid-1:left']).toHaveLength(2);
    expect(copiedChild.zones['grid-1:left'][1].props.id).not.toBe('section-1');
    expect(copiedChild.zones[`${copiedChild.zones['grid-1:left'][1].props.id}:section`][0].props.text).toBe('Inside');
    const removed = mobileRemoveBlock(copied, 0);
    expect(removed.zones['grid-1:left']).toBeUndefined();
    expect(removed.zones['section-1:section']).toBeUndefined();
    expect(removed.zones[`${copyId}:left`]).toBeTruthy();
  });

  it('renders labelled touch actions and a catalog from the actual Puck config', () => {
    const html = renderToStaticMarkup(<MobileStudioEditor data={page} liveData={{}} revision={7} onChange={() => {}} onOpenDrawer={() => {}} />);
    expect(html).toContain('aria-label="Mobile page editor"');
    expect(html).toContain('aria-label="Move Hero (text) up"');
    expect(html).toContain('aria-label="Move Hero (text) down"');
    expect(html).toContain('Search page blocks');
    expect(html).toContain('Add a block');
    expect(html).toContain('A local draft is attempted on this device');
    // The add list is the tool set: primitives only, no stamped Hero.
    expect(html).toContain('Wallet request');
    expect(html).not.toContain('Hero (image)');
    expect(html).toContain('Live revision 7');
  });

  it('uses the same five truthful draft and publish states as the Studio toolbar', () => {
    expect(studioSaveState({ dirty: true, draftState: 'saving', revision: 7 }).label).toBe('Saving on this device');
    expect(studioSaveState({ dirty: true, draftState: 'saved', revision: 7 }).label).toBe('Saved on this device');
    expect(studioSaveState({ dirty: true, draftState: 'unavailable', revision: 7 }).label).toBe('Device save unavailable');
    expect(studioSaveState({ saving: true, dirty: true, draftState: 'saved', revision: 7 }).label).toBe('Publishing');
    expect(studioSaveState({ dirty: false, draftState: 'clean', revision: 7 }).label).toBe('Live revision 7');
    expect(studioSaveState({ dirty: false, draftState: 'clean', revision: 0 }).label).toBe('No public page yet');

    const unavailable = renderToStaticMarkup(<MobileStudioEditor data={page} liveData={{}} dirty draftState="unavailable" revision={7} onChange={() => {}} onOpenDrawer={() => {}} />);
    expect(unavailable).toContain('Device save unavailable');
  });

  it('keeps a deletion undoable after typing, with consecutive keys in one step', () => {
    const added = mobileAddBlock(page, 'Paragraph');
    const typed1 = mobileUpdateBlock(added, 2, { text: 'H' });
    const typed2 = mobileUpdateBlock(typed1, 2, { text: 'Hello' });
    const removed = mobileRemoveBlock(typed2, 2);
    let history = appendMobileHistory([], page, added, { structural: true });
    history = appendMobileHistory(history, added, typed1, { group: 'paragraph:text' });
    history = appendMobileHistory(history, typed1, typed2, { group: 'paragraph:text' });
    history = appendMobileHistory(history, typed2, removed, { structural: true });
    expect(history).toHaveLength(3);
    expect(history.at(-1).after).toBe(removed);
    expect(history.at(-1).before).toBe(typed2);
    history = history.slice(0, -1);
    expect(history.at(-1).after).toBe(typed2);
    expect(history.at(-1).before).toBe(added);
  });

  it('supports every field type declared by the current Puck catalog', () => {
    const supported = new Set(['text', 'textarea', 'select', 'radio', 'array', 'custom']);
    const inspect = (fields) => {
      for (const field of Object.values(fields || {})) {
        expect(supported.has(field.type), `unsupported field type: ${field.type}`).toBe(true);
        if (field.type === 'array') inspect(field.arrayFields);
        if (field.type === 'custom') expect(typeof field.render).toBe('function');
      }
    };
    inspect(puckConfig.root?.fields);
    Object.values(puckConfig.components || {}).forEach((component) => inspect(component.fields));
  });
});
