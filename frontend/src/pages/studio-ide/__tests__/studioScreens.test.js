import { describe, expect, it } from 'vitest';
import { readScreen, setScreen, staticLook, SCENES } from '../ideLifecycle.js';
import { changedArgs, changedFiles, changedLines, parse } from '../remixDiff.js';
import { blockCode } from '../ideBlocks.js';
import { sha256Hex } from '../../../lib/platform/codec.js';

const html = '<body><main>Original</main><script src="app.js"></script></body>';
const edit = { title: 'Review <now>', message: '$& or </section><script>1</script>', tone: 'amber' };

describe('Studio screen authoring', () => {
  it('previews every lifecycle without running scripts or modifying project files', () => {
    const files = { 'index.html': { text: html } };
    expect(Object.keys(SCENES)).toEqual(['draft', 'pending', 'upcoming', 'waiting', 'active',
      'signature', 'oracle', 'settling', 'completed', 'claimable', 'claimed', 'expired',
      'refund', 'refunded', 'cancelled', 'error']);
    for (const screen of Object.keys(SCENES)) {
      const doc = staticLook(files, screen);
      expect(doc).toContain('data-covex-screen="' + screen + '"');
      expect(doc).toContain("default-src 'none'");
      expect(doc).not.toContain('<script');
      expect(files['index.html'].text).toBe(html);
    }
    expect(staticLook(files)).not.toContain('data-covex-screen');
  });
  it('inserts inert templates as literal text, updates one screen at a time and removes only generated content', () => {
    const waiting = setScreen(html, 'waiting', edit);
    expect(waiting).toContain('<template data-covex-screen="waiting">');
    expect(staticLook({ 'index.html': { text: waiting } }, 'waiting')).not.toContain('<template');
    expect(staticLook({ 'index.html': { text: waiting } })).toContain('<template data-covex-screen="waiting">');
    expect(waiting).toContain('&lt;/section&gt;&lt;script&gt;');
    expect(readScreen(waiting, 'waiting')).toEqual({ ...edit, saved: true });
    const updated = setScreen(setScreen(waiting, 'draft', edit), 'draft', { ...edit, title: 'Draft only' });
    expect(readScreen(updated, 'draft').title).toBe('Draft only');
    expect(readScreen(updated, 'waiting').title).toBe(edit.title);
    expect(setScreen(updated, 'draft', null).trim()).toContain('<main>Original</main>');
    expect(updated).toContain('<script src="app.js">');
  });
  it('refuses to overwrite hand edits and duplicate regions', () => {
    const waiting = setScreen(html, 'waiting', edit);
    expect(() => setScreen(waiting.replace('<h2>', '<h2 id="mine">'), 'waiting', edit)).toThrow(/custom markup/);
    expect(() => setScreen(waiting + waiting, 'waiting', edit)).toThrow();
    expect(() => setScreen(html, 'other', edit)).toThrow();
  });
  it('builds accessible contract components without fabricated values or automatic actions', () => {
    expect(blockCode('terms', 'terms').html).toContain('<summary>Contract terms</summary>');
    expect(blockCode('review', 'summary').html).toContain('data-review="fee">Unavailable');
    expect(blockCode('availability', 'gate').html).toContain('disabled aria-describedby="gate-reason"');
  });
});

describe('Remix change review', () => {
  it('shows removed and added lines at their original positions', () => {
    expect(changedLines('a\nb\nc', 'a\nx\nb\ny')).toEqual([
      { sign: '+', line: 2, text: 'x' }, { sign: '-', line: 3, text: 'c' }, { sign: '+', line: 4, text: 'y' },
    ]);
  });
  it('shows constructor edits and removed inputs separately', () => {
    const original = { source: 'contract Example(byte[2] address, int amount) {}', args: [{ kind: 'bytes', value: [1, 2] }, { kind: 'int', value: 3 }] };
    const changes = changedArgs(original, parse('contract New(byte[2] address) {}').params, { address: 'abcd' });
    expect(changes[0]).toMatchObject({ left: 'byte[2] address = 0102', right: 'byte[2] address = abcd' });
    expect(changes[1]).toMatchObject({ left: 'int amount = 3', right: null });
  });
  it('separates site additions, removals and content changes from untouched files', () => {
    const hash = sha256Hex(new TextEncoder().encode('old'));
    expect(changedFiles({ a: hash, b: hash, c: hash }, { b: 'new', c: 'old', d: 'added' })).toEqual([
      { path: 'a', action: 'Removed' }, { path: 'b', action: 'Modified' }, { path: 'd', action: 'Added' },
    ]);
  });
});
