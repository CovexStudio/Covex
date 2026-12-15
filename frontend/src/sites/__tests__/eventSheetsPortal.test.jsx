import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The payment review and move key sheets are position fixed; inside <main class="relative z-10">
// the site footer (z 10, later in the page) painted over them at phone width. They must render
// into document.body.
const src = readFileSync(join(__dirname, '..', 'CreatorEventPage.jsx'), 'utf8');

describe('event page sheets', () => {
  it('render the review sheet and the key sheet through a portal into document.body', () => {
    expect(src).toMatch(/import \{ createPortal \} from 'react-dom'/);
    expect(src).toMatch(/createPortal\(<ReviewSheet [^>]*\/>, document\.body\)/);
    expect(src).toMatch(/createPortal\(<KeySheet [\s\S]*?\/>, document\.body\)/);
  });
});
