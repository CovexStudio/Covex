import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { serializeCode, blankCode } from '../../studio-code/index.js';
import { canvasLayoutFile, cleanCanvasCode, readCanvasLayoutFile } from '../studioCanvas.js';

const canvasSrc = readFileSync(new URL('../../pages/StudioCanvas.jsx', import.meta.url), 'utf8');

describe('Code tab mounted in Studio', () => {
  it('mounts CodeWorkspace with locks, entriesFor, readLock and onWalletRequest', () => {
    expect(canvasSrc).toContain("import('../studio-code/CodeWorkspace.jsx')");
    for (const prop of ['locks={codeLocks}', 'entriesFor={codeEntriesFor}', 'readLock={codeReadLock}', 'onWalletRequest={codeWalletRequest}', 'value={code}', 'onChange={changeCode}']) {
      expect(canvasSrc).toContain(prop);
    }
    expect(canvasSrc).toContain('cleanCanvasCode(serializeCode(next))');
  });

  it('stores { files, entry } in the layout code field and reads it back', () => {
    const value = serializeCode({ files: { 'index.html': '<div id="app"></div>', 'src/main.tsx': '// one line', 'styles.css': '' }, entry: 'index.html' });
    const file = canvasLayoutFile({ content: [], root: { props: {} } }, [], cleanCanvasCode(value), []);
    expect(file.code).toEqual({ files: value.files, entry: 'index.html' });
    const back = readCanvasLayoutFile(JSON.stringify(file), []);
    expect(back.code).toEqual(file.code);
  });

  it('keeps the blank start free of samples', () => {
    const blank = serializeCode(blankCode());
    const text = Object.values(blank.files).join('\n');
    expect(text).not.toMatch(/example|template|sample/i);
  });
});
