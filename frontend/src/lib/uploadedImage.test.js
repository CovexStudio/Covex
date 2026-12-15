import { describe, it, expect } from 'vitest';
import { isUploadedImg } from './uploadedImage.js';
import { isUploadedImg as fromShared } from './puckShared';

// The one image rule on a covenant page (OPTION 1: uploaded, never linked). Every renderer in
// the block catalogue, the covenant page's background layer and the design-code validator
// apply this function, and the backend's creator_images.rs mirrors it case for case, so the
// table below is the contract both sides are held to.
describe('isUploadedImg', () => {
  it('accepts an uploaded image (a data:image URI) and a same-origin path', () => {
    for (const v of ['data:image/png;base64,iVBORw0KGgo=', 'data:image/svg+xml;utf8,<svg/>', 'data:image/webp;base64,AA==', '/covex-logo-192.png', '/a/b.png']) {
      expect(isUploadedImg(v), v).toBe(true);
    }
  });
  it('refuses every remote reference, however it is spelled', () => {
    for (const v of ['https://example.com/a.png', 'http://example.com/a.png', '//example.com/a.png', '/\\example.com/a.png', 'HTTPS://example.com/a.png', ' https://example.com/a.png', 'ftp://example.com/a.png', 'javascript:alert(1)', 'data:text/html,<b>x</b>', 'data:application/octet-stream;base64,AA==', 'covex-logo.png', 'example.com/a.png']) {
      expect(isUploadedImg(v), v).toBe(false);
    }
  });
  it('refuses anything that is not a non-empty string', () => {
    for (const v of ['', null, undefined, 0, 42, {}, [], true]) expect(isUploadedImg(v)).toBe(false);
  });
  it('is the same function the block catalogue imports from puckShared', () => {
    expect(fromShared).toBe(isUploadedImg);
  });
});
