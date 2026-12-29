import { describe, expect, it, vi } from 'vitest';
import { CANVAS_FILE, canvasHtml, canvasCss, emptyCanvas, newItem, writeCanvas } from '../ideCanvas.js';
import { editQueue, protectedRegions, preflightFiles, undoReplacement } from '../localEdits.js';
import { hasTabEdits, openTabDesign, releaseTabEdits, tabEditQueue } from '../tabEdits.js';

describe('Local design changes',()=>{
  const before = {name:'North', program:{source:'original', inputs:['one']}, files:{
    'index.html':{text:'page'}, 'media.png':{bytes:new Uint8Array([0,255])}
  }};
  it('restores a removed file without replacing newer design, input or program edits',()=>{
    const after={...before,files:{'index.html':before.files['index.html']}};
    const now={name:'South',program:{source:'revised',inputs:['two']}, files:{'index.html':{text:'later'},'memo.txt':{text:'keep'}}};
    const undo={kind:'file',path:'media.png',before,after};
    expect(undoReplacement(now,undo)).toEqual({...now,files:{...now.files,'media.png':before.files['media.png']}});
    expect(Object.keys(now.files)).toEqual(['index.html','memo.txt']);
    for (const path of ['media.png','MEDIA.png','media.png/sub.txt']) {
      expect(()=>undoReplacement({...now,files:{...now.files,[path]:{text:'other'}}},undo)).toThrow();
    }
    const full=Object.fromEntries(Array.from({length:256},(_,i)=>['file'+i+'.txt',{text:''}]));
    expect(()=>undoReplacement({...now,files:full},undo)).toThrow(/256/);
  });
  it('never rolls over a subsequent edit of the same file, source or project',()=>{
    const after={...before,program:{source:'copy'},files:{...before.files,'index.html':{text:'canvas'}}};
    const file={kind:'file',path:'index.html',before,after};
    const program={kind:'program',before,after};
    const project={kind:'project',before,after};
    const renamed={...after,name:'New name'};
    expect(undoReplacement(renamed,file)).toEqual({...renamed,files:before.files});
    expect(undoReplacement(renamed,program)).toEqual({...renamed,program:before.program});
    expect(undoReplacement(after,project)).toEqual(before);
    expect(()=>undoReplacement({...after,files:{'index.html':{text:'new'}}},file)).toThrow();
    expect(()=>undoReplacement({...after,program:{source:'new'}},program)).toThrow();
    expect(()=>undoReplacement(renamed,project)).toThrow();
  });
  it('reserves generated filenames and checks every output before changing a project',()=>{
    const files={'index.html':{text:''}};
    expect(()=>preflightFiles(files,['COVEX-CANVAS.JSON'])).toThrow(/reserved/i);
    expect(()=>preflightFiles(files,['STYLE.CSS'])).toThrow(/reserved/i);
    expect(()=>preflightFiles({...files,'Style.CSS':{text:'mine'}},[CANVAS_FILE,'style.css'])).toThrow(/Style.CSS/);
    for(let i=0;i<254;i++)files[i+'.txt']={text:''};
    expect(()=>preflightFiles(files,[CANVAS_FILE,'index.html','style.css'])).toThrow(/256/);
    expect(()=>preflightFiles(files,[CANVAS_FILE,'cover.svg'])).toThrow(/256/);
    expect(()=>preflightFiles(files,[CANVAS_FILE,'index.html'])).not.toThrow();
    expect(Object.keys(files)).toHaveLength(255);
  });
  const initial={revision:3, design:{name:'Initial'}};
  it('C2b retains edits after a quota failure without advancing the expected revision',async()=>{
    const report=vi.fn();
    const persist=vi.fn().mockRejectedValueOnce(Error('quota')).mockResolvedValueOnce({revision:4});
    const queue=editQueue('id',initial,report,persist);
    queue.change({name:'First'});
    expect(await queue.retry()).toBe(false);
    expect(queue.unsaved()).toBe(true);
    expect(report).toHaveBeenLastCalledWith('error');
    queue.change({name:'More changes'});
    expect(persist).toHaveBeenCalledTimes(1);
    expect(await queue.retry()).toBe(true);
    expect(persist).toHaveBeenLastCalledWith('id',3,{name:'More changes'});
    expect(queue.unsaved()).toBe(false);
  });
  it('X-C2-RACE serializes edits and coalesces the file writes of a single gesture',async()=>{
    let release;
    const persist=vi.fn().mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;})).mockResolvedValueOnce({revision:5});
    const queue=editQueue('id',initial,()=>{},persist);
    queue.change({name:'First'});
    queue.change({name:'One gesture'});
    await Promise.resolve();
    queue.change({name:'Changed during save'});
    expect(persist).toHaveBeenCalledTimes(1);
    release({revision:4});
    expect(await queue.retry()).toBe(true);
    expect(persist.mock.calls).toEqual([['id',3,{name:'One gesture'}],['id',4,{name:'Changed during save'}]]);
  });
  it('X-C2-TABS stops after a competing writer and does not retry automatically',async()=>{
    const report=vi.fn(),persist=vi.fn().mockRejectedValue(Object.assign(Error('conflict'),{code:'conflict'}));
    const queue=editQueue('id',initial,report,persist);
    queue.change({name:'One'});
    await queue.retry();
    expect(report).toHaveBeenLastCalledWith('conflict');
    queue.change({name:'Two'});
    await Promise.resolve();
    expect(persist).toHaveBeenCalledTimes(1);
  });
  it('C4b identifies hand edits or duplicate markers before any regeneration',()=>{
    const doc=emptyCanvas();
    doc.boards.page.items=[newItem('text',doc.boards.page,{text:'Keep me'})];
    const html=canvasHtml(doc.boards.page), css=canvasCss(doc.boards.page);
    const files={
      [CANVAS_FILE]:{text:writeCanvas(doc)},
      'index.html':{text:'<body>'+html+'<p>Handmade footer</p></body>'},
      'style.css':{text:css+'\nfooter { color: red }'},
    };
    expect(protectedRegions(files)).toEqual([]);
    files['index.html'].text=html.replace('Keep me','Custom');
    expect(protectedRegions(files)).toEqual(['index.html']);
    files['index.html'].text=html+html;
    files['style.css'].text=css.replace('canvas','canvas-handwritten');
    expect(protectedRegions(files)).toEqual(['index.html','style.css']);
  });
});

