import { describe, it, expect, beforeEach } from 'vitest';
import {
  saveDraft, loadDraft, clearDraft, draftAge, pageDiffers, serializePage,
  createStudioDraftExport, parseStudioDraftExport, STUDIO_DRAFT_SCHEMA,
} from '../studioDraft.js';

// THE DRAFT CONTRACT.
//
// The defect this closes: the Studio kept the entire canvas in one in-memory ref until
// the creator pressed Publish. There was no beforeunload guard, no dirty flag and no
// autosave anywhere in the page, and server-side autosave is impossible because every
// publish costs one wallet signature (lib/ownership.js). So closing the tab, following
// the toolbar's own "Back to covenant" link, or a browser crash silently destroyed the
// work with no warning and no way back.
//
// The draft is local-only by design. These tests pin the behaviours the editor relies
// on, including the ones that must NOT throw: the editor may never be taken down by a
// storage failure, because storage is advisory and the in-memory tree is the truth.

const PAGE = { content: [{ type: 'Heading', props: { id: 'h-1', text: 'Hello' } }], root: { props: {} } };

// A minimal localStorage double. The real one is absent under jsdom-less vitest configs
// and throws in private mode, both of which the module must survive.
function installStorage(impl) {
  globalThis.localStorage = impl;
}

function workingStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

beforeEach(() => {
  installStorage(workingStorage());
});

describe('draft round trip', () => {
  it('stores and restores a page tree for one covenant', () => {
    expect(saveDraft('cov1', PAGE)).toBe(true);
    const got = loadDraft('cov1');
    expect(got).not.toBeNull();
    expect(got.data).toEqual(PAGE);
    expect(got.savedAt).toBeGreaterThan(0);
  });

  it('keeps drafts for different covenants apart', () => {
    const other = { content: [{ type: 'Paragraph', props: { id: 'p-1' } }], root: { props: {} } };
    saveDraft('cov1', PAGE);
    saveDraft('cov2', other);
    expect(loadDraft('cov1').data).toEqual(PAGE);
    expect(loadDraft('cov2').data).toEqual(other);
  });

  it('returns null when this covenant has no draft', () => {
    expect(loadDraft('never-saved')).toBeNull();
  });

  it('clears a draft, which is what a successful publish does', () => {
    saveDraft('cov1', PAGE);
    clearDraft('cov1');
    expect(loadDraft('cov1')).toBeNull();
  });

  it('refuses a draft with no covenant id rather than writing a shared key', () => {
    expect(saveDraft('', PAGE)).toBe(false);
    expect(saveDraft(null, PAGE)).toBe(false);
    expect(loadDraft('')).toBeNull();
  });
});

describe('storage failures never reach the editor', () => {
  it('declines the write when storage is absent, and does not throw', () => {
    installStorage(undefined);
    expect(() => saveDraft('cov1', PAGE)).not.toThrow();
    expect(saveDraft('cov1', PAGE)).toBe(false);
    expect(loadDraft('cov1')).toBeNull();
    expect(() => clearDraft('cov1')).not.toThrow();
  });

  it('declines the write when storage throws, which is private mode', () => {
    installStorage({
      getItem: () => { throw new Error('private mode'); },
      setItem: () => { throw new Error('private mode'); },
      removeItem: () => { throw new Error('private mode'); },
    });
    expect(saveDraft('cov1', PAGE)).toBe(false);
    expect(loadDraft('cov1')).toBeNull();
    expect(() => clearDraft('cov1')).not.toThrow();
  });

  it('declines a quota-exceeded write instead of taking the canvas down', () => {
    installStorage({
      getItem: () => null,
      setItem: () => { const e = new Error('QuotaExceededError'); e.name = 'QuotaExceededError'; throw e; },
      removeItem: () => {},
    });
    expect(saveDraft('cov1', PAGE)).toBe(false);
  });

  it('refuses a tree past the size ceiling rather than throwing on quota', () => {
    const s = workingStorage();
    installStorage(s);
    // An image block carrying an inlined data: URI is the realistic way a tree gets huge.
    const huge = { content: [{ type: 'Image', props: { id: 'i-1', src: 'x'.repeat(600 * 1024) } }], root: { props: {} } };
    expect(saveDraft('cov1', huge)).toBe(false);
    expect(s._map.size).toBe(0);
  });

  it('drops a malformed entry instead of failing on every mount', () => {
    const s = workingStorage();
    installStorage(s);
    s.setItem('covex.studio.draft.cov1', 'not json at all');
    expect(loadDraft('cov1')).toBeNull();
    expect(s.getItem('covex.studio.draft.cov1')).toBeNull();
  });

  it('drops an entry whose shape is not a Puck tree', () => {
    const s = workingStorage();
    installStorage(s);
    s.setItem('covex.studio.draft.cov1', JSON.stringify({ savedAt: 1, data: { nope: true } }));
    expect(loadDraft('cov1')).toBeNull();
  });
});

