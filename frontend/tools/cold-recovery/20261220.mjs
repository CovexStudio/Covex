// The historical template is the reproducible source of a pinned release.
// Reuse its exact script, transaction and WASM implementation. Add only the
// dated UI changes before the common injection step, rejecting missing slots.
import { readFileSync } from 'node:fs';

export function currentTemplate(original) {
  let text = original;
  function replace(from, to) {
    if (text.indexOf(from) < 0 || text.indexOf(from) !== text.lastIndexOf(from)) {
      throw Error('Expected exactly one cold UI slot at ' + from.slice(0, 40));
    }
    text = text.replace(from, () => to);
  }
  function section(start, end, source) {
    const a = text.indexOf(start), b = text.indexOf(end, a);
    if (a < 0 || b <= a) throw Error('Missing cold UI section at ' + start);
    replace(text.slice(a, b), source);
  }
  const ui = readFileSync(new URL('./20261220.ui.inc', import.meta.url), 'utf8');
  section('function kindClaim(kind)', 'function effectiveBranch()', ui + '\n');
  section("$('fileInput').addEventListener('change', (ev)", "$('buildSign').addEventListener", '');
  replace('<p class="kicker">Cold recovery</p>', '<p class="kicker">Cold recovery · 20 December 2026</p>');
  replace('One file. The signing library is inside it. Your private key stays on this page and is cleared after you sign.',
    'Inspect only public data here. Verify the signer and companion against the December 20 checksums before opening the local copy offline.');
  replace('It contains everything except your private key.', 'Keep kits with secret data offline.');
  replace('<input id="priv"', '<input disabled id="priv"');
  replace('  <div class="card">\n    <h2>3. Your inputs', '  <div class="card" hidden>\n    <h2>3. Your inputs');
  replace('  <div class="card">\n    <h2>4. Build', '  <div class="card" hidden>\n    <h2>4. Build');
  section('    Offline-capable. The bundled signing library', '  </footer>',
    '    Keep family-project.js beside this file. Verify both files against a trusted copy of SHA256SUMS.\n');
  replace('  k.kindBase = canonicalKindBase(k.kind);',
    "  if (typeof k.kind !== 'string' || !kindClaim(k.kind)) throw Error('Unsupported covenant kind. Check the original spending rules.');\n" +
    "  if (k.network !== 'mainnet-1' && (typeof k.network !== 'string' || !Object.hasOwn(NETWORK_PREFIX, k.network))) throw Error('Unsupported kit network.');\n" +
    "  if (typeof k.redeemHex !== 'string' || !/^(?:0x)?(?:[0-9a-f]{2})+$/i.test(k.redeemHex)) throw Error('Check the redeem script hex.');\n" +
    "  k.kindBase = canonicalKindBase(k.kind);");
  replace("    kit = parseKit($('kit').value);", "    discardKit();\n    kit = parseKit($('kit').value);");
  replace("    $('buildSign').disabled = !WASM;", '    syncControls();');
  replace("    kit = null;\n    showOut", "    discardKit();\n    showOut");

  // A file read, lookup or signing callback must never resurrect stale controls.
  replace('async function lookupUtxo() {', 'async function lookupUtxo(token) {');
  replace('  const pick = parsed[0];', '  if (token !== review) return;\n  const pick = parsed[0];');
  section("$('lookupUtxo').addEventListener", "$('loadFile').addEventListener", `$('lookupUtxo').addEventListener('click', async () => {
  invalidateSignedTx();
  const token = review;
  try {
    const result = await lookupUtxo(token);
    if (token === review) showOut($('kitOut'), result, 'ok');
  } catch (e) {
    if (token === review) showOut($('kitOut'), e.message, 'err');
  }
});

`);
  replace("  const privEl = $('priv');", `  if (!localSigner || signing) return;
  const token = ++review;
  signing = true;
  syncControls();
  const privEl = $('priv');`);
  for (const step of ['const mySig = await signInput', 'const oracleSigHex =', 'if (typeof tx.setInputSignatureScript']) {
    replace('    ' + step, '    if (token !== review) return;\n    ' + step);
  }
  replace('    signedTx = tx;\n    signedTxJson = await exportSignedTxJson(tx);', `    const json = await exportSignedTxJson(tx);
    if (token !== review) return;
    signedTx = tx;
    signedTxJson = json;`);
  replace("    privEl.value = '';", "    privEl.value = '';\n    signing = false;\n    syncControls();");
  replace('function invalidateSignedTx() {', 'function invalidateSignedTx() {\n  ++review;');
  section("    setBanner(true, 'Ready and offline.", '  } catch (e) {', `    setBanner(true, localSigner
      ? 'Local signer ready. Verify the recorded output and spending conditions independently.'
      : 'Public inspection only. Save and verify the files, then open the signer offline to use private data.');
    syncControls();
`);
  if (text.includes('.innerHTML')) throw Error('Cold recovery must render imported values as text.');
  return text;
}
