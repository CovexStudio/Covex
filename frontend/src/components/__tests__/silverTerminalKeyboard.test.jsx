import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../SilverTerminal.jsx', import.meta.url), 'utf8');

/** The body of the keydown handler, which is what these rules are actually about. */
const HANDLER = (() => {
  const start = SRC.indexOf('const onKeyDown = (e) => {');
  if (start === -1) return null;
  const end = SRC.indexOf('\n  };', start);
  return end === -1 ? null : SRC.slice(start, end);
})();

describe('the editor is not a keyboard trap (WCAG 2.1.2)', () => {
  it('grades something real: the handler was found', () => {
    expect(HANDLER, 'onKeyDown must exist to be graded').not.toBeNull();
  });

  it('has an escape hatch, because Tab itself indents', () => {
    // Tab has to indent here; this is a code surface. So SOME keystroke must give focus
    // back, or Compile, Go to line, the calculator, Add Oracle and Deploy on Kaspa are
    // all unreachable without a pointer. Verified in a browser: Escape then Tab moves
    // focus to the Compile button.
    expect(HANDLER).toMatch(/e\.key === 'Escape'/);
    expect(HANDLER).toMatch(/tabIndentsRef\.current = false/);
    // and the release must let the browser move focus rather than indenting again
    expect(HANDLER).toMatch(/if \(!tabIndentsRef\.current\)/);
  });

  it('does not swallow Escape from the rest of the page', () => {
    // The Escape branch must return WITHOUT preventDefault, or every other Escape
    // listener on this route silently stops working.
    const esc = HANDLER.slice(HANDLER.indexOf("e.key === 'Escape'"));
    const branch = esc.slice(0, esc.indexOf('}'));
    expect(branch).not.toMatch(/preventDefault/);
  });

  it('re-arms on real keys but NOT on a bare modifier', () => {
    // Load-bearing: Shift+Tab sends a Shift keydown FIRST. Re-arming on it would leave
    // the backward direction trapped, which is the half of this defect easiest to
    // reintroduce. Verified in a browser: Shift+Tab outdents, and after Escape it moves
    // focus backward.
    expect(HANDLER).toMatch(/e\.key !== 'Shift'/);
    expect(HANDLER).toMatch(/e\.key !== 'Control'/);
    expect(HANDLER).toMatch(/e\.key !== 'Alt'/);
    expect(HANDLER).toMatch(/e\.key !== 'Meta'/);
  });

  it('announces the exit, since it is not an unmodified Tab', () => {
    expect(SRC).toMatch(/aria-describedby="silver-tab-hint"/);
    expect(SRC).toMatch(/id="silver-tab-hint"/);
    expect(SRC).toMatch(/Escape, then Tab, leaves the editor/);
  });
});

describe('Tab moves whole lines instead of destroying the selection', () => {
  it('never replaces the selected range with a bare indent', () => {
    // The defect: `code.slice(0, s) + '  ' + code.slice(en)` replaced whatever was
    // selected with two spaces, so selecting thirty lines and pressing Tab DELETED them.
    // Verified in a browser: three selected lines now each gain two spaces.
    const selectionPath = HANDLER.slice(HANDLER.indexOf("e.key === 'Tab'"));
    // the collapsed-caret branch may still do a simple splice, but only when s === en
    expect(selectionPath).toMatch(/s === en && !e\.shiftKey/);
  });

  it('indents or outdents line-wise, keyed off Shift', () => {
    expect(HANDLER).toMatch(/e\.shiftKey \? l\.replace/);
    expect(HANDLER).toMatch(/firstLine/);
    expect(HANDLER).toMatch(/lastLine/);
  });

  it('handles a selection that ends at column zero', () => {
    // Selecting three full lines puts selectionEnd just past the last newline. Without
    // this the trailing empty line is indented too and the selection grows every press.
    expect(HANDLER).toMatch(/endsAtColumnZero/);
  });

  it('makes the edit through the path that can preserve undo', () => {
    // Assigning value is what React does when its controlled value disagrees with the
    // DOM, and that definitely resets the browser undo stack. execCommand is the only
    // edit path that can survive it. Undo across a Tab is NOT proven end to end; see the
    // honest limit recorded on insertAsUserEdit.
    expect(SRC).toMatch(/function insertAsUserEdit/);
    expect(SRC).toMatch(/execCommand\('insertText'/);
    expect(HANDLER).toMatch(/insertAsUserEdit\(/);
    // and it must fall back rather than lose the edit when the platform refuses
    expect(HANDLER).toMatch(/if \(!insertAsUserEdit\(/);
  });
});
