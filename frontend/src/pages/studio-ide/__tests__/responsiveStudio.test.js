import { afterEach, expect, it, vi } from 'vitest';
import { readDraft, saveLocalFiles } from '../ideApi.js';
import { canvasCss, canvasHtml, emptyCanvas, newItem, readCanvas, writeCanvas } from '../ideCanvas.js';
import { emptyHistory, rememberCanvas, resumeCanvas } from '../ideCanvasHistory.js';
import { projectLibrary } from '../library.js';
import { changeArchive, readArchive, selectProjects } from '../projectGallery.js';

const id='98'.repeat(32);
const key='covex:studio-draft:'+id;
function storage() {
  const values = new Map();
  vi.stubGlobal('localStorage',{setItem:(k,v)=>values.set(k,v),getItem:k=>values.get(k)??null});
  return values;
}
afterEach(()=>vi.unstubAllGlobals());

it('shows only correctly scoped local drafts while retaining legacy designs',()=>{
  const values=storage();
  const files={'index.html':{text:'Existing design'}};
  expect(saveLocalFiles(id,files,{},'owner')).toBe(true);
  expect(readDraft(id,'owner').files['index.html']).toBe('Existing design');
  expect(readDraft(id,'other')).toBeNull();
  expect(saveLocalFiles(id,{}, {},'other')).toBe(false);
  expect(readDraft(id,'owner').files['index.html']).toBe('Existing design');
  values.set(key,JSON.stringify({network:'testnet',owner:'owner',files:{}}));
  expect(readDraft(id,'owner')).toBeNull();
  expect(saveLocalFiles(id,files,{},'owner')).toBe(false);
  values.set(key,JSON.stringify({meta:{covenant:{owner:'other'}},files:{}}));
  expect(readDraft(id,'owner')).toBeNull();
  values.set(key,JSON.stringify({files:{'index.html':'Legacy project'}}));
  expect(readDraft(id,'owner').files['index.html']).toBe('Legacy project');
  values.set(key,'invalid');
  expect(saveLocalFiles(id,files,{},'owner')).toBe(false);
  expect(values.get(key)).toBe('invalid');
});

it('keeps archive preferences per account and network without changing source projects',()=>{
  const values=storage();
  values.set(key,'existing data');
  expect(changeArchive('owner','mainnet',id,true)).toEqual(new Set([id]));
  expect(readArchive('other','mainnet').size).toBe(0);
  expect(readArchive('owner','testnet').size).toBe(0);
  expect(changeArchive('owner','mainnet','not-a-covenant',true)).toBeNull();
  expect(readArchive('owner','mainnet').has(id)).toBe(true);
  expect(changeArchive('owner','mainnet',id,false)).toEqual(new Set());
  expect(values.get(key)).toBe('existing data');
});

it('preserves independent publication, funding and last edit details',()=>{
  const event={id:'ab'.repeat(32),owner_address:'owner',created_at:1500,updated_at:1800,record:{name:'Example',roots:[{covenant_id:id}]}};
  const coin={covenant_id:id,txid:'43'.repeat(32),index:3,owner:'owner',submission:'confirmed',saved_at:1000000,sompi:'20000000'};
  const rows=projectLibrary('owner',[coin],[{cid:id,updated:1900}],[event]);
  expect(rows).toMatchObject([{id,kind:'Published',funding:'Funded',amount:'0.2 KAS',published:1500000,edited:1900000,created:1000000}]);
  const other={id:'fe'.repeat(32),kind:'Spent',name:'Old project',at:10};
  const all=[...rows,other];
  expect(selectProjects(all,'','Funded','at',new Set())).toEqual(rows);
  expect(selectProjects(all,event.id,'Published','at',new Set())).toEqual(rows);
  expect(selectProjects(all,coin.txid,'Archived','at',new Set([id]))).toEqual(rows);
  expect(selectProjects(all,'','','at',new Set([id]))[0]).toBe(other);
  expect(selectProjects(all,'','','at',new Set([id]))).toEqual([other]);
  expect(selectProjects(rows,'','','at',new Set([id]))).toEqual([]);
  expect(selectProjects(rows,'','Archived','at',new Set([id]))).toEqual(rows);
});

it('exports CSS conditions without leaving hidden links in keyboard order',()=>{
  const doc=emptyCanvas();
  const page=doc.boards.page;
  page.items=[
    newItem('text',page,{id:'phone',viewport:'compact',link:'info.html'}),
    newItem('text',page,{id:'wide',viewport:'wide'}),
    newItem('text',page,{id:'normal',viewport:'invalid'}),
  ];
  const clean=readCanvas(writeCanvas(doc)).doc.boards.page;
  expect(clean.items.map(x=>x.viewport)).toEqual(['compact','wide',undefined]);
  expect(canvasHtml(clean)).toContain('cvx-link-phone');
  expect(canvasCss(clean)).toContain('@media not all and (max-width: 600px) { .cvx-canvas .cvx-link-phone { display: none; } }');
  expect(canvasCss(clean)).toContain('@media (max-width: 600px) { .cvx-canvas .cvx-c-wide { display: none; } }');
  expect(canvasHtml(clean)).not.toContain('script');
});

it('resumes history across layout changes and discards stale edits on source replacement',()=>{
  const files={'index.html':{text:'<body/>'},'style.css':{text:'body {}'},'cover.svg':{text:''},'covex-canvas.json':{text:'{}'}};
  const state=rememberCanvas(files,emptyHistory(),'page',['title']);
  expect(resumeCanvas(state,{...files,'app.js':{text:'test'}})).toBe(state);
  for(const name of Object.keys(files))expect(resumeCanvas(state,{...files,[name]:{text:'changed'}})).toBeNull();
});
