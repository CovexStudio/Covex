import {describe,it,expect} from 'vitest';
import {schnorr} from '@noble/curves/secp256k1';
import {bytesToHex} from '../../platform/codec.js';
import {encodeKaspaAddress} from '../../multiparty/kaspaAddress.js';
import {signMessageWithKey} from '../../../wallet/core/signMessage.js';
import {publicFiles, publishedBytes, fingerprint, creatorProof, collectFiles, applicationArchive, remixIssue} from '../publication.js';
const page='<!doctype html>\n<title>Sample</title>\r\n';
const bytes=new TextEncoder().encode(page);
function fixture(){
  const id='aa'.repeat(32),sha256=fingerprint(page);
  const hash=fingerprint('index.html\nindex.html '+bytes.length+' '+sha256+'\n');
  const source='contract Review {}';
  const record={contracts:[{name:'Review',source}],roots:[{contract:'Review'}],
    ui:{digest:hash,entry:'index.html',files:{'index.html':{sha256,size:bytes.length}}}};
  const digest=fingerprint(JSON.stringify(record));
  const key=schnorr.utils.randomPrivateKey(),pub=schnorr.getPublicKey(key);
  const msg=['Covex creator platform','purpose: project','target: '+id,'digest: '+digest,'nonce: sample'].join('\n');
  return {id,digest,record,compiled:{Review:{source_sha256:fingerprint(source)}},owner_address:encodeKaspaAddress(pub),
    owner_xonly:bytesToHex(pub),signed_message:msg,signature:signMessageWithKey(msg,key),ui:{version:2,digest:hash,review:'passed'}};
}
describe('published files',()=>{
  it('binds original bytes, file path, signed record and download',async()=>{
    const p=fixture();
    expect(creatorProof(p)).toBe(true);
    expect(remixIssue(p)).toBe('');
    let reads=0;
    const files=await collectFiles(p,new AbortController().signal,()=>{},async(url,request)=>{
      expect(url).toContain(p.id+'/source/2/index.html');
      expect(request.credentials).toBe('omit');
      expect(request.redirect).toBe('error');reads++;
      return new Response(bytes);
    });
    expect(reads).toBe(1);
    expect(files['index.html']).toEqual(bytes);
    const archive=applicationArchive(p,files);
    expect([...archive.slice(0,2)]).toEqual([80,75]);
    files['index.html'][0]=0;
    expect(()=>applicationArchive(p,files)).toThrow();
    p.record.contracts[0].source+=' ';
    expect(creatorProof(p)).not.toBe(true);
    expect(remixIssue(p)).toContain('source');
  });
  it('identifies the exact failed file and stops checking at the first missing response', async()=>{
    const p=fixture(), ui=p.record.ui;
    const paths=['a/missing.js','index.html','z.txt'];
    for(const path of paths)ui.files[path]=ui.files['index.html'];
    ui.digest=p.ui.digest=fingerprint('index.html\n'+paths.map(path=>path+' '+bytes.length+' '+fingerprint(page)+'\n').join(''));
    const checks=[];
    const job=collectFiles(p,new AbortController().signal,(...args)=>checks.push(args),async url=>
      url.endsWith('/index.html')?new Response(bytes):new Response(null,{status:404}));
    await expect(job).rejects.toThrow('unavailable');
    expect(checks).toEqual([[1,3,'index.html'],[2,3,'a/missing.js']]);
  });
  it('refuses changed file sets, incomplete reads, unsigned lookalikes and unavailable revisions',async()=>{
    for(const value of [bytes.slice(1),new Uint8Array(bytes.length),new Uint8Array(bytes.length+1)]){
      await expect(publishedBytes(fixture(),'index.html',null,async()=>new Response(value))).rejects.toThrow();
    }
    const p=fixture();
    p.signed_message+=' ';
    expect(creatorProof(p)).toBe(false);
    p.ui.review='pending';
    expect(()=>publicFiles(p)).toThrow();
    p.ui.review='passed';
    p.record.ui.files['other.js']=p.record.ui.files['index.html'];
    expect(()=>publicFiles(p)).toThrow();
  });
});
