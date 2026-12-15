// walletSigner.wasmContract.test.js
//
// THE TEST THAT WOULD HAVE CAUGHT THE BUG.
//
// Every wallet money path in walletSigner.js used to end at kaspa-wasm's verifyInputSignature:
// the spend verify, the wallet deploy verify, and the pre-submit deploy bind all called it to
// prove a signature was really over the transaction rebuilt on this device. That export DOES
// NOT EXIST in the installed @onekeyfe/kaspa-wasm build. Grep its shipped kaspa.js and you get
// zero hits; the only verify export in its type declarations is verifyMessage. So all three
// checks hit their "unavailable in this build" branch, every wallet-signed deploy refused with
// a message naming a build property no user can change, and NOTHING in the test suite went red,
// because each suite's vi.mock invented a verifyInputSignature of its own.
//
// A mocked module can only ever tell you the code agrees with the mock. This file compares the
// code against the INSTALLED PACKAGE'S OWN type declarations instead: every wasm symbol the
// source destructures out of the module must actually be exported by node_modules'
// @onekeyfe/kaspa-wasm/kaspa.d.ts. A future edit that reaches for another absent export goes
// red here, at the only layer that can see the real package.
//
// It reads the SOURCE rather than importing it, deliberately: importing would resolve the mock
// again, and there is no mock in this file for exactly that reason.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
// frontend/src/lib/redeemer -> frontend is three levels up.
const FRONTEND = resolve(HERE, '..', '..', '..');
const DTS_PATH = resolve(FRONTEND, 'node_modules', '@onekeyfe', 'kaspa-wasm', 'kaspa.d.ts');
const JS_PATH = resolve(FRONTEND, 'node_modules', '@onekeyfe', 'kaspa-wasm', 'kaspa.js');

const dts = readFileSync(DTS_PATH, 'utf8');
const kaspaJs = readFileSync(JS_PATH, 'utf8');

// Every name the installed package declares as an export. Covers the shapes wasm-bindgen emits:
// `export function X`, `export class X`, `export enum X`, `export interface X`, `export const X`,
// `export type X`, and the `export declare ...` variants.
function declaredExports(source) {
  const names = new Set();
  const re = /^export\s+(?:declare\s+)?(?:abstract\s+)?(?:function|class|enum|interface|const|let|var|type)\s+([A-Za-z_$][\w$]*)/gm;
  let m;
  while ((m = re.exec(source)) !== null) names.add(m[1]);
  return names;
}
const EXPORTED = declaredExports(dts);

// Every symbol a source file pulls out of the wasm module namespace. The wasm namespace only
// ever arrives through the kasSigner bootstrap, and every call site binds it to `k`, so this
// catches both `const { A, B } = k;` and any `k.C` member access.
function wasmSymbolsUsedBy(sourcePath) {
  const src = readFileSync(sourcePath, 'utf8');
  const names = new Set();
  const destructure = /const\s*\{([^}]*)\}\s*=\s*(?:await\s+)?(?:k|loadWasm\(\)|loadWasmDeploy\(\)|requireKaspaWasm\(\))\s*;/g;
  let m;
  while ((m = destructure.exec(src)) !== null) {
    for (const part of m[1].split(',')) {
      const name = part.split(':')[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
    }
  }
  const member = /\bk\.([A-Za-z_$][\w$]*)/g;
  while ((m = member.exec(src)) !== null) names.add(m[1]);
  return names;
}

describe('the installed kaspa-wasm really is missing the verify export this code used to need', () => {
  it('exports no verifyInputSignature, in the shipped JS or in the declarations', () => {
    // This is the bug, stated as a fact about the package rather than as a claim in a comment.
    expect(kaspaJs.includes('verifyInputSignature')).toBe(false);
    expect(dts.includes('verifyInputSignature')).toBe(false);
    expect(EXPORTED.has('verifyInputSignature')).toBe(false);
  });

  it('the only verify export it has is verifyMessage, which cannot check a transaction input', () => {
    const verifyExports = [...EXPORTED].filter((n) => /^verify/i.test(n)).sort();
    expect(verifyExports).toEqual(['verifyMessage']);
  });

  it('the declaration parser is not vacuously empty (it found the classes this code does use)', () => {
    // A gate that graded nothing would pass everything. Prove it can see real exports first.
    for (const known of ['Transaction', 'ScriptPublicKey', 'PrivateKey', 'SighashType', 'initSync']) {
      expect(EXPORTED.has(known)).toBe(true);
    }
    expect(EXPORTED.size).toBeGreaterThan(50);
  });
});

