import { describe, it, expect } from 'vitest';
import { validateDesignCode, designCodeToTheme } from './designPresets.js';

// A design code typed in the terminal can name a background image. Since the page editor's
// OPTION 1 that image is an upload (a data:image URI) and never a link: the covenant page
// renders nothing for a remote address (lib/uploadedImage.js) and the backend refuses to store
// one, so the validator says so up front instead of letting a creator publish a blank backdrop.
describe('validateDesignCode background_image (uploaded only)', () => {
  it('refuses a linked image with a message that says so', () => {
    for (const v of ['https://example.com/bg.jpg', 'http://example.com/bg.jpg', '//example.com/bg.jpg']) {
      const [ok, errs] = validateDesignCode({ accent: '#49EACB', background_image: v });
      expect(ok, v).toBe(false);
      expect(errs.join(' ')).toMatch(/background_image.*uploaded image.*not a link/);
    }
  });
  it('accepts an uploaded image and carries it into the theme unchanged', () => {
    const uri = 'data:image/png;base64,iVBORw0KGgo=';
    const [ok, theme] = validateDesignCode({ accent: '#49EACB', background_image: uri });
    expect(ok).toBe(true);
    expect(designCodeToTheme(theme).background_image).toBe(uri);
  });
  it('still caps the size of an uploaded image', () => {
    const [ok, errs] = validateDesignCode({ background_image: 'data:image/png;base64,' + 'A'.repeat(900 * 1024) });
    expect(ok).toBe(false);
    expect(errs.join(' ')).toMatch(/too large/);
  });
  it('leaves a design code with no background_image alone', () => {
    expect(validateDesignCode({ accent: '#49EACB' })[0]).toBe(true);
    expect(validateDesignCode({ accent: '#49EACB', background_image: null })[0]).toBe(true);
  });
  it('keeps refusing the other malformed fields', () => {
    const [ok, errs] = validateDesignCode({ accent: 'teal', layout: 'nope' });
    expect(ok).toBe(false);
    expect(errs.length).toBe(2);
  });
});
