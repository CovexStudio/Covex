#!/usr/bin/env node
// Gate: the BUILT cold-recovery tool must contain a wasm/signing layer that can
// actually run in a browser.
//
// WHY THIS EXISTS. The shipped tool was completely unable to sign a transaction,
// and every gate around it was green, because the two existing gates
// (check-cold-tool-satisfier.mjs, check-cold-tool-matrix.mjs) deliberately slice
// out the PURE CORE between the CORE_BEGIN/CORE_END markers and stop there. All
// four defects lived in section (B), the wasm glue and tx plumbing, which nothing
// graded:
//
//   1. the vendored kaspa.js __wbg_load called require("./kaspa_bg.wasm.js"),
//      which does not exist in a browser, so the async init threw;
//   2. __wbg_init passed `undefined` to that loader instead of its own argument;
//   3. initSync could never be the fallback either, because the wasm is ~11.5 MB
//      and Chrome refuses main-thread synchronous instantiation above 8 MB;
//   4. the spend builder called addressToScriptPublicKey, which this kaspa-wasm
//      build does not export, and the signature unwrap handled only 64/65-byte
//      shapes while the build returns the 66-byte push framing.
//
// This is a STATIC check on the built artifact. It cannot prove the tool signs
// (that needs a browser), but each assertion below corresponds to one defect that
// really shipped, so a regression to any of them fails here instead of being
// discovered by someone trying to recover funds.
//
// Exit codes: 0 pass, 1 fail, 2 could-not-verify (per AGENTS.md rule 7: a check
// that could not observe what it grades must NOT look like a pass).

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND = join(HERE, '..');

// Grade every built copy that exists. dist/ is produced by `vite build` and public/
// by build-cold-tool.mjs; shipping is what lands in dist, so a stale dist that still
// carries a broken tool must be caught rather than excused.
const CANDIDATES = [
  join(FRONTEND, 'public', 'tools', 'cold-recovery', 'covex-cold-recovery.html'),
  join(FRONTEND, 'dist', 'tools', 'cold-recovery', 'covex-cold-recovery.html'),
];

const present = CANDIDATES.filter((p) => existsSync(p));
if (present.length === 0) {
  console.error(
    'CANNOT VERIFY: no built cold-recovery tool found. Run:\n'
    + '  node tools/cold-recovery/build-cold-tool.mjs\n'
    + 'Refusing to report a pass for an artifact that was never inspected.'
  );
  process.exit(2);
}

/**
 * The kaspa-wasm ESM glue is embedded as BASE64 (`__KASPA_GLUE_SRC__ = atob("...")`)
 * and imported from a blob: URL, so none of its source is greppable in the raw HTML.
 * Any rule about the glue MUST run against the decoded text; checking the raw file
 * would silently pass no matter how broken the glue is, which is the same
 * grades-nothing failure that let the tool ship unable to sign.
 *
 * Returns the decoded glue, or null when the marker is absent.
 */
function extractGlue(html) {
  const m = /__KASPA_GLUE_SRC__\s*=\s*atob\(\s*"([A-Za-z0-9+/=]+)"\s*\)/.exec(html);
  if (!m) return null;
  try {
    return Buffer.from(m[1], 'base64').toString('utf8');
  } catch {
    return null;
  }
}

