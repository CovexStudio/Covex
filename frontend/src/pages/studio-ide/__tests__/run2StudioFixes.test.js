import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { liveLocalLook } from '../ideLifecycle.js';
import { CHECK_AREAS, LAYOUT_CHECK_WIDTHS, encodeFilesForLayout, formatLayoutFindings } from '../ideChecks.js';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const IDE_DIR = path.resolve(HERE, '..');
const FE_DIR = path.resolve(IDE_DIR, '../../..');

describe('Run 2 Studio fixes (23 Dec)', () => {
  it('1. static route shells and CosignPage keep browser tab title exactly Covex', () => {
    const routeMeta = readFileSync(path.join(FE_DIR, 'scripts/route-meta-shells.mjs'), 'utf8');
    expect(routeMeta).toContain("<title>Covex</title>");
    expect(routeMeta).not.toContain("'<title>' + esc(title) + '</title>'");
    const cosign = readFileSync(path.join(FE_DIR, 'src/pages/CosignPage.jsx'), 'utf8');
    expect(cosign).toContain('document.title = SITE_TAB_TITLE;');
    expect(cosign).not.toContain('Co-sign a spend | Covex');
  });

  it('2. liveLocalLook builds an isolated script-enabled preview document for connected Covex Wallet creators', () => {
    const files = {
      'index.html': { text: '<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><main id="app"></main><script src="/site-sdk/v1.js"></script><script src="app.js"></script></body></html>' },
      'style.css': { text: 'body { color: #fff; }' },
      'app.js': { text: 'document.getElementById("app").textContent = "Live";' },
    };
    const html = liveLocalLook(files, 'index.html', 'https://covex.studio', 'window.Covex = {};', 'ab'.repeat(32));
    expect(html).toContain('window.Covex = {};');
    expect(html).toContain('document.getElementById("app").textContent = "Live";');
    expect(html).toContain('body { color: #fff; }');
    expect(html).toContain('#covenant=' + 'ab'.repeat(32));
    expect(html).toContain("default-src 'none'");
    const ide = readFileSync(path.join(IDE_DIR, 'StudioIDE.jsx'), 'utf8');
    expect(ide).toContain('const localLive = !!(editable && me && covexWallet && !view && !screen && !liveOnly');
    expect(ide).toContain('srcDoc={liveLocalDoc}');
    expect(ide).toContain('sandbox="allow-scripts allow-forms allow-pointer-lock"');
  });

  it('3. Checks panel CSS constrains grid rows and enables clean scrolling without clipping bottom-left items', () => {
    const css = readFileSync(path.join(IDE_DIR, 'ideDesign.css'), 'utf8');
    expect(css).toContain('grid-template-rows: minmax(0, 1fr);');
    expect(css).toContain('.ide-checks-panel { flex: 1 1 auto; min-height: 0; height: 100%; overflow: hidden;');
    expect(css).toContain('overflow-y: auto; overflow-x: hidden;');
  });

  it('4. Checks includes Layout area for phone, tablet and desktop overlap and cut-off text checks', () => {
    expect(CHECK_AREAS).toContain('Layout');
    expect(LAYOUT_CHECK_WIDTHS.map((w) => w.width)).toEqual([390, 768, 1280]);
    const encoded = encodeFilesForLayout({ 'index.html': { text: '<h1>Hi</h1>' } });
    expect(encoded['index.html']).toBeInstanceOf(Uint8Array);
    const findings = formatLayoutFindings({
      problems: [
        { page: 'index.html', width: 390, kind: 'overlap', a: 'Button "Play"', b: 'Heading "Pot"' },
        { page: 'index.html', width: 768, kind: 'clip', a: 'Label "Status"' },
        { page: 'index.html', width: 1280, kind: 'overflow', a: 'Card grid' },
      ],
    });
    expect(findings).toHaveLength(3);
    expect(findings[0].area).toBe('Layout');
    expect(findings[0].text).toContain('Phone (390 px): Overlapping elements');
    expect(findings[1].text).toContain('Tablet (768 px): Cut-off text');
    expect(findings[2].text).toContain('Desktop (1280 px): Horizontal overflow');
  });

  it('5. ZIP upload replaces project files cleanly and delete persists and exits canvas when covex-canvas.json is removed', () => {
    const ide = readFileSync(path.join(IDE_DIR, 'StudioIDE.jsx'), 'utf8');
    expect(ide).toContain('filesRef.current = add;');
    expect(ide).toContain('setFiles(add);');
    expect(ide).toContain('const allChanged = new Set([...prevPaths, ...Object.keys(add)]);');
    expect(ide).toContain("if (p === 'covex-canvas.json' && activity === 'canvas') setActivity('files');");
    expect(ide).toContain('saveLocalFiles(cid, next, metaRef.current, me);');
  });

  it('6. Publish settings expose Instances people can join and wire kind into buildRecord', () => {
    const ide = readFileSync(path.join(IDE_DIR, 'StudioIDE.jsx'), 'utf8');
    expect(ide).toContain('Instances people can join');
    expect(ide).toContain('Show its open coins as instances people can join');
    expect(ide).toContain('data-testid="ide-kind-enabled"');
    expect(ide).toContain('kind: meta.kind?.enabled ? {');
    expect(ide).not.toContain('roots: [root, ...extra.map((x) => x.root)], kind: null');
  });
});
