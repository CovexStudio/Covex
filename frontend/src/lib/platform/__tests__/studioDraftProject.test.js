import { describe, expect, it, vi } from 'vitest';
import { localDesigns } from '../studioDraftProject.js';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { blankDesign, exportDesign, importDesign, isLocalProject, projectId, projectLink, projectPath } from '../studioDraftProject.js';

function reseal(obj) {
  const {format, source, files} = obj;
  obj.sha256 = createHash('sha256').update(JSON.stringify({format,source,files})).digest('hex');
  return JSON.stringify(obj);
}

describe('Local Studio projects', () => {
  it('reports blocked storage without leaving the dialog waiting or a connection open',async()=>{
    const req={result:{close:vi.fn(),transaction:vi.fn()}};
    vi.stubGlobal('indexedDB',{open:()=>req});
    try {
      const read=localDesigns();
      expect(typeof req.onblocked).toBe('function');
      req.onblocked();
      await expect(read).rejects.toThrow(/another tab/i);
      req.onsuccess();
      expect(req.result.close).toHaveBeenCalledOnce();
      expect(req.result.transaction).not.toHaveBeenCalled();
    } finally {vi.unstubAllGlobals();}
  });
  it('closes the database even when starting a transaction fails',async()=>{
    const req={result:{close:vi.fn(),transaction:()=>{throw Error('Storage disabled');}}};
    vi.stubGlobal('indexedDB',{open:()=>req});
    try {
      const read=localDesigns();
      req.onsuccess();
      await expect(read).rejects.toThrow('Storage disabled');
      expect(req.result.close).toHaveBeenCalledOnce();
    } finally {vi.unstubAllGlobals();}
  });
  it('keeps the downloadable Nightwalk showcase, published digest and Studio import in sync', () => {
    const folder = new URL('../../../../../docs/showcase/', import.meta.url);
    const bytes = readFileSync(new URL('nightwalk.studio.json', folder));
    const guide = readFileSync(new URL('README.md', folder), 'utf8');
    const project = importDesign(bytes.toString('utf8'));
    expect(project.files['index.html'].text).toContain('<span>NIGHTWALK</span>');
    expect(exportDesign(project)).toBe(bytes.toString('utf8').trimEnd());
    const digest = createHash('sha256').update(bytes).digest('hex');
    expect(guide).toContain('SHA-256 digest `' + digest + '`');
  });
  it('C1a allocates a browser-only link, never a covenant URL', () => {
    const id = projectId();
    expect(id).not.toBe(projectId());
    expect(projectLink(id)).toMatch(/^\/studio\/w\/local-[a-f0-9]{32}$/);
    expect(isLocalProject('ab'.repeat(32))).toBe(false);
    expect(()=>projectLink(id+'/extra')).toThrow();
  });
  it('C2a round-trips the public source, exact text, assets and canvas while dropping account and chain state', () => {
    const draft = blankDesign('Мост 🌗');
    draft.program = {language:'script', source:'  51\r\n', approved:true};
    draft.files['assets/icon.png'] = {bytes:Uint8Array.of(0x89,0x50,0x4e,0x47,0,0xff)};
    draft.files['covex-canvas.json'] = {text:'{"v":1}\r\n'};
    draft.files['index.html'].text += '<script>throw new Error("never run")</script>';
    const data=exportDesign({...draft,id:projectId(),session:{address:'guest'},confirmation:'accepted'});
    const restored=importDesign(data);
    expect(restored).toEqual({...draft, program:{language:'script',source:'  51\r\n'}});
    expect(data).not.toMatch(/guest|accepted|approved/);
    expect(exportDesign(restored)).toBe(data);
  });
  it.each(['../kit.html','/kit.js','folder/./a.html','__proto__/app.js','.env.txt','a//b.css','constructor/a.html','a\\b.js'])('X-C2-PATH refuses %s',path=>{
    expect(projectPath(path)).toBe(false);
  });
  it('X-C2-CHECK checks checksum and the schema independently', () => {
    const obj=JSON.parse(exportDesign(blankDesign()));
    obj.files[0].data += 'x';
    expect(()=>importDesign(JSON.stringify(obj))).toThrow(/checksum/);
    obj.files.push({...obj.files[0],path:'Index.html'});
    expect(()=>importDesign(reseal(obj))).toThrow(/duplicate/);
    obj.files.pop();
    obj.files[0].owner='not permitted';
    expect(()=>importDesign(reseal(obj))).toThrow(/Malformed/);
    delete obj.files[0].owner;
    obj.source.submit=true;
    expect(()=>importDesign(reseal(obj))).toThrow(/checksum|fields/);
    expect(()=>importDesign(reseal({...obj, format:'covex.studio.v9'}))).toThrow(/version/);
  });
  it('X-C2-LIMIT refuses excess record counts and malformed assets even in a valid envelope', () => {
    const obj=JSON.parse(exportDesign(blankDesign()));
    obj.files.push({path:'assets/a.bin', encoding:'base64', data:'invalid bytes'});
    expect(()=>importDesign(reseal(obj))).toThrow(/asset/);
    obj.files=Array.from({length:257},(_,i)=>({path:i===0?'index.html':i+'.js',encoding:'utf8',data:''}));
    expect(()=>importDesign(reseal(obj))).toThrow(/256/);
  });
  it('O1a refuses page files labeled as containing private credentials', () => {
    const draft=blankDesign();
    draft.files['config.js']={text:'const access_token = "test marker"'};
    expect(()=>exportDesign(draft)).toThrow(/private/);
  });
});
