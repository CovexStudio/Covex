// Preview frame rules for the Studio Code tab.
// The page the developer writes runs only in this iframe: an opaque origin,
// sandbox="allow-scripts" and never allow-same-origin, its own policy, and no
// network. The frame never signs, never holds a key, and never sends KAS.

export const PREVIEW_SANDBOX = 'allow-scripts';

export const PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
].join('; ');

/** Attributes for the preview iframe. Never add allow-same-origin. */
export function previewIframeProps(srcDoc = '') {
  return {
    sandbox: PREVIEW_SANDBOX,
    srcDoc,
    title: 'Code preview',
  };
}

function escapeAttr(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * Build the document that goes in srcDoc. `headExtra` is already-safe HTML
 * (the SDK script and compiled styles). `bodyHtml` is the page body. `scripts`
 * are compiled JavaScript strings, each placed in a script tag.
 */
export function buildSrcdoc({ bodyHtml = '', headExtra = '', scripts = [], title = '' } = {}) {
  const scriptTags = (Array.isArray(scripts) ? scripts : [])
    .filter((code) => typeof code === 'string' && code.length)
    .map((code) => `<script>\n${code}\n</script>`)
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="${escapeAttr(PREVIEW_CSP)}" />
<title>${escapeAttr(title)}</title>
<style>:root{color-scheme:dark}html,body{background:#05050a;color:#f3f5f8}</style>
${headExtra}
</head>
<body>
${bodyHtml}
${scriptTags}
</body>
</html>
`;
}

/** True when a sandbox attribute grants only scripts, not the parent origin. */
export function isOpaqueScriptSandbox(value) {
  const tokens = String(value || '').trim().split(/\s+/).filter(Boolean);
  return tokens.length === 1 && tokens[0] === 'allow-scripts';
}
