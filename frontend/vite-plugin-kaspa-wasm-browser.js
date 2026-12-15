// Make the vendored kaspa-wasm glue instantiate ASYNCHRONOUSLY in a browser.
//
// THE OUTAGE THIS FIXES. Deploying a covenant died at the wallet step with:
//
//   "WebAssembly.Instance is disallowed on the main thread, if the buffer size is
//    larger than 8MB. Use WebAssembly.instantiate ..."
//
// kasSigner.js initialized the signer with `initSync(compiledModule)`, and initSync
// is synchronous by definition: it ends in `new WebAssembly.Instance(...)`. This
// wasm is about 11.5 MB, well over the 8 MB ceiling Chrome enforces for
// main-thread synchronous instantiation, so the signer could never start and every
// deploy failed. It was not a wallet problem at all.
//
// The async path (`__wbg_init`, the module's default export) is the supported way
// out, and it was unusable for two reasons that this plugin removes:
//
//   1. `__wbg_load` fetches the binary with a CommonJS `require("./kaspa_bg.wasm.js")`.
//      That does not exist in a browser, and this repo additionally aliases that
//      glue to a throwing stub to stop an 11.5 MB double-ship. wasm-bindgen's own
//      browser implementation sits right below it, commented out; this restores it.
//   2. `__wbg_init` then calls `__wbg_load(undefined, imports)`, discarding the
//      caller's argument, because the require-based loader fetched the bytes
//      itself. With a real loader that argument has to arrive.
//
// The exact same two edits are applied to the standalone cold-recovery tool by
// tools/cold-recovery/build-cold-tool.mjs (browserizeGlue). Keeping the wording of
// both patches aligned is deliberate: they are one bug in two shipping artifacts.
//
// FAIL CLOSED. If either expected body is missing, the build ABORTS. A silent
// no-op here would ship a frontend whose signer cannot start, which is precisely
// the failure that reached a user.

const BROKEN_LOAD = 'const loadWebAssembly = require("./kaspa_bg.wasm.js");\n'
  + '  const bytes = loadWebAssembly();\n'
  + '  return await WebAssembly.instantiate(bytes.buffer, imports);';

const FIXED_LOAD = [
  '// PATCHED by vite-plugin-kaspa-wasm-browser: the published body used a CommonJS',
  '  // loader for the wasm binary, which does not exist in a browser. This is',
  '  // wasm-bindgen\'s own async browser path, required because the binary is far over',
  '  // the 8MB ceiling Chrome puts on main-thread synchronous instantiation.',
  '  const instance = await WebAssembly.instantiate(module, imports);',
  '  if (instance instanceof WebAssembly.Instance) {',
  '    return { instance, module };',
  '  }',
  '  return instance;',
].join('\n');

const BROKEN_CALL = 'const { instance, module } = await __wbg_load(undefined, imports);';
const FIXED_CALL = 'const { instance, module } = await __wbg_load(module_or_path, imports); '
  + '// PATCHED: pass the caller\'s compiled module through instead of undefined';

export function kaspaWasmBrowserInit() {
  return {
    name: 'kaspa-wasm-browser-init',
    enforce: 'pre',
    transform(code, id) {
      // Only the package's ESM glue, matched on the resolved path so a copy under
      // any node_modules layout (workspaces, pnpm) is still caught.
      if (!/[\\/]@onekeyfe[\\/]kaspa-wasm[\\/]kaspa\.js$/.test(id)) return null;

      let out = code;
      if (out.includes(BROKEN_LOAD)) {
        out = out.replace(BROKEN_LOAD, FIXED_LOAD);
      } else if (!out.includes('PATCHED by vite-plugin-kaspa-wasm-browser')) {
        this.error(
          'kaspa-wasm-browser-init: the require()-based __wbg_load body was not found in '
          + 'kaspa.js. The vendored glue changed shape. Re-check how it loads the wasm before '
          + 'shipping: refusing to build a frontend whose signer may not start.',
        );
      }

      if (out.includes(BROKEN_CALL)) {
        out = out.replace(BROKEN_CALL, FIXED_CALL);
      } else if (!out.includes('PATCHED: pass the caller')) {
        this.error(
          'kaspa-wasm-browser-init: __wbg_init no longer calls __wbg_load(undefined, ...). '
          + 'The vendored glue changed shape; re-verify the wasm init path before shipping.',
        );
      }

      return { code: out, map: null };
    },
  };
}