describe('every wasm symbol the money-path sources destructure actually exists in the installed package', () => {
  const SOURCES = [
    ['walletSigner.js', resolve(HERE, 'walletSigner.js')],
    // The sibling on the same money path, checked for the same class of defect.
    ['covenantRedeemer.js', resolve(HERE, 'covenantRedeemer.js')],
  ];

  for (const [label, path] of SOURCES) {
    it(`${label} names only real exports`, () => {
      const used = wasmSymbolsUsedBy(path);
      // The extractor must actually extract something, or this test grades nothing.
      expect(used.size).toBeGreaterThan(0);
      const missing = [...used].filter((n) => !EXPORTED.has(n)).sort();
      expect(missing).toEqual([]);
    });
  }

  it('the extractor DOES catch an absent export (proven against the exact pre-fix shape)', () => {
    // A gate is not trusted until it has been watched failing. This plants the deleted line
    // verbatim and demands that the pipeline flags it, so the check cannot rot into decoration.
    const preFix = 'async function verifyDeployInputSig(tx, idx) {\n'
      + '  const k = await loadWasmDeploy();\n'
      + '  const { verifyInputSignature, SighashType } = k;\n'
      + '}\n';
    const names = new Set();
    const re = /const\s*\{([^}]*)\}\s*=\s*(?:await\s+)?(?:k|loadWasm\(\)|loadWasmDeploy\(\)|requireKaspaWasm\(\))\s*;/g;
    let m;
    while ((m = re.exec(preFix)) !== null) {
      for (const part of m[1].split(',')) names.add(part.split(':')[0].trim());
    }
    expect(names.has('verifyInputSignature')).toBe(true);
    expect([...names].filter((n) => !EXPORTED.has(n))).toEqual(['verifyInputSignature']);
  });
});

describe('walletSigner no longer depends on the absent export, anywhere', () => {
  const src = readFileSync(resolve(HERE, 'walletSigner.js'), 'utf8');
  // Comments explaining the history are fine and wanted; a CALL is not.
  const codeLines = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));

  it('has no verifyInputSignature call or destructure left in its code', () => {
    const offenders = codeLines.filter((l) => /verifyInputSignature/.test(l));
    expect(offenders).toEqual([]);
  });

  it('no longer tells the user to go find a build that can verify signatures', () => {
    // "use a build with signature verification" and "use the in-browser key path (unavailable
    // in this build)" named something the user cannot act on. Both refusals are gone because
    // the verification genuinely runs now.
    expect(src).not.toMatch(/build with signature verification/i);
    expect(src).not.toMatch(/verifyInputSignature unavailable/i);
  });

  it('the fail-open that returned true with no signer key is gone', () => {
    // The exact deleted line, matched on ONE line so a later multi-line refusal cannot look
    // like it: `if (!signerXonly || !Array.isArray(signatures) || signatures.length === 0) return true;`
    const FAIL_OPEN = /^[^\n]*!signerXonly[^\n]*return true[^\n]*$/m;
    // Positive control: the pattern really does catch the line it is here to keep out.
    expect('  if (!signerXonly || !Array.isArray(signatures) || signatures.length === 0) return true;')
      .toMatch(FAIL_OPEN);
    // Graded on CODE only. The comment block above the refusal quotes the deleted line verbatim
    // so the history stays readable, and that quote must not be mistaken for the line itself.
    expect(codeLines.join('\n')).not.toMatch(FAIL_OPEN);
    expect(src).toMatch(/if \(!signerXonly \|\| !Array\.isArray\(signatures\)/); // the quote is still there
  });

  it('a missing signer key and an empty signature list are both refusals with an action', () => {
    expect(src).toMatch(/Reconnect the wallet that owns the funding address/);
    expect(src).toMatch(/no signatures to check/);
  });
});
