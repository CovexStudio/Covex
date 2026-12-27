import { describe, expect, it, vi } from 'vitest';
import { CANVAS_FILE, canvasHtml, canvasCss, emptyCanvas, newItem, writeCanvas } from '../ideCanvas.js';
import { editQueue, protectedRegions } from '../localEdits.js';

describe('Local design changes',()=>{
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