describe('change detection drives the dirty flag', () => {
  it('reports no difference for identical trees', () => {
    expect(pageDiffers(PAGE, JSON.parse(JSON.stringify(PAGE)))).toBe(false);
  });

  it('reports a difference when a block is added', () => {
    const more = { ...PAGE, content: [...PAGE.content, { type: 'Spacer', props: { id: 's-1' } }] };
    expect(pageDiffers(PAGE, more)).toBe(true);
  });

  it('reports a difference when only a prop changed', () => {
    const edited = { ...PAGE, content: [{ type: 'Heading', props: { id: 'h-1', text: 'Goodbye' } }] };
    expect(pageDiffers(PAGE, edited)).toBe(true);
  });

  it('reports a difference when the root theme changed, which Theme apply does', () => {
    const themed = { ...PAGE, root: { props: { accentColor: '#70C7BA' } } };
    expect(pageDiffers(PAGE, themed)).toBe(true);
  });

  it('treats an unserializable tree as unchanged rather than looping on a false dirty', () => {
    const cyclic = { content: [], root: { props: {} } };
    cyclic.self = cyclic;
    expect(serializePage(cyclic)).toBeNull();
    expect(pageDiffers(cyclic, PAGE)).toBe(false);
  });
});

describe('draft age phrasing', () => {
  const now = 1_700_000_000_000;
  it('says just now under a minute', () => {
    expect(draftAge(now - 30_000, now)).toBe('just now');
  });
  it('counts minutes, singular and plural', () => {
    expect(draftAge(now - 60_000, now)).toBe('1 minute ago');
    expect(draftAge(now - 5 * 60_000, now)).toBe('5 minutes ago');
  });
  it('counts hours then days', () => {
    expect(draftAge(now - 60 * 60_000, now)).toBe('1 hour ago');
    expect(draftAge(now - 3 * 60 * 60_000, now)).toBe('3 hours ago');
    expect(draftAge(now - 26 * 60 * 60_000, now)).toBe('1 day ago');
    expect(draftAge(now - 72 * 60 * 60_000, now)).toBe('3 days ago');
  });
  it('never renders a negative age from a clock skew', () => {
    expect(draftAge(now + 60_000, now)).toBe('just now');
  });
  it('survives a missing timestamp', () => {
    expect(() => draftAge(undefined, now)).not.toThrow();
  });
});

describe('the draft never carries anything secret', () => {
  it('stores exactly the tree it was given and no ambient state', () => {
    const s = workingStorage();
    installStorage(s);
    saveDraft('cov1', PAGE);
    const raw = s.getItem('covex.studio.draft.cov1');
    const parsed = JSON.parse(raw);
    expect(Object.keys(parsed).sort()).toEqual(['data', 'savedAt']);
    expect(parsed.data).toEqual(PAGE);
  });

  it('is keyed per covenant under one namespaced prefix', () => {
    const s = workingStorage();
    installStorage(s);
    saveDraft('abc123', PAGE);
    expect([...s._map.keys()]).toEqual(['covex.studio.draft.abc123']);
  });
});

describe('portable Studio backup', () => {
  it('round trips a versioned page for the same covenant', () => {
    const body = createStudioDraftExport('cov1', 7, PAGE, 1_700_000_000_000);
    expect(JSON.parse(body)).toEqual({
      schema: STUDIO_DRAFT_SCHEMA,
      covenantId: 'cov1',
      baseRevision: 7,
      exportedAt: 1_700_000_000_000,
      data: PAGE,
    });
    expect(parseStudioDraftExport(body, 'cov1')).toEqual({
      data: PAGE,
      baseRevision: 7,
      exportedAt: 1_700_000_000_000,
    });
  });

  it('refuses another covenant, malformed JSON and unknown schema', () => {
    const body = createStudioDraftExport('cov1', 1, PAGE);
    expect(() => parseStudioDraftExport(body, 'cov2')).toThrow('does not belong');
    expect(() => parseStudioDraftExport('not json', 'cov1')).toThrow('not a valid');
    expect(() => parseStudioDraftExport(JSON.stringify({
      schema: 'future-format', covenantId: 'cov1', data: PAGE,
    }), 'cov1')).toThrow('unsupported format');
  });

  it('does not include ambient wallet or signature data', () => {
    const parsed = JSON.parse(createStudioDraftExport('cov1', 2, PAGE));
    expect(Object.keys(parsed).sort()).toEqual([
      'baseRevision', 'covenantId', 'data', 'exportedAt', 'schema',
    ]);
    expect(JSON.stringify(parsed)).not.toContain('signature');
    expect(JSON.stringify(parsed)).not.toContain('privateKey');
  });
});
