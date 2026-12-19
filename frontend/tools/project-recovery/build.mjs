// Reproduce a detached build only. A deployment packages the new tool in
// a verified ZIP and never replaces an existing hosted page.
import {build} from 'vite';
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
const here=import.meta.dirname;
const sha=(s,encoding='base64')=>createHash('sha256').update(s).digest(encoding);
const out=resolve(process.argv[2]||'dist/recovery-candidate');
if (out === resolve('dist/tools') || out === resolve('public/tools')) throw Error('Choose a separate output directory.');
const result=await build({configFile:false,envFile:false,publicDir:false,logLevel:'error',build:{
  lib:{entry:resolve(here,'offline.js'),name:'ProjectRecovery',formats:['iife']},
  rolldownOptions:{treeshake:{moduleSideEffects:false}},write:false,minify:true,target:'es2022',sourcemap:false
}});
const files=[result].flat().flatMap(r=>r.output);
if(files.length!==1||files[0].type!=='chunk'||files[0].imports.length||files[0].dynamicImports.some(n=>n!==files[0].fileName)||/\bimport\s*\(/.test(files[0].code))throw Error('Recovery must be self-contained.');
const script=files[0].code.replace(/<\/script/gi,'<\\/script').replace(/\r\n/g,'\n');
if(/\b(?:localStorage|sessionStorage|indexedDB|fetch|WebSocket|XMLHttpRequest|sendBeacon|postMessage)\b/.test(script))throw Error('Recovery cannot use a network, app messaging or browser storage.');
const css=(await readFile(resolve(here,'style.css'),'utf8')).trim().replace(/\r\n/g,'\n');
const html=(await readFile(resolve(here,'shell.html'),'utf8')).replace(/\r\n/g,'\n')
  .replace('__CSS__',sha(css)).replace('__CODE__',sha(script)).replace('__STYLE__',()=>css).replace('__SCRIPT__',()=>script);
const sum=sha(html,'hex')+'  project-recovery.html\n';
await mkdir(out,{recursive:true});
await writeFile(resolve(out,'project-recovery.html'),html);
await writeFile(resolve(out,'project-recovery.sha256'),sum);
console.log(sum.trim(),Buffer.byteLength(html),'bytes');
