// Public authoring files only. A source project carries exactly one editor
// buffer and its optional page. It never restores a compile or a deploy target.
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { normalizeNetworkId } from './kaspaNetworkIds.js';
import { normalizePages } from './pageVariants.js';

export const sourceFormat = 'covex.source.v1';
export const sourceAccept = '.sil,.argent,.arg,.asm,.hex,.bin,.json';
export const sourceLanguages = {silverscript:'SilverScript',argent:'Argent',script:'Raw script'};
const types = {sil:'silverscript',argent:'argent',arg:'argent',asm:'script',hex:'script',bin:'script'};
const maxFile = 280000;
const prefix = 'covex.source.workspace.v1.';
const guard = (condition, message) => { if (!condition) throw Error(message); };
const size = text => new TextEncoder().encode(text).length;
const digest = text => bytesToHex(sha256(new TextEncoder().encode(text)));
export function sourceLabel(value) {
  const name = String(value || '').trim();
  publicText(name);
  guard(!Array.from(name).some(c => c.codePointAt(0) < 32 || /[\u007f\u202a-\u202e\u2066-\u2069]/u.test(c)), 'Use a single-line project name without directional controls.');
  return Array.from(name).slice(0, 80).join('').trim();
}

// Keep user formatting, including line endings, in text files. A .hex
// import must never fall back to interpreting individual words as assembly.
function wholeHex(text) {
  return text.trim().replace(/^0x/i, '').trim().split(/\s+/).every(word => /^(?:[0-9a-f]{2})+$/i.test(word));
}

