// Standalone tool. Also packaged as a local-only file in a versioned archive.
import { build } from 'vite';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const path = name => resolve(import.meta.dirname, name);
const digest = (text, format = 'base64') => createHash('sha256').update(text).digest(format);
const source = async name => (await readFile(path(name), 'utf8')).replace(/\r\n/g, '\n');

export async function buildPage() {
  const bundle = await build({
    configFile:false, envDir:false, publicDir:false, logLevel:'error',
    build:{
      lib:{ entry:path('offline.js'), name:'PartialRecovery', formats:['iife'] },
      rolldownOptions:{ treeshake:{ moduleSideEffects:false } },
      write:false, minify:true, target:'es2022', sourcemap:false,
    },
  });
  const chunks = [bundle].flat().flatMap(r => r.output);
  const [chunk] = chunks;
  if (chunks.length !== 1 || chunk.type !== 'chunk' || chunk.imports.length ||
      chunk.dynamicImports.some(n => n !== chunk.fileName) || /\bimport\s*\(/.test(chunk.code)) {
    throw Error('The offline bundle must be self-contained.');
  }
  if (/\b(?:localStorage|sessionStorage|indexedDB|fetch|WebSocket|XMLHttpRequest|sendBeacon|postMessage|serviceWorker)\b/.test(chunk.code)) {
    throw Error('The offline bundle must not use a network, app messaging or browser storage.');
  }
  const script = chunk.code.replace(/<\/script/gi, '<\\/script').replace(/\r\n/g, '\n');
  const css = (await source('style.css')).trim();
  return (await source('shell.html'))
    .replace('__CSS__', digest(css)).replace('__CODE__', digest(script))
    .replace('__STYLE__', () => css).replace('__SCRIPT__', () => script);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw Error('Choose a private, existing output directory.');
  const html = await buildPage();
  const name = 'partial-recovery.html';
  await writeFile(resolve(process.argv[2], name), html, { flag:'wx', mode:0o600 });
  console.log(digest(html, 'hex') + '  ' + name);
}
