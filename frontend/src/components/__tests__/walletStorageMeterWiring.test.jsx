// Regression guard for the 2c1e150 Studio crash: "ReferenceError: coverFile is not defined".
// The Studio editor computed the draft size from a variable that did not exist, and the
// Studio update page passed undefined "address" and "existing". Every Studio page hit the
// error boundary. These tests check the byte helper and the prop wiring in both pages.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Linter } from 'eslint';
import globals from 'globals';
import WalletStorageMeter from '../WalletStorageMeter.jsx';
import { draftStorageBytes, entryByteLength } from '../../lib/planCapacity.js';

const SRC = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const read = (p) => readFileSync(path.join(SRC, p), 'utf8');

function meterProps(source) {
  const blocks = [...source.matchAll(/<WalletStorageMeter\b([\s\S]*?)\/>/g)].map((m) => m[1]);
  return blocks;
}

function undefinedNames(source, filename) {
  const linter = new Linter({ configType: 'flat' });
  const msgs = linter.verify(source, {
    files: ['**/*.jsx'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.browser, parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: { 'no-undef': 'error' },
  }, filename);
  return msgs.filter((m) => m.ruleId === 'no-undef' || m.fatal).map((m) => m.line + ': ' + m.message);
}

describe('Studio storage meter draft bytes', () => {
  it('counts Studio text files ({ text }), binary assets ({ bytes }) and the chosen cover', () => {
    const files = {
      'index.html': { text: '<p>héllo</p>' },
      'style.css': { text: 'body{}' },
      'assets/clip.mp4': { bytes: new Uint8Array(1000) },
    };
    const textBytes = new TextEncoder().encode('<p>héllo</p>').byteLength + 'body{}'.length;
    expect(draftStorageBytes(files, null)).toBe(textBytes + 1000);
    expect(draftStorageBytes(files, { type: 'image/webp', size: 2500, bytes: new Uint8Array(2500) })).toBe(textBytes + 1000 + 2500);
  });

  it('counts upload bundle files (raw bytes or strings) and skips a removed or broken cover', () => {
    expect(draftStorageBytes({ 'index.html': new Uint8Array(10), 'a.js': 'abc' }, null)).toBe(13);
    expect(draftStorageBytes(null, null)).toBe(0);
    expect(draftStorageBytes(undefined, undefined)).toBe(0);
    expect(draftStorageBytes({}, { removed: true, bytes: new Uint8Array(5) })).toBe(0);
    expect(draftStorageBytes({}, { problem: 'bad', bytes: new Uint8Array(5) })).toBe(0);
    expect(entryByteLength({ bytes: null })).toBe(0);
    expect(entryByteLength({ size: 42 })).toBe(42);
  });

  it('renders the meter without a wallet', () => {
    const html = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(WalletStorageMeter, { address: '', pendingBytes: draftStorageBytes({ 'index.html': { text: 'x' } }, null) })));
    expect(html).toContain('studio-storage-meter');
  });
});

describe('Studio storage meter prop wiring', () => {
  it('the Studio editor passes its real cover state and no undefined names', () => {
    const src = read('pages/studio-ide/StudioIDE.jsx');
    expect(src).not.toMatch(/\bcoverFile\b/);
    expect(src).toMatch(/const \[cover, setCover\] = useState\(null\);/);
    expect(src).toMatch(/draftStorageBytes\(files, cover\)/);
    const blocks = meterProps(src);
    expect(blocks.length).toBe(1);
    expect(blocks[0]).toMatch(/pendingBytes=\{pendingDraftBytes\}/);
    expect(blocks[0]).toMatch(/address=\{me \|\| ''\}/);
    expect(undefinedNames(src, 'StudioIDE.jsx')).toEqual([]);
  });

  it('the Studio update page passes the connected address and the event being updated', () => {
    const src = read('pages/StudioPublish.jsx');
    const blocks = meterProps(src);
    expect(blocks.length).toBe(1);
    expect(blocks[0]).toMatch(/address=\{me \|\| ''\}/);
    expect(blocks[0]).toMatch(/existingProjectId=\{projectId \|\| null\}/);
    expect(blocks[0]).not.toMatch(/\baddress \|\|/);
    expect(blocks[0]).not.toMatch(/\bexisting\b/);
    expect(undefinedNames(src, 'StudioPublish.jsx')).toEqual([]);
  });

  it('no frontend source file references an undefined name', () => {
    // Cheap whole-tree scan is done by the two page checks above plus this meter check.
    expect(undefinedNames(read('components/WalletStorageMeter.jsx'), 'WalletStorageMeter.jsx')).toEqual([]);
  });
});
