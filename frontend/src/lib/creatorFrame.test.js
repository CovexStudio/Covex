import { describe, expect, it } from 'vitest';
import { creatorDocumentForFrame, sendCreatorDocument } from './creatorFrame.js';

describe('creator frame document', () => {
  it('drops a base element before the frame parses the page', () => {
    const html = [
      '<!doctype html><html><head>',
      '<base href="https://covex.studio/"/>',
      '<link rel="stylesheet" href="/theme.css">',
      '</head><body>',
      '<img src="/bg-chess.jpg?v=2">',
      '<img src="pieces/wp.svg">',
      '</body></html>',
    ].join('');
    const out = creatorDocumentForFrame(html);
    expect(out).not.toMatch(/<base\b/i);
    expect(out).toContain('<link rel="stylesheet" href="/theme.css">');
    expect(out).toContain('<img src="/bg-chess.jpg?v=2">');
    expect(out).toContain('<img src="pieces/wp.svg">');
  });

  it('drops a multiline base tag and leaves words that only start with base', () => {
    const html = '<p>baseline</p><base\n href="https://covex.studio/" /><baseline href="x"></baseline>';
    expect(creatorDocumentForFrame(html)).toBe('<p>baseline</p><baseline href="x"></baseline>');
  });

  it('posts the page without the base tag', () => {
    const posted = [];
    const frame = { contentWindow: { postMessage: (message) => posted.push(message) } };
    const sent = sendCreatorDocument(frame, '<base href="https://covex.studio/"><main>board</main>');
    expect(sent).toBe(true);
    expect(posted).toEqual([{ type: 'COVEX_CREATOR_DOCUMENT', html: '<main>board</main>' }]);
  });

  it('does not post when the frame has no window', () => {
    expect(sendCreatorDocument(null, '<main>board</main>')).toBe(false);
    expect(sendCreatorDocument({}, '<main>board</main>')).toBe(false);
  });
});
