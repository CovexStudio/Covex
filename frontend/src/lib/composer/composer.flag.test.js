import { describe, it, expect, afterEach } from 'vitest';
import { composerEnabled } from './flag';

// Fail-closed kill switch for the visual AND/OR covenant composer (plan I1).
// Build-time Vite env VITE_COVEX_COMPOSER, OFF unless EXPLICITLY '1' / 'true'.
// Absent, empty, falsy-looking, or garbage values must all read as disabled,
// so a misconfigured deploy can never accidentally expose the composer.

describe('composerEnabled build flag (fail-closed)', () => {
  const orig = import.meta.env.VITE_COVEX_COMPOSER;
  afterEach(() => {
    if (orig === undefined) delete import.meta.env.VITE_COVEX_COMPOSER;
    else import.meta.env.VITE_COVEX_COMPOSER = orig;
  });

  it('defaults OFF (unset env -> false)', () => {
    delete import.meta.env.VITE_COVEX_COMPOSER;
    expect(composerEnabled()).toBe(false);
  });

  it('turns on ONLY for the explicit enables "1" / "true" (and boolean true)', () => {
    import.meta.env.VITE_COVEX_COMPOSER = '1';
    expect(composerEnabled()).toBe(true);
    import.meta.env.VITE_COVEX_COMPOSER = 'true';
    expect(composerEnabled()).toBe(true);
    import.meta.env.VITE_COVEX_COMPOSER = true;
    expect(composerEnabled()).toBe(true);
  });

  it('stays OFF for explicit disables', () => {
    for (const v of ['0', 'false', 'no', 'off']) {
      import.meta.env.VITE_COVEX_COMPOSER = v;
      expect(composerEnabled(), `value ${JSON.stringify(v)} must disable`).toBe(false);
    }
  });

  it('stays OFF for empty and garbage values (anything but the explicit enables)', () => {
    // NOTE: real Vite env values are ALWAYS strings; vitest's import.meta.env
    // proxy also stringifies assignments (numeric 1 becomes the documented
    // enable '1'), so the garbage set below is the string universe plus a few
    // coerced non-strings that stringify to non-enables.
    for (const v of ['', ' ', 'TRUE', 'True', ' 1', '1 ', 'yes', 'on', 'enabled', '2', 'null', 'undefined', 0, null]) {
      import.meta.env.VITE_COVEX_COMPOSER = v;
      expect(composerEnabled(), `value ${JSON.stringify(v)} must disable`).toBe(false);
    }
  });
});
