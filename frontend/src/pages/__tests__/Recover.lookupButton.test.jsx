import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { covenantIdArg } from '../../lib/covenantId.js';

// THE BREAK-GLASS PAGE'S "Look up" BUTTON DID NOTHING BUT LIE.
//
// Measured on the working tree at localhost:5199/recover with a real txid in the
// field (c23935a1...9c08, a covenant holding 1,118,967 KAS): clicking "Look up"
// produced exactly one request, GET /api/covenants/%5Bobject%20Object%5D, and the
// page rendered "Covenant not found, or it has no recovery data on record."
// Pressing Enter in the same field with the same value requested the real id and
// loaded the kit. The cause was one character of binding: the Button spreads props
// straight onto <button>, so `onClick={lookup}` handed lookup the React synthetic
// click event as its id argument, and String(event) is "[object Object]".
//
// This page exists for the moment everything else has failed. It is the last
// surface allowed to be wrong about whether a covenant exists.
//
// The repo has no jsdom (see frontend/package.json devDependencies), so the click
// cannot be dispatched here. Both halves of the fix are pinned instead: the binding
// at the call site, and the coercion inside the handler that makes the binding
// unable to matter. covenantIdArg's own behaviour is covered in
// lib/__tests__/covenantId.test.js.

const RECOVER = readFileSync(fileURLToPath(new URL('../Recover.jsx', import.meta.url)), 'utf8');

describe('the /recover "Look up" button passes an id, never a click event', () => {
  it('never binds lookup bare to onClick', () => {
    // The exact defect. Any wrapper is fine; the bare reference is not.
    expect(RECOVER).not.toMatch(/onClick=\{lookup\}/);
    expect(RECOVER).toMatch(/onClick=\{\(\) => lookup\(/);
  });

  it('resolves the handler argument through covenantIdArg, not String(idArg ?? txid)', () => {
    // The belt-and-braces half: whatever any future call site passes, the handler
    // only accepts something that could be an id. This is what makes the fix
    // survive someone re-binding the button.
    expect(RECOVER).toMatch(/const lookup = async \(idArg\) => \{\s*\n\s*const id = covenantIdArg\(idArg, txid\);/);
    expect(RECOVER).not.toMatch(/String\(idArg \?\? txid\)/);
  });

  it('keeps the three ways in of this handler agreeing on the id', () => {
    // The button, Enter in the field, and the ?id= deep link all reach lookup.
    // They disagreed: two worked and one did not, which is precisely why the
    // button read as dead rather than broken.
    expect(RECOVER).toMatch(/if \(e\.key === 'Enter'\) lookup\(\)/);
    expect(RECOVER).toMatch(/if \(id\) \{ setTxid\(id\); lookup\(id\); \}/);
    const eventArg = { type: 'click', target: {}, preventDefault() {} };
    const typed = 'c23935a160c343032cf209c7e07ee6e3c5211ed56919e479b34c07d149989c08';
    // What each of the three now resolves to, given the same typed value.
    expect(covenantIdArg(eventArg, typed)).toBe(typed);   // the button
    expect(covenantIdArg(undefined, typed)).toBe(typed);  // Enter
    expect(covenantIdArg(typed, typed)).toBe(typed);      // the deep link
  });
});
