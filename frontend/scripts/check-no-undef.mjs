// Publish gate: fail if any src file uses an identifier that is not defined or imported
// (eslint no-undef). Added 2026-12-08 after release 163022Z shipped WalletContext using
// COVENANT_WALLET_IDS, which was only re-exported (`export { X } from ...` makes no local
// binding), so every page with a remembered wallet showed "Something went wrong".
import { ESLint } from 'eslint';
const eslint = new ESLint({
  ignorePatterns: ['**/*.test.*', '**/__tests__/**', '**/testPinnedBinaries.js'],
  overrideConfigFile: true,
  overrideConfig: [{
    files: ['**/*.js', '**/*.jsx', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 'latest', sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: Object.fromEntries(['window','document','navigator','localStorage','sessionStorage','fetch','console','setTimeout','clearTimeout','setInterval','clearInterval','requestAnimationFrame','cancelAnimationFrame','location','history','URL','URLSearchParams','Blob','File','FileReader','Image','WebSocket','crypto','performance','CustomEvent','Event','MutationObserver','ResizeObserver','IntersectionObserver','AbortController','TextEncoder','TextDecoder','atob','btoa','structuredClone','queueMicrotask','matchMedia','getComputedStyle','HTMLElement','Element','Node','DOMParser','Worker','indexedDB','Notification','alert','confirm','process','globalThis','PopStateEvent','WebAssembly','UIEvent','FocusEvent','DragEvent','AnimationEvent','TransitionEvent','HashChangeEvent','StorageEvent','MessageEvent','ErrorEvent','PromiseRejectionEvent','XMLHttpRequest','ImageData','OffscreenCanvas','FontFace','Path2D','CanvasRenderingContext2D','webkitAudioContext','NodeFilter','DecompressionStream','createImageBitmap','DOMException','OffscreenCanvas','MessageChannel','BroadcastChannel','AudioContext','MediaRecorder','CSS','HTMLCanvasElement','SVGElement','KeyboardEvent','MouseEvent','PointerEvent','TouchEvent','ClipboardItem','requestIdleCallback','cancelIdleCallback','self','caches','Headers','Request','Response','FormData','ReadableStream','WritableStream','Buffer','__dirname','import'].map((g) => [g, 'readonly'])),
    },
    rules: { 'no-undef': 'error' },
  }],
});
const results = await eslint.lintFiles(['src']);
let n = 0;
for (const r of results) for (const m of r.messages) if (m.ruleId === 'no-undef') { n++; console.log(`check-no-undef FAIL ${r.filePath.replace(process.cwd() + '/', '')}:${m.line} ${m.message}`); }
console.log(n ? `check-no-undef: ${n} undefined identifier(s)` : 'check-no-undef: ok');
process.exit(n ? 1 : 0);
