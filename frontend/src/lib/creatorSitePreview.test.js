import { describe, expect, it, vi } from 'vitest';
import { loadCreatorSitePreview, inertCreatorPreviewHtml } from './creatorSitePreview.js';

describe('inert creator-site catalogue thumbnails', () => {
  it('removes executable and auto-navigating markup while preserving the page', () => {
    const html = [
      '<base href="https://example.invalid/">',
      '<meta http-equiv="refresh" content="0;url=https://example.invalid/">',
      '<style>main { color: teal; }</style>',
      '<main onload="alert(1)">before</main>',
      '<img src="/poster.png" onerror=alert(2)>',
      '<script>alert("inline")</script>',
      '<SCRIPT SRC="https://example.invalid/a.js"></SCRIPT>',
      '<script src="/bridge.js"/>',
      '<section>kept</section>',
      '<script>unterminated',
    ].join('');

    const inert = inertCreatorPreviewHtml(html);
    expect(inert).toContain('<style>main { color: teal; }</style>');
    expect(inert).toContain('<main>before</main>');
    expect(inert).toContain('<img src="/poster.png">');
    expect(inert).toContain('<section>kept</section>');
    expect(inert).not.toMatch(/<script\b/i);
    expect(inert).not.toMatch(/<base\b/i);
    expect(inert).not.toMatch(/<meta\b/i);
    expect(inert).not.toMatch(/\son[a-z]+\s*=/i);
  });

  it('sanitizes provided HTML before returning it and does not make a request', async () => {
    const request = vi.fn();
    const result = await loadCreatorSitePreview('abc123:0', {
      previewHtml: '<main>Published page</main><script src="/custom-ui-bridge.js"></script>',
      request,
    });

    expect(result).toEqual({
      state: 'ready',
      doc: { kind: 'html', html: '<main>Published page</main>' },
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('sanitizes creator HTML loaded from covenant details', async () => {
    const request = vi.fn().mockResolvedValue({
      covenant: {
        custom_ui_source: 'creator',
        custom_ui_html: '<article>Live page</article><script>window.bad = true</script>',
      },
    });

    const result = await loadCreatorSitePreview('def456:0', { request });
    expect(result.doc).toEqual({ kind: 'html', html: '<article>Live page</article>' });
    expect(request).toHaveBeenCalledTimes(1);
  });
});