describe('Interrupted edits in one browser tab',()=>{
  const base={id:'a',revision:4,design:{name:'Earlier'}};
  const next={name:'Still editing'};
  const blocked=()=>Promise.reject(Error('Storage full'));
  it('C2b waits for the current write instead of reopening the earlier revision',async()=>{
    let finish;
    const commit=new Promise(resolve=>{finish=resolve;});
    const queue=tabEditQueue(base,vi.fn(),()=>commit);
    const read=vi.fn().mockResolvedValue({...base,revision:5,design:next});
    queue.change(next);
    const opened=openTabDesign(base.id,read);
    await Promise.resolve();
    expect(read).not.toHaveBeenCalled();
    finish({revision:5});
    expect(await opened).toEqual({...base,revision:5,design:next});
    expect(hasTabEdits(base.id)).toBe(false);
  });
  it('C2b distinguishes an unreadable draft, a missing draft and a known different revision',async()=>{
    const first=tabEditQueue(base,vi.fn(),blocked);
    first.change({name:'Temporary'});
    await first.settled();
    first.change(next);
    const changed={...base,revision:5,review:{id:'another'}};
    for (const [read,reason] of [[blocked,'unreadable'],[async()=>null,'missing'],[async()=>changed,'conflict']]){
      const opened=await openTabDesign(base.id,read);
      expect(opened.interrupted).toBe(reason);
      expect(opened.revision).toBe(4);
      expect(opened.review).toBeUndefined();
      expect(opened.design).toBe(next);
    }
    expect(await openTabDesign('b',async()=>null)).toBeNull();
    expect(releaseTabEdits(base.id,base.design)).toBe(false);
    expect(hasTabEdits(base.id)).toBe(true);
    expect(releaseTabEdits(base.id,next)).toBe(true);
    expect(await openTabDesign(base.id,async()=>changed)).toBe(changed);
  });
  it('C2b preserves revision, isolates later edits, and reports saving until the retry commits',async()=>{
    const first=tabEditQueue(base,vi.fn(),blocked);
    first.change(next);
    await first.settled();
    const opened=await openTabDesign(base.id,async()=>base);
    const report=vi.fn();
    const persist=vi.fn().mockResolvedValue({revision:5});
    const queue=tabEditQueue(opened,report,persist);
    expect(queue.unsaved()).toBe(true);
    const latest={name:'Newer'};
    queue.change(latest);
    expect(persist).not.toHaveBeenCalled();
    const saved=queue.retry();
    expect(report).toHaveBeenLastCalledWith('saving');
    expect(queue.retry()).toBe(saved);
    expect(await saved).toBe(true);
    expect(persist).toHaveBeenCalledExactlyOnceWith(base.id,4,latest);
    expect(hasTabEdits(base.id)).toBe(false);
  });
});
