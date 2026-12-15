import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { PREVIEW_CSP, PREVIEW_SANDBOX, buildSrcdoc, isOpaqueScriptSandbox, previewIframeProps } from '../codeSandbox.js';
import CodeWorkspace from '../CodeWorkspace.jsx';

describe('Code preview sandbox and CSP', () => {
  it('uses allow-scripts only, never allow-same-origin', () => {
    const props = previewIframeProps('<p>hi</p>');
    expect(props.sandbox).toBe('allow-scripts');
    expect(props.sandbox).toBe(PREVIEW_SANDBOX);
    expect(isOpaqueScriptSandbox(props.sandbox)).toBe(true);
    expect(String(props.sandbox)).not.toMatch(/allow-same-origin/);
    expect(props.srcDoc).toBe('<p>hi</p>');
  });

  it('embeds a strict CSP with no network in the srcdoc', () => {
    const html = buildSrcdoc({ bodyHtml: '<div id="app"></div>', scripts: ['void 0;'] });
    expect(html).toContain(`content="${PREVIEW_CSP}"`);
    expect(PREVIEW_CSP).toContain("connect-src 'none'");
    expect(PREVIEW_CSP).toContain("default-src 'none'");
    expect(PREVIEW_CSP).not.toMatch(/esm\.sh|unpkg|jsdelivr|cdn\./i);
    expect(html).toContain('<script>');
    expect(html).toContain('void 0;');
  });

  it('renders the workspace iframe with the exact sandbox attribute', () => {
    const markup = renderToStaticMarkup(createElement(CodeWorkspace, { value: { files: { 'index.html': '<div></div>' }, entry: 'index.html' } }));
    expect(markup).toContain('sandbox="allow-scripts"');
    expect(markup).not.toContain('allow-same-origin');
    expect(markup).toContain('<iframe');
  });
});