// Each rule: a name, which text it grades ('glue' = the decoded kaspa-wasm ESM,
// 'page' = the tool's own HTML/JS), a predicate, and the failure explanation.
const RULES = [
  {
    name: 'no require() in the wasm loader',
    target: 'glue',
    // Deliberately a bare substring match on the literal, INCLUDING inside comments:
    // telling a comment from code here would need a parser, and the artifact is a
    // 15 MB single file. The cost is that prose must not quote the banned literal
    // (it tripped this gate twice while it was being written); the benefit is that
    // the rule cannot be fooled by a call the matcher failed to recognise.
    ok: (s) => !s.includes('require("./kaspa_bg.wasm.js")') && !s.includes("require('./kaspa_bg.wasm.js')"),
    why: 'the vendored __wbg_load still calls require(), which is not defined in a browser: '
      + 'wasm init will throw and the tool cannot sign. build-cold-tool.mjs browserizeGlue() '
      + 'is meant to replace it. (If this is only a COMMENT mentioning the literal, reword '
      + 'the comment: this gate matches the string anywhere on purpose.)',
  },
  {
    name: 'the compiled module reaches the loader',
    target: 'glue',
    ok: (s) => !s.includes('__wbg_load(undefined, imports)'),
    why: '__wbg_init passes undefined to __wbg_load, so WebAssembly.instantiate receives no '
      + 'module and throws "Argument 0 must be a buffer source or a WebAssembly.Module object".',
  },
  {
    name: 'the async init path is tried before initSync',
    target: 'page',
    ok: (s) => {
      const iDefault = s.indexOf("['default(compiled)'");
      const iSync = s.indexOf("['initSync(compiled)'");
      return iDefault !== -1 && iSync !== -1 && iDefault < iSync;
    },
    why: 'this wasm is far over the 8 MB main-thread limit Chrome enforces for synchronous '
      + 'instantiation, so initSync cannot succeed; the async default() path must be first.',
  },
  {
    name: 'no call to the missing addressToScriptPublicKey export',
    target: 'page',
    ok: (s) => !s.includes('addressToScriptPublicKey('),
    why: 'kaspa-wasm 1.0.2 does not export addressToScriptPublicKey; the call yields undefined '
      + 'and throws at sign time. Use payToAddressScript(address).',
  },
  {
    name: 'payToAddressScript is what builds the output script',
    target: 'page',
    ok: (s) => s.includes('payToAddressScript('),
    why: 'the spend builder has no way to turn the destination address into a scriptPublicKey.',
  },
  {
    name: 'the utxo entry carries its outpoint',
    target: 'page',
    ok: (s) => /utxo:\s*\{[\s\S]{0,400}?\boutpoint\b/.test(s),
    why: 'the kaspa-wasm UtxoEntryReference deserializer requires the outpoint INSIDE the utxo '
      + 'entry; omitting it fails with the misleading "outpoint is not an object".',
  },
  {
    name: 'the 66-byte signature framing is unwrapped',
    target: 'page',
    ok: (s) => s.includes('sig.length === 66'),
    why: 'this build returns the 66-byte [0x41 || sig64 || 0x01] push framing; handling only '
      + '64/65 throws "unexpected signature length 66" on every real signature.',
  },
  {
    name: 'a kit saved by the product can be parsed',
    target: 'page',
    // Grade the ENVELOPE UNWRAP, not a mention of the field name. An earlier version
    // matched the string "redeem_kind" anywhere, which an error message alone
    // satisfied: the rule passed on a parser that could not read the field it named.
    ok: (s) => /typeof\s+raw\.covenant\s*===\s*['"]object['"]/.test(s),
    why: 'the kit Covex writes nests everything under "covenant" and names the kind '
      + '"redeem_kind"; a parser reading only a flat top-level shape rejects every real kit, '
      + 'which made the saved kit and the tool that reads it mutually unusable.',
  },
  {
    name: 'the covenant UTXO can be entered by hand',
    target: 'page',
    ok: (s) => s.includes('id="fundTx"') && s.includes('id="fundAmt"'),
    why: 'a kit saved at creation time cannot contain a funding outpoint that does not exist '
      + 'yet, so the holder must be able to type it in or the tool is unusable with a real kit.',
  },
];

let failed = 0;
for (const file of present) {
  const src = readFileSync(file, 'utf8');
  const glue = extractGlue(src);
  if (glue === null) {
    console.error(
      `CANNOT VERIFY: ${file} has no decodable __KASPA_GLUE_SRC__ base64 block, so the wasm `
      + 'glue could not be inspected at all. Rebuild with build-cold-tool.mjs.'
    );
    process.exit(2);
  }
  const textFor = (t) => (t === 'glue' ? glue : src);
  const bad = RULES.filter((r) => !r.ok(textFor(r.target)));
  if (bad.length === 0) {
    console.log(`OK: ${file}\n    ${RULES.length} browser-signing invariants hold (glue decoded: ${glue.length} chars).`);
    continue;
  }
  failed += bad.length;
  console.error(`FAIL: ${file}`);
  for (const r of bad) console.error(`  - ${r.name}\n      ${r.why}`);
}

if (failed > 0) {
  console.error(
    `\n${failed} broken invariant(s). The offline recovery tool is the path that has to work `
    + 'when Covex does not; do not ship it in this state. Rebuild with:\n'
    + '  node tools/cold-recovery/build-cold-tool.mjs'
  );
  process.exit(1);
}
process.exit(0);
