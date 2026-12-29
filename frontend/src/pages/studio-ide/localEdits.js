import { CSS_END, CSS_START, HTML_END, HTML_START, CANVAS_FILE, canvasHtml, canvasCss, canvasSvg, readCanvas } from './ideCanvas.js';
import { familyFromFile } from './fontConvert.js';
import { isFontFile } from './ideStyle.js';
import { saveDesign } from '../../lib/platform/studioDraftProject.js';

const markers = { 'index.html':[HTML_START,HTML_END], 'style.css':[CSS_START,CSS_END] };
export function editableRegion(path, text) {
  const pair = markers[path];
  if (!pair) return text;
  const [start,end] = pair;
  const a=text.indexOf(start), b=text.indexOf(end);
  if (a<0 && b<0) return '';
  if (a<0 || b<a || a!==text.lastIndexOf(start) || b!==text.lastIndexOf(end)) return text;
  return text.slice(a,b+end.length);
}

// If the previous canvas cannot reproduce a block exactly, do not overwrite it.
// This also protects imported files made by a different version of Studio.
export function protectedRegions(files) {
  const {doc} = readCanvas(files[CANVAS_FILE]?.text);
  const fonts=Object.keys(files).filter(path=>path.startsWith('assets/') && isFontFile(path)).sort()
    .map(path=>({path,family:familyFromFile(path)}))
    .filter(font=>doc.boards.page.items.some(item=>item.type==='text' && item.font.includes('"'+font.family+'"')));
  const known = {
    'index.html':canvasHtml(doc.boards.page),
    'style.css':canvasCss(doc.boards.page,fonts),
    'cover.svg':canvasSvg(doc.boards.cover).replace(/(<svg[^>]*>)/,'$1<!-- covex-canvas -->'),
  };
  return Object.keys(known).filter(path=>{
    const current=editableRegion(path, files[path]?.text || '');
    return current && current!==known[path];
  });
}

export function changeFile(project,path,file) {
  return {...project,files:{...project.files,[path]:file}};
}

// A replacement owns only its original edit. Local documents and their
// entries are immutable, so a newer reference means that part was edited.
export function undoReplacement(current, {kind, path, before, after}) {
  const conflict = 'There are newer edits here. Keep this version or export the earlier project to compare the two.';
  if (kind==='project' && current===after) return before;
  if (kind==='program' && current.program===after.program) return {...current,program:before.program};
  if (kind!=='file' || current.files[path]!==after.files[path]) throw Error(conflict);
  if (!Object.hasOwn(before.files,path)) {
    const files={...current.files};
    delete files[path];
    return {...current,files};
  }
  preflightFiles(current.files,[path]);
  return changeFile(current,path,before.files[path]);
}

// Canvas and hand-edited files must remain portable to case-insensitive disks.
// Check the entire gesture before recording any history or changing a file.
const canvasNames = new Set([CANVAS_FILE, 'index.html', 'style.css', 'cover.svg']);
export function preflightFiles(files, additions) {
  const paths = new Map(Object.keys(files).map(path=>[path.toLowerCase(),path]));
  for (const path of additions) {
    const key=path.toLowerCase();
    if (canvasNames.has(key) && path!==key) throw Error('This filename is reserved for '+key+'. Choose another name.');
    if (paths.has(key) && paths.get(key)!==path) throw Error('A file named '+paths.get(key)+' already exists. Save a copy and remove the conflicting file in Code before writing '+path+'.');
    for (const [other,name] of paths) {
      if (other.startsWith(key+'/') || key.startsWith(other+'/')) throw Error('The path '+path+' conflicts with '+name+'. Choose a different filename.');
    }
    paths.set(key,path);
  }
  if (paths.size>256) throw Error('This change would exceed 256 files. Remove an unused file in Code and try again.');
}

// One canvas gesture can update the board, HTML and CSS in one call stack.
// Starting a single transaction after the gesture keeps those files together.
export function editQueue(id, initial, report, persist = saveDesign) {
  let committed=initial.interrupted ? null : initial.design, latest=initial.design, revision=initial.revision;
  let running=null, interrupted=!!initial.interrupted;
  async function drain() {
    try {
      while (latest!==committed) {
        const snapshot=latest;
        const result=await persist(id, revision, snapshot);
        committed=snapshot;
        revision=result.revision;
      }
      report('saved');
      return true;
    } catch (reason) {
      interrupted=true;
      report(reason.code==='conflict' ? 'conflict' : 'error');
      return false;
    } finally { running=null; }
  }
  function flush() {
    if (!running) running=Promise.resolve().then(drain);
    return running;
  }
  return {
    change(snapshot) {
      latest=snapshot;
      if (interrupted) return;
      report('saving');
      flush();
    },
    retry() {
      if (running) return running;
      interrupted=false;
      if (latest!==committed) report('saving');
      return flush();
    },
    settled:()=>running,
    unsaved:()=>latest!==committed,
    revision:()=>revision,
  };
}
