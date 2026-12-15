// A short page a person can edit in the code terminal. It asks the covenant
// frame to open interact. It does not spend, and it does not name a destination.

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function clean(value, maxLength) {
  return String(value || '')
    .split('')
    .map((char) => (char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? ' ' : char))
    .join('')
    .trim()
    .slice(0, maxLength);
}

export function handBuiltPage({ name = '', sentence = '' } = {}) {
  const title = escapeHtml(clean(name, 80) || 'This covenant');
  const line = escapeHtml(clean(sentence, 180) || 'Read the lock, then decide in your own wallet.');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  :root { color-scheme: dark; --ink: #f5f5f7; --muted: #a1a1a6; --accent: #49eacb; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; font-family: Inter, ui-sans-serif, system-ui, sans-serif; background: #07080c; color: var(--ink); }
  main { max-width: 640px; margin: 0 auto; padding: 72px 24px 96px; }
  .kicker { margin: 0; letter-spacing: 0.16em; text-transform: uppercase; font-size: 11px; font-weight: 700; color: var(--accent); }
  h1 { font-size: clamp(40px, 6vw, 56px); line-height: 1.05; letter-spacing: -0.03em; margin: 12px 0 16px; }
  .lead { font-size: 19px; line-height: 1.45; color: var(--muted); margin: 0 0 32px; }
  button { appearance: none; border: 0; background: var(--accent); color: #04120e; font: inherit; font-weight: 700; font-size: 16px; border-radius: 980px; padding: 14px 22px; cursor: pointer; }
  .note { margin-top: 28px; font-size: 13px; line-height: 1.45; color: var(--muted); }
</style>
</head>
<body>
<main>
  <p class="kicker">Kaspa covenant</p>
  <h1>${title}</h1>
  <p class="lead">${line}</p>
  <button type="button" onclick="window.parent.postMessage({type:'COVENANT_ACTION',action:'interact'},'*')">Open interact</button>
  <p class="note">This button asks the covenant page to open interact. Your wallet still has to approve any spend.</p>
</main>
</body>
</html>
`;
}
