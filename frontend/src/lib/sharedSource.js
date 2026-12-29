import {encodeSource,decodeSource} from './sourceProject.js';

function pack(text) {
  const bytes=new TextEncoder().encode(text);
  let raw='';
  for(let offset=0;offset<bytes.length;offset+=8192) {
    raw+=String.fromCharCode(...bytes.subarray(offset,offset+8192));
  }
  return btoa(raw).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/g,'');
}

function unpack(text) {
  if(typeof text!=='string' || text.length>380000 || !/^[0-9A-Za-z_-]+$/.test(text)) return '';
  try {
    const raw=atob(text.replace(/-/g,'+').replace(/_/g,'/'));
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Uint8Array.from(raw,c=>c.charCodeAt(0)));
  } catch {return '';}
}

// Older links held only SilverScript. New links carry a checked public text
// file, never the wallet session, constructor values or compiled spend plan.
export function encodeBuildShare(source) {
  if(typeof source!=='string'||!source.trim())return '';
  try {
    encodeSource({source,language:'silverscript',network:'mainnet'});
    return pack(source);
  } catch {return '';}
}

export function decodeBuildShare(token) {
  const source=unpack(token);
  return source && encodeBuildShare(source)===token ? source : '';
}

export function sourceShareLink(source,language,network) {
  if(typeof source!=='string'||!source.trim())return '';
  try {
    return '/build#source='+pack(encodeSource({network,language,name:'Shared source',source}));
  } catch {return '';}
}

export function readSharedSource(hash,network) {
  if(!hash.startsWith('#source=')) return null;
  try {
    const file=decodeSource(unpack(hash.slice(8)),network);
    if(!file.source.trim() || file.page || file.witness || file.states) return null;
    return file;
  } catch {return null;}
}
