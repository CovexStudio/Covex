import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'
import fs from 'fs'
import { kaspaWasmBrowserInit } from './vite-plugin-kaspa-wasm-browser.js';
import { dropExternalCssImports } from './vite-plugin-drop-external-css-imports.js';
import { dagRelay } from './vite-plugin-dag-relay.js';
import { HOSTED_VERSION } from './src/wallet/hosted/protocol.js';

// Stamp every bundle with the commit it was built from. `dist/build-info.json` is what the
// promote gate and the staleness watchdog assert against, so it must exist for every build,
// local ones included.
//
// This plugin used to also apply a noindex meta tag and overwrite robots.txt for non-production
// builds, gated on a build-environment variable the third-party static host set. Both halves
// are gone with that host (2026-08-10): nothing sets the variable any more, so the branch was
// dead and the plugin was always taking the production
// path. Staging is not left exposed by removing it, because staging was never relying on this:
// deploy/nginx-covex-staging.conf carries X-Robots-Tag "noindex, nofollow, noarchive" on every
// response AND serves its own robots.txt that disallows everything, deliberately independent of
// what the bundle ships. deploy/install-frontend.sh asserts both after every staging install.
// Backup copies (name.bak-*,.orig, ~,.old,.backup) that sit next to files in public/ must never
// reach the web root, where anyone could download them. Removed from the build output only.
const BACKUP_FILE = /(\.bak([-_.]|$)|\.orig([-_.]|$)|~$|\.old$|\.backup$)/i
function dropBackupFiles() {
  let outDir = 'dist'
  return {
    name: 'covex-drop-backup-files',
    apply: 'build',
    configResolved(c) { outDir = path.resolve(c.root, c.build.outDir) },
    closeBundle() {
      const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name)
          if (e.isDirectory()) walk(p)
          else if (BACKUP_FILE.test(e.name)) fs.rmSync(p)
        }
      }
      if (fs.existsSync(outDir)) walk(outDir)
    },
  }
}

function buildStamp() {
  return {
    name: 'covex-build-stamp',
    // Dev servers and Vitest also call closeBundle. Preserve the last build.
    apply: 'build',
    closeBundle() {
      // COVEX_COMMIT_SHA first, because GITHUB_SHA is the wrong answer inside a workflow_run
      // job: it is the default branch's head at trigger time, not the commit that was checked
      // out and gated. The deploy workflow therefore passes the commit explicitly.
      const sha = process.env.COVEX_COMMIT_SHA || process.env.GITHUB_SHA || 'unknown'
      fs.writeFileSync(
        path.resolve(__dirname, 'dist/build-info.json'),
        JSON.stringify({
          commit: sha,
          protocol_version: HOSTED_VERSION,
          builtAt: new Date().toISOString(),
        }) + '\n',
      )
    },
  }
}

// index.html carries the site-wide canonical, Open Graph and JSON-LD URLs for crawlers that
// never run JS, so those have to be ABSOLUTE and are baked in at build time. They used to be
// nine copies of the production host pasted into the markup. They are now one token,
// %SITE_ORIGIN%, resolved here from VITE_SITE_ORIGIN.
//
// The default is the production origin, which is byte-for-byte what the markup said before,
// so an unconfigured build, which is what production is today, emits exactly the same HTML.
//
// Vite's own %VITE_FOO% index.html substitution is deliberately NOT used: it leaves the raw
// token in the output when the variable is unset, which would ship a literal "%VITE_..." to
// crawlers on the default path. This plugin always resolves.
function siteOriginHtml() {
  const origin = (process.env.VITE_SITE_ORIGIN || 'https://covex.studio').replace(/\/+$/, '')
  return {
    name: 'covex-site-origin-html',
    transformIndexHtml(html) {
      return html.split('%SITE_ORIGIN%').join(origin)
    },
  }
}


