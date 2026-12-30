export const TEXT_EXT = ['html', 'css', 'js', 'mjs', 'json', 'svg', 'txt', 'csv', 'tsv', 'glsl', 'vert', 'frag', 'wgsl', 'xml', 'md', 'gltf', 'map', 'webmanifest'];
export const isText = (p) => TEXT_EXT.includes(String(p).split('.').pop().toLowerCase());

export function starterFiles(title) {
  const t = String(title || 'Covex').replace(/[<>&"]/g, '');
  return {
    'index.html': `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${t}</title>
<link rel="stylesheet" href="style.css">
</head>
<body>
<main id="app">
<h1>${t}</h1>
</main>
<script src="/site-sdk/v1.js"></script>
<script src="app.js"></script>
</body>
</html>
`,
    'style.css': `:root {
  color-scheme: dark;
}

* {
  box-sizing: border-box;
}

body {
  margin: 0;
  padding: 24px;
  min-height: 100vh;
  background: #000;
  color: #fff;
  font: 16px/1.5 system-ui, sans-serif;
}
`,
    'app.js': `const app = document.getElementById('app');
`,
  };
}

export function encodeFiles(files) {
  const enc = new TextEncoder();
  const out = {};
  for (const [p, f] of Object.entries(files)) out[p] = f.bytes ? f.bytes : enc.encode(f.text ?? '');
  return out;
}

export function sortPaths(paths) {
  return [...paths].sort((a, b) => {
    const da = a.includes('/'); const db = b.includes('/');
    if (da !== db) return da ? 1 : -1;
    const order = (p) => (p === 'index.html' ? 0 : p.endsWith('.html') ? 1 : p.endsWith('.css') ? 2 : p.endsWith('.js') ? 3 : 4);
    return order(a) - order(b) || a.localeCompare(b);
  });
}

export function fileIcon(p) {
  const ext = String(p).split('.').pop().toLowerCase();
  if (ext === 'sil') return { label: 'SIL', tone: 'mint' };
  if (ext === 'html') return { label: 'HTML', tone: 'orange' };
  if (ext === 'css') return { label: 'CSS', tone: 'blue' };
  if (ext === 'js' || ext === 'mjs') return { label: 'JS', tone: 'yellow' };
  if (ext === 'json') return { label: '{ }', tone: 'mint' };
  if (ext === 'svg') return { label: 'SVG', tone: 'pink' };
  if (['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)) return { label: 'IMG', tone: 'pink' };
  if (['mp3', 'ogg', 'wav'].includes(ext)) return { label: 'SND', tone: 'mint' };
  if (ext === 'woff2') return { label: 'FONT', tone: 'blue' };
  if (ext === 'mp4' || ext === 'webm') return { label: 'VID', tone: 'mint' };
  return { label: 'TXT', tone: 'grey' };
}

export function lintSite(files) {
  const out = [];
  const html = files['index.html']?.text || '';
  if (!files['index.html']) out.push({ level: 'error', file: 'index.html', text: 'The page needs an index.html.' });
  const usesSdk = Object.entries(files).some(([p, f]) => /\.m?js$/.test(p) && /\bCovex\./.test(f.text || ''));
  if (usesSdk && !/src=["']\/site-sdk\/v1\.js["']/.test(html)) out.push({ level: 'error', file: 'index.html', text: 'app.js uses Covex. Load /site-sdk/v1.js in index.html before it.' });
  for (const [p, f] of Object.entries(files)) {
    if (!/\.html$/.test(p)) continue;
    const t = f.text || '';
    const refs = [...t.matchAll(/(?:src|href)\s*=\s*["']([^"'#?]+)["']/g)].map((m) => m[1]).filter((r) => !/^\/site-sdk\//.test(r) && !/^data:/.test(r));
    for (const r of refs) {
      const clean = r.replace(/^\.\//, '');
      if (!files[clean]) out.push({ level: 'warn', file: p, text: `${clean} is linked but is not in the files.` });
    }
    if (!/<meta[^>]+viewport/i.test(t)) out.push({ level: 'warn', file: p, text: 'Add a viewport meta tag so phones show the page at full size.' });
  }
  return out;
}
