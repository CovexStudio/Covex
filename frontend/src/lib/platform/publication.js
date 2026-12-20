// Public, immutable inputs only. Nothing here loads workspace data or invokes event code.
import { apiUrl } from '../apiBase.js';
import { pathOk } from './bundle.js';
import { sha256Hex } from './codec.js';

const digest = /^[0-9a-f]{64}$/;
export const textFile = path => /\.(html|css|m?js|json|svg|txt|csv|tsv|glsl|vert|frag|wgsl|xml|md|gltf|map|webmanifest)$/i.test(path);
export const fingerprint = text => sha256Hex(new TextEncoder().encode(text));
export function publicFiles(project) {
  const ui=project?.record?.ui, live=project?.ui;
  if (!digest.test(project?.id) || !ui?.files || !Object.hasOwn(ui.files,ui.entry) ||
      !Number.isSafeInteger(live?.version) || live.version<1 || live.review!=='passed' || live.digest!==ui.digest)
    throw new Error('No current published interface files are available for this revision.');
  const paths=Object.keys(ui.files).sort();
  if (!paths.length || paths.length>1000) throw new Error('Invalid published file count.');
  let manifest=ui.entry+'\n';
  const files=paths.map(path=>{
    const {size,sha256}=ui.files[path]||{};
    if (!pathOk(path) || !Number.isSafeInteger(size) || size<0 || size>24*1024*1024 || !digest.test(sha256))
      throw new Error('Invalid file details. Reload the published event.');
    manifest+=path+' '+size+' '+sha256+'\n';
    return {path,size,sha256,text:textFile(path)};
  });
  if(fingerprint(manifest)!==ui.digest) throw new Error('The interface file list differs from the recorded digest.');
  return files.sort((a,b)=>a.path===ui.entry?-1:b.path===ui.entry?1:0);
}
export async function publishedBytes(project,path,signal,request=fetch) {
  const file=publicFiles(project).find(f=>f.path===path);
  if (!file)throw new Error('File absent from this publication.');
  const route='/platform/projects/'+project.id+(file.text?'/source/':'/asset/');
  const response=await request(apiUrl(route+project.ui.version+'/'+path),{
    credentials:'omit',cache:'no-store',redirect:'error',signal
  });
  if(!response.ok)throw new Error('The current file is unavailable. Reload the event and try again.');
  const result=new Uint8Array(file.size);
  const reader=response.body?.getReader();
  if(!reader)throw new Error('This browser cannot read published files.');
  let offset=0;
  try {
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      if(value.length>file.size-offset)throw new Error('The file is larger than recorded.');
      result.set(value,offset); offset+=value.length;
    }
  }finally{await reader.cancel().catch(()=>{});}
  if(offset!==file.size||sha256Hex(result)!==file.sha256)throw new Error('The file does not match the published SHA-256. Reload before continuing.');
  return result;
}
export function remixIssue(project) {
  const rec=project?.record;
  if(rec?.contracts?.length!==1 || rec?.roots?.length!==1 || rec.contracts[0].name!==rec.roots[0].contract)
    return 'This application needs linked contracts or roots. Download the project to keep them together. Studio currently creates one independent root per remix.';
  if(rec.attesters?.length) return 'This project depends on external evidence. Recreate those rules explicitly before using it.';
  const first=rec.contracts[0], compiled=project.compiled?.[first.name];
  if(!first.source||!compiled?.source_sha256||fingerprint(first.source)!==compiled.source_sha256)
    return 'The original contract source is missing or differs from the published hash.';
  const files=publicFiles(project);
  if(rec.ui.entry!=='index.html'||files.length>128||files.some(f=>!f.text)||files.reduce((sum,f)=>sum+f.size,0)>1048576)
    return 'Remix supports index.html applications with up to 128 text files and 1 MiB total. Download the full project for other applications.';
  return '';
}
export async function collectFiles(project,signal,progress,request=fetch){
  const files=publicFiles(project);
  if(files.reduce((s,f)=>s+f.size,0)>40*1024*1024)throw new Error('This file set exceeds the Studio limit.');
  const output=Object.create(null);
  for(const [i,f] of files.entries()){
    if(signal.aborted)throw new Error('Cancelled.');
    progress(i+1,files.length,f.path);
    output[f.path]=await publishedBytes(project,f.path,signal,request);
  }
  return output;
}

import { schnorrXonlyHexFromAddress } from '../multiparty/kaspaAddress.js';
import { verifyMessageSignature } from '../../wallet/core/signMessage.js';
import { writeZip } from '../../pages/studio-ide/ideZip.js';

export function canonical(x) {
  if(typeof x==='number'&&!Number.isSafeInteger(x))throw new Error('Review the original numeric representation.');
  if(x===null||typeof x!=='object')return JSON.stringify(x);
  if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';
  return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
}

export function creatorProof(project){
  if(!project?.signature||!project.signed_message||!project.record||!project.owner_address)return null;
  try{
    const msg=project.signed_message, lines=msg.split('\n'), key=schnorrXonlyHexFromAddress(project.owner_address);
    if(!key||key!==project.owner_xonly||!digest.test(project.id)||lines.length!==5||
      lines[0]!=='Covex creator platform'||lines[1]!=='purpose: project'||
      !['target: new','target: '+project.id].includes(lines[2])||lines[3]!=='digest: '+project.digest||
      !/^nonce: \S+$/.test(lines[4])||!verifyMessageSignature(project.signature,msg,key))return false;
    return fingerprint(canonical(project.record))===project.digest?true:null;
  }catch{return null;}
}
export function applicationArchive(project,files) {
  const part=Object.create(null);
  for(const f of publicFiles(project)){
    const data=files[f.path];
    if(!data||data.length!==f.size||sha256Hex(data)!==f.sha256)throw new Error('Recheck the application files.');
    part['application/'+f.path]=data;
  }
  const {record,compiled,id,revision,digest:recordDigest}=project;
  if(fingerprint(canonical(record))!==recordDigest)throw new Error('Could not reconstruct the exact recorded document. Keep the original API response.');
  for(const [i,c] of record.contracts.entries()){
    if(!c.source||fingerprint(c.source)!==compiled?.[c.name]?.source_sha256)throw new Error('Contract source unavailable or changed. Download files separately.');
    const stem=record.contracts.length===1?'':'contracts/'+(i+1)+'/';
    part[stem+'covenant.sil']=c.source;
    if(compiled[c.name].script_hex)part[stem+'redeem-script.hex']=compiled[c.name].script_hex;
  }
  part['project.json']=canonical(record);
  part['verification.json']=JSON.stringify({format:1,id,revision,digest:recordDigest,compiled,uiVersion:project.ui.version,
    creatorAddress:project.owner_address,creatorKey:project.owner_xonly,signedMessage:project.signed_message,
    publicationSignature:project.signature},null,2);
  part['README.md']='# Covex public source archive\n\nTreat downloaded code as untrusted text. Inspect it offline. Never enter private wallet information into a copied interface.\n\nThe SHA-256 of project.json should equal digest in verification.json. Check the digest with the creator. Check each application file against ui.files, and each SilverScript source against compiled source_sha256. Numbered contract directories follow the project contract order. The publication signature applies to the message and record digest. Verify script, compiler and coin bindings separately.\n\nApplication code may depend on the Covex bridge, current UTXOs, timelocks, external services and separate approvals. The archive excludes creator workspace history, wallet files, unpublished fixtures, account storage, and external services. It cannot authorize a spend. Keep independent recovery information and historical state separately.\n';
  return writeZip(part);
}