export function sourceDownload({ name, source, language }) {
  // A local file must still be recoverable when autosave or JSON export fails.
  guard(languageOk(language),'Choose SilverScript, Argent or a raw script.');
  publicText(source);
  const base = sourceLabel(name).replace(/\.(sil|arg|argent|hex|asm|bin)$/i, '')
    .replace(/[^\p{L}\p{N}_. -]/gu, '_').replace(/^\.+/,'').trim() || 'covenant';
  const suffix = language === 'script' && wholeHex(source)
    ? '.hex' : {silverscript:'.sil',argent:'.arg',script:'.asm'}[language];
  return { base, suffix, text: source };
}
const languageOk = lang => typeof lang === 'string' && Object.hasOwn(sourceLanguages,lang);
function publicText(text) {
  guard(typeof text === 'string' && !text.includes('\0') && !text.includes('\uFFFD') &&
    !/[\uD800-\uDFFF]/u.test(text), 'Choose a UTF-8 text file without binary data.');
  screenPrivateText(text);
}
function screenPrivateText(text) {
  guard(!/-----BEGIN (?:\w+ )*PRIVATE KEY-----|\b(?:private[_ -]?key|mnemonic|recovery[_ -]?phrase|seed[_ -]?phrase|api[_ -]?key|access[_ -]?token)["']?\s*[:=]/i.test(text),
    'This looks like private material. Remove it before saving a public project.');
}
function validateBuffer(text) {
  publicText(text);
  guard(size(text) <= 100000,'Limit each source file to 100 KB of UTF-8 text.');
  return text;
}

function networkId(network) {
  const net=normalizeNetworkId(network);
  guard(typeof net==='string' && /^[a-z][a-z0-9-]{0,40}$/.test(net), 'Choose an application network first.');
  return net;
}
const witnessTypes = ['bytes','integer','signature','selector','preimage'];
export const sourceWitnessTypes = Object.freeze(witnessTypes);
function checkedWitness(items) {
  guard(Array.isArray(items) && items.length <= 32 && items.every(item => witnessTypes.includes(item)),
    'Define up to 32 witness types. Leave the actual values out of the project.');
  return items;
}
function checkedPages(base,states) {
  guard(base && base.version === 1 && typeof base === 'object', 'Choose a version 1 page design.');
  guard(states && typeof states==='object' && !Array.isArray(states) && !Object.hasOwn(states,'base'), 'Keep the default page separate from state designs.');
  const result = normalizePages({base,...states});
  const text=JSON.stringify(result);
  publicText(text);
  guard(size(text)<=160000,'Keep the combined page designs below 160 KB to include them in a source project.');
  return result;
}
export function encodeSource({network, language, name, source, page, states, witness}) {
  guard(languageOk(language),'Choose SilverScript, Argent or a raw script.');
  const value={format:sourceFormat,network:networkId(network),language,
    name:sourceLabel(name)||sourceLanguages[language],source:validateBuffer(source)};
  if (page!==undefined || states!==undefined) {
    const {base,...rest}=checkedPages(page,states===undefined?{}:states);
    value.page=base;
    if(Object.keys(rest).length) value.states=rest;
  }
  if(witness!==undefined) {
    guard(language==='script','Only raw scripts use explicit witness types.');
    if(checkedWitness(witness).length) value.witness=witness;
  }
  const output=JSON.stringify({...value,sha256:digest(JSON.stringify(value))},null,2);
  guard(size(output)<=maxFile,'The source package is too large. Export the active file instead.');
  return output;
}
export function decodeSource(text, network) {
  guard(typeof text==='string'&&size(text)<=maxFile,'Select a source project up to 280 KB.');
  let value;
  try { value=JSON.parse(text); } catch { throw Error('This file needs valid JSON. For source text, use .sil, .arg, .asm or .hex.'); }
  guard(value?.format===sourceFormat,'Use All projects to open a Logic project or application.');
  guard(value.network===networkId(network), 'This file belongs to a different network. Check the original file and selected network.');
  const actual=JSON.parse(encodeSource(value));
  // Canonical key order comes from the encoder. Ignore JSON indentation
  // while refusing unknown fields and lossy page normalization.
  const sorted = (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v;
  guard(JSON.stringify(value,sorted)===JSON.stringify(actual,sorted),
    'The source checksum or fields changed. Check the original file, or import just the public source.');
  return actual;
}
export async function readSourceFile(file, network) {
  guard(file && file.size<=maxFile,'Select a public source file up to 100 KB or a source project up to 280 KB.');
  const suffix=file.name.split('.').pop().toLowerCase();
  if (suffix==='bin') {
    // Read as bytes. UTF-8 conversion would corrupt arbitrary operands,
    // remove a leading BOM and replace bytes such as ff.
    const { EDITOR_REDEEM_LIMIT } = await import('./kaspaScript.js');
    guard(file.size > 0 && file.size <= EDITOR_REDEEM_LIMIT, 'Choose 1 to 10,000 bytes of public redeem script.');
    const bytes=new Uint8Array(await file.arrayBuffer());
    screenPrivateText(new TextDecoder().decode(bytes));
    return {network:networkId(network),language:'script',name:sourceLabel(file.name),source:bytesToHex(bytes)};
  }
  let text;
  try { text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()); }
  catch { throw Error('Save the file as UTF-8 text and try again.'); }
  if (suffix==='json') return decodeSource(text,network);
  guard(Object.hasOwn(types,suffix),'Choose a .sil, .arg, .argent, .asm, .hex, .bin or .json file.');
  guard(text.trim(),'Choose a file containing public source.');
  if (suffix==='hex') guard(wholeHex(text),'Supply complete hexadecimal bytes in the .hex file. Separate bytes with whitespace and use at most one leading 0x.');
  // A decimal-only assembly file such as "1 2" can otherwise become byte
  // 0x12. Reject ambiguous source rather than silently changing the lock.
  if (suffix==='asm' && /^(?:[0-9\s]+|0x[0-9a-f\s]+)$/i.test(text.trim())) {
    const digits=text.trim().replace(/^0x/i,'').replace(/\s/g,'');
    guard(digits.length%2!==0, 'Ambiguous assembly. Add a # comment to mark assembly, or use .hex for exact redeem bytes.');
  }
  return {network:networkId(network),language:types[suffix],name:sourceLabel(file.name),source:validateBuffer(text)};
}
export function sourcePath(id) {
  guard(typeof id==='string' && /^[0-9a-f]{32}$/.test(id),'Invalid source project link.');
  return '/build?file='+id;
}
function sourceKey(network,id) {
  sourcePath(id);
  return prefix+networkId(network)+'.'+id;
}
function cleanDraft(data) {
  guard(data && languageOk(data.active) && data.buffers && typeof data.buffers==='object','Open a source file to start a new draft.');
  const buffers={}, pages={}, states={};
  for (const language of Object.keys(sourceLanguages)) {
    buffers[language]=validateBuffer(data.buffers[language] ?? '');
    if (data.pages?.[language]!==undefined || data.states?.[language]!==undefined) {
      const {base,...rest}=checkedPages(data.pages?.[language],data.states?.[language]??{});
      pages[language]=base;
      if(Object.keys(rest).length) states[language]=rest;
    }
  }
  return {name:sourceLabel(data.name)||'Untitled source',active:data.active,buffers,pages,states,witness:checkedWitness(data.witness??[])};
}
export function saveSourceDraft(network,id,data,storage) {
  const key=sourceKey(network,id);
  const text=JSON.stringify({...cleanDraft(data),modified:Date.now()});
  try {
    const store=storage||sessionStorage;
    store.setItem(key,text);
    if (store.getItem(key)===text) return;
  } catch { /* blocked or out of space */ }
  throw Error('Tab storage is unavailable or full. Download your file to keep these edits.');
}
export function newSourceDraft(network,file,storage) {
  const id=bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const active=file?.language||'silverscript';
  if(file) guard(file.network===networkId(network),'Select the matching network.');
  saveSourceDraft(network,id,{name:file?.name,active,buffers:{[active]:file?.source||''},
    pages:file?.page ? {[active]:file.page} : {},states:file?.states ? {[active]:file.states} : {},
    witness:file?.witness},storage);
  return sourcePath(id);
}
export function loadSourceDraft(network,id,storage) {
  try {
    const data=JSON.parse((storage||sessionStorage).getItem(sourceKey(network,id)));
    return {...cleanDraft(data),modified:data.modified};
  } catch { throw Error('This file is unavailable in this tab or network. Return to the original tab or import the saved project.'); }
}
export function recentSources(network,storage) {
  const rows=[];
  try {
    const store=storage||sessionStorage;
    const start=prefix+networkId(network)+'.';
    for (let i=0;i<store.length;i++) {
      const key=store.key(i);
      if(!key?.startsWith(start)) continue;
      const id=key.slice(start.length);
      try {
        const {modified,name,active}=loadSourceDraft(network,id,store);
        rows.push({id,modified,name,language:sourceLanguages[active]});
      } catch { /* Keep unavailable entries intact. */ }
    }
  } catch { /* Tab storage can be disabled. */ }
  return rows.sort((a,b)=>b.modified-a.modified).slice(0,8);
}
