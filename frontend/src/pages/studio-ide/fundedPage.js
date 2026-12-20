import { CANVAS_FILE, canvasCss, canvasHtml, emptyCanvas, newItem, writeCanvas } from './ideCanvas.js';
import { starterFiles } from './ideFiles.js';

export function fundedPage(name, entry) {
  const title = String(name || 'My covenant').trim();
  const files = starterFiles(title);
  const design = emptyCanvas();
  const board = design.boards.page;
  board.w = 1000;
  board.h = 400;
  board.bg.color = '#101c20';
  const lines = [
    { id: 'label', name: 'Category', text: 'Kaspa covenant', color: '#78dfc7', y: 58, size: 31, weight: 500, h: 48 },
    { id: 'title', name: 'Project title', text: title, color: '#f4faf8', y: 130,
      size: title.length > 35 ? 38 : title.length > 18 ? 52 : 68, weight: 600, h: 204 },
  ];
  board.items = lines.map(item => newItem('text', board, { x: 64, w: 872, ...item }));
  files[CANVAS_FILE] = writeCanvas(design);
  files['index.html'] = files['index.html'].replace(/<h1>.*<\/h1>/s,
    () => canvasHtml(board) + '\n<section class="outputs"><h2>Funding transaction</h2>\n' +
    '<p class="txid">' + entry.txid + '</p>\n<button type="button" id="check">Check outputs</button>\n' +
    '<p id="result" role="status"></p></section>');
  files['style.css'] += [
    'body { padding: 0; background: #101c20; color: #f4faf8; }',
    '#app { max-width: 1000px; margin: auto; }',
    '.outputs { padding: 0 6.4% 2rem; }',
    'h2 { font-size: 1.125rem; font-weight: 500; }',
    '.txid { color: #ccdada; font-family: monospace; overflow-wrap: anywhere; }',
    'button { background: #78dfc7; color: #101c20; padding: 12px 18px; font: inherit; border: 0; border-radius: 6px; cursor: pointer; }',
    'button:focus-visible { outline: 2px solid currentColor; outline-offset: -6px; }',
    canvasCss(board), '',
  ].join('\n');
  // No compiled name, project text or wallet value becomes executable code.
  files['app.js'] = [
    "const button = document.getElementById('check');",
    "const result = document.getElementById('result');",
    "button.addEventListener('click', async () => {",
    '  button.disabled = true;',
    "  result.textContent = 'Checking the event records…';",
    '  try {',
    '    const rows = await Covex.registry.instances();',
    "    if (!Array.isArray(rows) || !rows.length) throw Error();",
    "    const label = rows.some(row => row.simulated) ? 'Simulated outputs' : 'Recorded outputs';",
    "    result.textContent = label + ' at last check: ' + rows.length + '. See event details to check current funding.';",
    '  } catch {',
    "    result.textContent = 'Output data unavailable. Try again after the event is indexed.';",
    '  } finally { button.disabled = false; }',
    '});', '',
  ].join('\n');
  return files;
}
