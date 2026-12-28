import { describe, expect, it } from 'vitest';
import { liveLocalLook, requiresStudioSdk } from '../ideLifecycle.js';

describe('Studio preview SDK dependency', () => {
  it.each([
    '<script src="/site-sdk/v1.js"></script>',
    '<script defer src = "site-sdk/v1.js?cache=24#x"></script>',
    '<SCRIPT SRC=/site-sdk/v1.js></SCRIPT>',
  ])('recognizes and inlines the requested SDK for %s', html => {
    expect(requiresStudioSdk(html)).toBe(true);
    const doc = liveLocalLook({'index.html':{text:html}}, 'index.html', '', 'window.Covex = {};');
    expect(doc).toContain('<script>window.Covex = {};</script>');
    expect(doc).not.toContain('src=');
  });
  it.each([
    '<script src="/site-sdk/v1.js.old"></script>',
    '<script data-src="/site-sdk/v1.js"></script>',
    '<script src="https://elsewhere.invalid/site-sdk/v1.js"></script>',
    '<link rel="preload" href="/site-sdk/v1.js">',
    '<main>Write /site-sdk/v1.js here</main>',
    undefined,
  ])('leaves independent pages usable when the SDK is offline (%s)', html => {
    expect(requiresStudioSdk(html)).toBe(false);
  });
});
