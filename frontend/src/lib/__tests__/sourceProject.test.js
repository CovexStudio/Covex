import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  decodeSource, encodeSource, loadSourceDraft, newSourceDraft, readSourceFile,
  recentSources, saveSourceDraft, sourceDownload, sourcePath,
} from '../sourceProject.js';
import { initialConfig } from '../siteDesign.js';

const source = 'pragma silverscript ^0.1.0;\r\ncontract Example() { entry take() { require(true); } }\r\n';
const project = {network:'testnet-10',language:'silverscript',name:'試験 • Zero',source};
const store = () => {
  const values = new Map();
  return {setItem:(k,v)=>values.set(k,v),getItem:k=>values.get(k)??null,
    key:i=>Array.from(values.keys())[i],get length(){return values.size;}};
};

describe('portable public source projects', () => {
  it('uses the exact text, one language, canonical UTF-8 bytes and a fresh page', () => {
    const page=initialConfig({name:'Note'});
    const encoded=encodeSource({...project,page,buffers:{script:'ff'},account:'unused',outpoints:[1],approvals:[1]});
    const {sha256, ...rest} = decodeSource(encoded,project.network);
    expect(rest).toEqual({format:'covex.source.v1',...project,page});
    expect(sha256).toBe(createHash('sha256').update(JSON.stringify(rest)).digest('hex'));
    const reordered=JSON.stringify({sha256,...rest});
    expect(encodeSource(decodeSource(reordered,project.network))).toBe(encoded);
  });
  it('rejects altered, extended, wrong-network and lossy projects', () => {
    const encoded=encodeSource({...project,page:initialConfig({name:'Note'})});
    const parse=file=>decodeSource(file,project.network);
    expect(()=>parse(encoded.replace('Example','Other'))).toThrow(/checksum/i);
    expect(()=>decodeSource(encoded,'testnet-11')).toThrow(/network/);
    const copy=JSON.parse(encoded);
    expect(()=>parse(JSON.stringify({...copy,targets:[]}))).toThrow(/fields/);
    copy.page.inline='unavailable';
    expect(()=>parse(JSON.stringify(copy))).toThrow(/fields/);
    expect(()=>parse('{"format":"covex.application.v1"}')).toThrow(/All projects/);
    expect(()=>encodeSource({...project,language:'custom'})).toThrow(/Argent/);
    expect(()=>encodeSource({...project,page:{version:2}})).toThrow(/version 1/);
  });
  it('preserves independent state designs and witness types without accepting witness data', () => {
    const local=store();
    const page=initialConfig({name:'Open'});
    const file={...project,language:'script',source:'0051',witness:['selector','preimage'],page,
      states:{pending:initialConfig({name:'Hold'}),refunded:initialConfig({name:'Refund'})}};
    const decoded=decodeSource(encodeSource(file),project.network);
    expect(decoded).toMatchObject(file);
    const id=newSourceDraft(project.network,decoded,local).split('=').pop();
    expect(loadSourceDraft(project.network,id,local)).toMatchObject({
      states:{script:file.states},pages:{script:page},witness:file.witness,
    });
    for (const bad of [ ['aa'], ['selector', {bytes:'aa'}], new Array(33).fill('integer') ]) {
      expect(()=>encodeSource({...file,witness:bad})).toThrow(/witness types/i);
    }
    expect(()=>encodeSource({...file,states:{unknown:page}})).toThrow(/Unknown view/);
    expect(()=>encodeSource({...file,states:{base:page}})).toThrow(/default page/);
    expect(()=>encodeSource({...file,language:'argent'})).toThrow(/Only raw scripts/);
  });
  it('accepts all five source file extensions, aliases the main network and validates bytes', async () => {
    for(const [suffix,language] of Object.entries({sil:'silverscript',ARG:'argent',argent:'argent',hex:'script',asm:'script'})) {
      const file=new File(['00ff\r\n'],'Example.'+suffix);
      await expect(readSourceFile(file,'mainnet-1')).resolves.toMatchObject({language,network:'mainnet',source:'00ff\r\n'});
    }
    await expect(readSourceFile(new File(['f'],'broken.hex'),'mainnet')).rejects.toThrow(/complete/);
    await expect(readSourceFile(new File(['ff'],'broken.txt'),'mainnet')).rejects.toThrow(/Choose/);
    await expect(readSourceFile(new File([Uint8Array.of(255)],'broken.sil'),'mainnet')).rejects.toThrow(/UTF-8/);
    await expect(readSourceFile(new File(['  '],'blank.sil'),'mainnet')).rejects.toThrow(/containing/);
    expect(()=>encodeSource({...project,source:'\udc00'})).toThrow(/UTF-8/);
  });
  it('refuses private-material markers even for plain file downloads and autosave', () => {
    const privateText='mnemonic: [redacted]';
    const local=store();
    expect(()=>encodeSource({...project,source:privateText})).toThrow(/private material/);
    expect(()=>sourceDownload({...project,name:privateText})).toThrow(/private material/);
    expect(()=>newSourceDraft(project.network,{...project,source:privateText},local)).toThrow(/private material/);
    expect(local.length).toBe(0);
  });
  it('keeps an exact active download if a UTF-8 buffer no longer fits in a draft', () => {
    const value={...project,source:'æ'.repeat(50001),name:'../File?.sil'};
    expect(()=>encodeSource(value)).toThrow(/100 KB/);
    expect(sourceDownload(value)).toEqual({base:'_File_',suffix:'.sil',text:value.source});
    expect(sourceDownload({...value,language:'script',source:'00ff\n'}).suffix).toBe('.hex');
    expect(sourceDownload({...value,language:'script',source:'OP_DUP\n'}).suffix).toBe('.asm');
  });
  it('opens the distributed example with a valid checksum', () => {
    const json=readFileSync(new URL('../../../public/examples/arithmetic.source.json',import.meta.url),'utf8');
    expect(decodeSource(json,'mainnet').source).toBe('OP_2 OP_3 OP_ADD OP_5 OP_EQUAL\n');
  });
});

