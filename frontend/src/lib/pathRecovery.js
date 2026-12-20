// A tab-local checkpoint is separate from project files, versions and witness
// inputs. Rebuild only typed public conditions. Never serialize the editor buffer.
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { validateProject } from './logicProject.js';

const digest = value => bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))));
const keyFor = (base,scope) => 'covex.paths.v1.'+digest([scope,base]);
const shortLabel = s => /^[\p{L}\d _-]{0,44}$/u.test(s) && s.split(/[ _-]+/).length<=5 &&
  !/[\p{L}\d]{17}|\d{7}|secret|private|pass(word|phrase)|seed|mnemonic|token|key|preimage|signature|xprv|wif|\bpin\b/iu.test(s);

// Opaque values could be indistinguishable from private material. Refer back
// to unchanged published values in the exact base instead of copying them.
function pack(base,paths) {
  if(base.raw || base.witness.length)throw Error('Use typed paths only.');
  validateProject({...base,paths},base.network);
  return paths.map(({label,rules},i)=>{
    const original=base.paths[i];
    if(label!==original?.label && !shortLabel(label))throw Error('Keep custom names short and public.');
    return {label:label===original?.label?null:label,rules:rules.map((r,j)=>{
      if(!['secret','sha256','next'].includes(r.type))return r;
      const previous=original?.rules[j];
      if(r.type!==previous?.type||r.value!==previous.value)throw Error('Opaque values stay in the editor.');
      return {type:r.type};
    })};
  });
}
function unpack(base,packed){
  const paths=packed.map(({label,rules},i)=>({
    label:label===null?base.paths[i].label:label,
    rules:rules.map((r,j)=>['secret','sha256','next'].includes(r.type)?base.paths[i].rules[j]:r),
  }));
  if(JSON.stringify(pack(base,paths))!==JSON.stringify(packed))throw Error('Invalid paths.');
  return paths;
}
export function openPathRecovery(base,scope,storage){
  const key=keyFor(base,scope);
  function read(){
    const text=(storage||sessionStorage).getItem(key);
    if(!text)return null;
    if(text.length>160000)throw Error('Invalid size.');
    const {paths,checksum}=JSON.parse(text);
    if(checksum!==digest([key,paths]))throw Error('Invalid checkpoint.');
    return unpack(base,paths);
  }
  function save(paths){
    let packed;
    try{packed=pack(base,paths);}
    catch{return 'private';}
    try{
      const data=JSON.stringify({paths:packed,checksum:digest([key,packed])});
      const box=storage||sessionStorage;
      box.setItem(key,data);
      return box.getItem(key)===data?'saved':'unavailable';
    }catch{return 'unavailable';}
  }
  function clear(){
    try{
      const box=storage||sessionStorage;
      box.removeItem(key);
      return box.getItem(key)===null;
    }catch{return false;}
  }
  try{return {key,paths:read(),save,clear};}
  catch{return {key,paths:null,unavailable:true,save,clear};}
}

// Studio assigns an ID on the first application save, including opening
// Design. Transfer the draft only to that new scope and verify before removal.
export function bindPathRecovery(base,from,to,storage){
  if(base.raw||!to||from===to)return true;
  const previous=openPathRecovery(base,from,storage);
  if(!previous.paths)return true;
  const next=openPathRecovery(base,to,storage);
  if(next.unavailable||next.paths||next.save(previous.paths)!=='saved')return false;
  return previous.clear();
}