// every fixed px length in the built CSS becomes rem, so the whole interface scales with one
// root font size (see "" in src/styles/covex-ds.css). At the default 16px root nothing changes;
// on 1080p and 4K screens the root grows, so text and controls stay comfortable instead of tiny.
// Media and support conditions, url() and quoted strings are left alone.
function pxToRem() {
  const re = /(@(?:media|supports|container|import|layer|namespace)[^{;]*)|(url\((?:[^)(]|\([^)]*\))*\))|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(-?\d*\.?\d+)px(?![\w-])/g
  const convert = (css) => css.replace(re, (m, at, url, str, num) => {
    if (num === undefined) return m
    const n = parseFloat(num)
    if (!Number.isFinite(n) || n === 0) return m
    return `${+(n / 16).toFixed(4)}rem`
  })
  return {
    name: 'covex-px-to-rem',
    enforce: 'post',
    generateBundle(_o, bundle) {
      for (const f of Object.values(bundle)) {
        if (f.type === 'asset' && /\.css$/.test(f.fileName)) f.source = convert(String(f.source))
      }
    },
  }
}

export default defineConfig({
  plugins: [kaspaWasmBrowserInit(), react(), tailwindcss(), siteOriginHtml(), buildStamp(), dropExternalCssImports(), dagRelay(), pxToRem(), dropBackupFiles()],
  build: {
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        // CSS file names carry a suffix so every CSS URL is new. The asset hash is taken before the
        // px to rem step, so an unchanged chunk kept its old name and the edge kept serving the old px copy.
        // covexx 2026-12-05: the edge (Cloudflare) cached a 404 for the first publish's JS names for a
        // year, so those exact names can never be served again. This banner changes every JS file's content,
        // and so its hash. Bump the number (r3) if it ever happens again. Never probe a release's asset
        // URLs on the live host before that release is live.
        // with Vite 8 (rolldown) a plain banner no longer reaches the output or the hash;
        // postBanner does. r3 because index-DAVWdcDC.js (r2 build) has a cached 404 at the edge.
        postBanner: '/*r3*/',
        assetFileNames: (info) => (/\.css$/.test(String((info && (info.names?.[0] || info.name)) || '')) ? 'assets/[name]-[hash]-tv[extname]' : 'assets/[name]-[hash][extname]'),
        // Rolldown's rollup-compat `manualChunks(id)` is only advisory: rolldown runs its own
        // splitter on top and was MERGING React core (react / jsx-runtime / scheduler) together with
        // chess.js into one 118KB chunk that the entry modulepreloaded on EVERY page (chess is only
        // used on the chess route). The native `codeSplitting.groups` API is priority-deterministic
        // ("modules captured by a higher-priority group are removed from lower-priority groups"), so a
        // top-priority React group pins React core to vendor-react and the lower-priority chess group
        // keeps chess.js / react-chessboard OUT of the entry preload graph.
        //
        // `codeSplitting` is the supported successor to the now-deprecated `advancedChunks` (rolldown
        // 1.0.1; advancedChunks logged a build-time deprecation warning). The `groups` shape - name,
        // priority, test - is identical, so this is a key rename with no behavior change: vendor-react
        // still holds React core, lucide + chess still stay off the homepage modulepreload set.
        //
        // lucide-react intentionally gets NO group: a blanket lucide chunk forces the whole package
        // into one file and defeats tree-shaking. Letting it fall through lets the bundler keep only
        // what is reachable. (The icon-picker in src/lib/puckConfig.jsx / puckFields.jsx still does a
        // `import * as Lucide` namespace import, which keeps the full set alive there; that file is
        // owned by another lane. Once that namespace import moves to a lazy boundary, this config
        // already lets lucide tree-shake.)
        codeSplitting: {
          groups: [
            // Keep the reviewed edition independently identifiable in release manifests.
            { name: 'roadmap', priority: 40, test: /[\\/]src[\\/]lib[\\/]roadmapEdition\.json$/ },
            // React core: highest priority so jsx-runtime / scheduler never leak into chess.
            {
              name: 'vendor-react',
              priority: 100,
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/,
            },
            { name: 'vendor-kaspa-wasm', priority: 50, test: /[\\/]node_modules[\\/](@onekeyfe[\\/])?kaspa-wasm/ },
            { name: 'vendor-motion', priority: 50, test: /[\\/]node_modules[\\/]framer-motion[\\/]/ },
            // Chess LAST and lowest priority: React core has already been claimed by vendor-react,
            // so only the actual chess.js / react-chessboard code lands here (off the entry graph).
            { name: 'vendor-chess', priority: 10, test: /[\\/]node_modules[\\/](chess\.js|react-chessboard)[\\/]/ },
            // Bundle the modules already required at startup together. Match the
            // static entry graph only, so lazy routes keep their own boundaries.
            { name: 'shell', priority: 1, tags: ['$initial'], test: /[\\/]src[\\/](lib|components|wallet)[\\/].*\.[jt]sx?$/ },
          ],
        },
      },
    },
  },
  // Vitest's default `include` is **/*.{test,spec}.*, which sweeps up frontend/e2e/**. Those are
  // PLAYWRIGHT specs: they import a Playwright `test` object and need a browser, so collecting
  // them here does not merely fail, it fails with a stack trace from inside Playwright's runner
  // that says nothing about the actual problem. The two runners own disjoint directories:
  //   vitest     src/**            jsdom unit and integration tests   (npm test)
  // playwright frontend/e2e/** real browser journeys (npm run test:e2e)
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', 'e2e/**'],
  },

  server: {
    proxy: {
      // The backend registers BARE routes (/status, /covenants, /ws); the /api prefix is an edge
      // concern that nginx strips in production (`proxy_pass http://127.0.0.1:3006/`, where the
      // trailing slash is what does it). Dev has to strip it too, so this must be
      // the OBJECT form with a rewrite - the old string shorthand ('/api': 'http://…') forwarded
      // /api/status verbatim and 404'd every call in local dev. ws:true is required for the
      // live-covenant socket (/ws), which the string form never upgraded either.
      // Longer prefix first. Production nginx strips /api and the backend nest at
      // /dotk answers. Locally this talks to the public directory so the hall
      // works even when the Covex API process is not running.
      '/api/dotk': {
        target: 'https://api.dotk.name',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/api\/dotk/, ''),
      },
      '/api': {
        target: 'http://127.0.0.1:3006',
        changeOrigin: true,
        ws: true,
        // A dead local API must not hold every browser socket. Six hung calls
        // starve the DAG iframe and the page stays the black underlay.
        timeout: 4000,
        proxyTimeout: 4000,
        rewrite: (p) => p.replace(/^\/api/, ''),
      },
    },
  },
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(__dirname, './src') },
      // Dedup the kaspa-wasm double-ship: the package's kaspa_bg.wasm.js glue embeds the entire
      // ~11.5MB wasm AGAIN as base64 (only reachable via default()/__wbg_init, a CJS require that
      // already fails in the browser and is never used by our initSync path). The require is a
      // RELATIVE "./kaspa_bg.wasm.js" inside the package, so it is matched here by its resolved
      // absolute path (a regex on the file name). Aliasing it to an empty stub strips that
      // duplicate from the vendor-kaspa-wasm chunk; the binary still ships exactly once as the
      // served kaspa_bg.wasm.bin asset that loadKaspaWasm() fetches + compiles. The regex matches
      // the WHOLE specifier (relative "./kaspa_bg.wasm.js" or any absolute path ending in it) and
      // replaces it wholesale with the stub.
      { find: /^.*[\\/]kaspa_bg\.wasm\.js$/, replacement: path.resolve(__dirname, './src/lib/kaspaWasmGlueStub.js') },
    ],
  },
})