describe('tab and network scoped drafts', () => {
  it('keeps all three files and layouts separate from the exported file', () => {
    const local=store(), page=initialConfig({name:'Private layout'});
    const one=newSourceDraft(project.network,project,local).split('=').pop();
    const two=newSourceDraft(project.network,project,local).split('=').pop();
    expect(one).not.toEqual(two);
    expect(sourcePath(one)).not.toContain('Example');
    const before=loadSourceDraft(project.network,one,local);
    saveSourceDraft(project.network,one,{...before,active:'script',pages:{script:page},
      buffers:{silverscript:source,argent:'argent',script:'51'}},local);
    expect(loadSourceDraft(project.network,one,local)).toMatchObject({
      active:'script',pages:{script:page},buffers:{silverscript:source,argent:'argent',script:'51'}});
    expect(loadSourceDraft(project.network,two,local)).toMatchObject({name:before.name,active:'silverscript',pages:{}});
    expect(()=>loadSourceDraft('mainnet',one,local)).toThrow(/tab or network/);
    expect(()=>loadSourceDraft(project.network,one,store())).toThrow(/tab or network/);
    expect(recentSources('mainnet',local)).toEqual([]);
    expect(recentSources(project.network,local)).toHaveLength(2);
    expect(()=>newSourceDraft('mainnet',project,local)).toThrow(/network/);
    expect(()=>sourcePath(one+'&next=x')).toThrow(/Invalid/);
  });
  it('limits visible recents without discarding earlier projects', () => {
    const local=store();
    const path=newSourceDraft('mainnet',null,local);
    for(let i=0;i<9;i++) newSourceDraft('mainnet',null,local);
    expect(recentSources('mainnet',local)).toHaveLength(8);
    expect(loadSourceDraft('mainnet',path.split('=').pop(),local).active).toBe('silverscript');
    expect(()=>newSourceDraft('mainnet',null,{setItem(){throw Error('quota');}})).toThrow(/Download/);
    expect(()=>newSourceDraft('mainnet',null,{setItem(){},getItem:()=>null})).toThrow(/Download/);
  });
});
