// Device-local design projects never double as on-chain identifiers. No account,
// compile result, submission, origin permission or publication travels in the file.
import { encodeSource, decodeSource, sourceLabel } from '../sourceProject.js';
import { notifyDesignChange } from '../studioPresence.js';
import { checkedFlow } from './studioDraftScenes.js';
import { checkedInputs } from './studioDraftInputs.js';
import { sha256Hex } from './codec.js';
import { pathOk, typeOk, toBase64, magicProblem, videoBytesOk } from './bundle.js';

const schema = 'covex.studio.v1';
export const archiveLimit = 24 * 1024 * 1024;
const maxBytes = 12 * 1024 * 1024;
const enc = new TextEncoder();
const digest = value => sha256Hex(enc.encode(JSON.stringify(value)));
const ensure = (ok, message) => { if (!ok) throw Error(message); };
const fields = (item, keys) => item && typeof item === 'object' &&
  !Array.isArray(item) && Object.keys(item).length === keys.length && keys.every(k => Object.hasOwn(item,k));

export const isLocalProject = id => typeof id === 'string' && /^local-[a-f0-9]{32}$/.test(id);
export function projectId() {
  const id = crypto.getRandomValues(new Uint8Array(16));
  return 'local-' + Array.from(id, b => b.toString(16).padStart(2, '0')).join('');
}
export const projectLink = id => {
  ensure(isLocalProject(id), 'Invalid local project link.');
  return '/studio/w/' + id;
};
export function blankDesign(name = 'Untitled design') {
  return {
    name: sourceLabel(name) || 'Untitled design',
    program: { language: 'silverscript', source: '' },
    files: {
      'index.html': { text: '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <link rel="stylesheet" href="style.css">\n</head>\n<body>\n  <script src="app.js"></script>\n</body>\n</html>\n' },
      'style.css': { text: 'body { margin: 0; background: #080e13; color: #eef5f8; font-family: system-ui, sans-serif; }\n' },
      'app.js': { text: '' },
    },
  };
}

export function projectPath(path) {
  return typeof path === 'string' && pathOk(path) && typeOk(path) &&
    !path.split('/').some(s => s.startsWith('.') || ['constructor','prototype','__proto__'].includes(s));
}
function publicFile(path, file) {
  ensure(projectPath(path), 'Use relative project paths with supported file types.');
  const binary = Object.hasOwn(file, 'bytes');
  const bytes = binary ? file.bytes : enc.encode(file.text);
  ensure(bytes instanceof Uint8Array && bytes.length <= maxBytes, 'Keep each local file within 12 MiB.');
  if (binary) {
    ensure(!/\.(?:html?|js|mjs|css|json|md|txt|svg|xml|csv)$/i.test(path) && !magicProblem(path,bytes) &&
      videoBytesOk(path,bytes), 'Check the file type and content of ' + path + '.');
  } else {
    ensure(typeof file.text === 'string' && !/[\0\uD800-\uDFFF]/u.test(file.text), 'Use UTF-8 text in ' + path + '.');
    ensure(!/-----BEGIN (?:\w+ )*PRIVATE KEY-----|\b(?:private[_ -]?key|mnemonic|recovery[_ -]?phrase|seed[_ -]?phrase|api[_ -]?key|access[_ -]?token)["']?\s*[:=]/i.test(file.text),
      'Remove private material from ' + path + ' before exporting.');
  }
  return { path, encoding: binary ? 'base64' : 'utf8', data: binary ? toBase64(bytes) : file.text };
}
function checkFiles(records) {
  ensure(Array.isArray(records) && records.length > 0 && records.length <= 256, 'Use 1 to 256 files in a local project.');
  const names = new Set();
  for (const record of records) {
    const path = record?.path;
    ensure(projectPath(path) && !names.has(path.toLowerCase()), 'Check for duplicate or invalid project file paths.');
    names.add(path.toLowerCase());
  }
  ensure(records.some(r => r.path === 'index.html'), 'A project needs an index.html file.');
}

export function exportDesign({ name, program, files, flow }) {
  const source = JSON.parse(encodeSource({ network:'mainnet', name, language:program.language, source:program.source }));
  const records = Object.entries(files).map(([path,file]) => publicFile(path,file));
  checkFiles(records);
  const payload = { format:schema, source, files:records };
  if (program.inputs !== undefined) payload.inputs=checkedInputs(program.inputs);
  if (flow !== undefined) payload.flow=checkedFlow(flow);
  const encoded = JSON.stringify({ ...payload, sha256:digest(payload) });
  ensure(enc.encode(encoded).length <= archiveLimit, 'The project exceeds 24 MiB. Download large assets separately.');
  return encoded;
}

export function importDesign(text) {
  ensure(typeof text === 'string' && text.length <= archiveLimit && enc.encode(text).length <= archiveLimit, 'Choose a Studio project up to 24 MiB.');
  let obj;
  try { obj=JSON.parse(text); } catch { throw Error('Choose a valid Studio project JSON file.'); }
  const inputs = obj?.inputs === undefined ? {} : {inputs:checkedInputs(obj.inputs)};
  const flow = obj?.flow === undefined ? {} : {flow:checkedFlow(obj.flow)};
  ensure(fields(obj, ['format','source','files','sha256',...Object.keys(inputs),...Object.keys(flow)]) && obj.format === schema, 'Choose a version 1 Studio project.');
  const {format, source, files, sha256} = obj;
  checkFiles(files);
  ensure(sha256 === digest({format,source,files,...inputs,...flow}), 'Project checksum mismatch. Keep the original file and check your copy.');
  const program = decodeSource(JSON.stringify(source),'mainnet');
  ensure(!program.page && !program.states && !program.witness, 'Use Build for additional source project fields.');
  const result = blankDesign(program.name);
  Object.assign(result,flow);
  result.program = { language: program.language, source:program.source,...inputs };
  result.files = Object.fromEntries(files.map(row => {
    ensure(fields(row,['path','encoding','data']) && typeof row.data === 'string' &&
      ['utf8','base64'].includes(row.encoding), 'Malformed project file.');
    let file;
    if (row.encoding === 'utf8') file={text:row.data};
    else {
      try { file={bytes:Uint8Array.from(atob(row.data), c=>c.charCodeAt(0))}; }
      catch { throw Error('Malformed project asset.'); }
    }
    const normalized = publicFile(row.path,file);
    ensure(normalized.data === row.data, 'Malformed project asset encoding.');
    return [row.path,file];
  }));
  return result;
}

// One read/write transaction checks the revision and commits the snapshot, previous
// good version, and picker entry. A failed quota check rolls back all three stores.
async function withStore(mode, action) {
  const db = await new Promise((resolve,reject) => {
    const req = indexedDB.open('covex.studio.local', 1);
    let blocked = false;
    req.onblocked = () => {
      blocked = true;
      reject(Error('Project storage is open in another tab. Close that tab and try again.'));
    };
    req.onupgradeneeded = () => {
      if (blocked) { req.transaction.abort(); return; }
      for (const name of ['current','previous','index']) req.result.createObjectStore(name);
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      if (blocked) req.result.close();
      else resolve(req.result);
    };
  });
  return new Promise((resolve,reject) => {
    let transaction;
    try { transaction = db.transaction(['current','previous','index'],mode); }
    finally { db.close(); }
    let result, failure;
    transaction.onabort = () => reject(failure || transaction.error || Error('Save interrupted.'));
    transaction.oncomplete = () => resolve(result);
    const fail = error => {
      failure=error;
      try { transaction.abort(); } catch { /* Already aborted by the browser. */ }
    };
    try { action(transaction, value => { result=value; }, fail); }
    catch (error) { fail(error); }
  });
}
export function localDesigns() {
  return withStore('readonly', (tx,done) => {
    const req = tx.objectStore('index').getAll();
    req.onsuccess = () => done(req.result.filter(item => isLocalProject(item?.id)).sort((a,b)=>b.modified-a.modified));
  });
}
export function loadDesign(id, previous=false) {
  ensure(isLocalProject(id), 'Invalid local project link.');
  return withStore('readonly', (tx,done) => {
    const req = tx.objectStore(previous?'previous':'current').get(id);
    req.onsuccess = () => done(req.result);
  });
}
// Request callbacks run after the transaction setup has returned. Convert
// synchronous storage exceptions inside those callbacks to the same rollback.
function changeRecord(id, action) {
  return withStore('readwrite',(tx,done,fail)=>{
    const current=tx.objectStore('current');
    const req=current.get(id);
    req.onsuccess=()=>{
      try { action(req.result,tx,current,done,fail); }
      catch (error) { fail(error); }
    };
  });
}
export function saveDesign(id, revision, design) {
  ensure(isLocalProject(id) && Number.isSafeInteger(revision) && revision>=0, 'Invalid project revision.');
  return changeRecord(id,(prior,tx,current,done,fail)=>{
    if ((prior ? prior.revision : 0) !== revision) {
      return fail(Object.assign(Error('Another tab changed this project. Save a copy to keep both versions.'), {code:'conflict'}));
    }
    const info={id,revision:revision+1,name:design.name,modified:Date.now()};
    if (prior) tx.objectStore('previous').put(prior,id);
    current.put({...info,design,review:prior?.review},id);
    tx.objectStore('index').put(info,id);
    done(info);
  }).then(info => revision === 0 ? notifyDesignChange(info) : info);
}

export async function createLocalDesign(design) {
  const id = projectId();
  await saveDesign(id, 0, design);
  return projectLink(id);
}

// A project gets one frozen Build intent. The UI can keep editing the design,
// but no competing tab can replace the snapshot or allocate a second handoff.
export function reserveDesignReview(id, revision, review) {
  ensure(isLocalProject(id) && Number.isSafeInteger(revision) && revision>0, 'Save before review.');
  return changeRecord(id,(record,tx,current,done,fail)=>{
    if (!record || record.revision!==revision) return fail(Error('The project changed. Save a copy or reopen it before review.'));
    if (record.review) return done(record.review);
    current.put({...record,review},id);
    done(review);
  });
}

// Delete only the selected local design. No funding journal, frozen Build copy,
// chain reference, project with a similar name or other wallet store participates.
export function removeDesign(id, revision, reviewId) {
  ensure(isLocalProject(id) && Number.isSafeInteger(revision) && revision>0, 'Invalid project revision.');
  return changeRecord(id,(prior,tx,current,done,fail)=>{
    if (!prior || prior.id !== id || prior.revision !== revision || (prior.review?.id ?? null) !== reviewId) {
      return fail(Error('The project or its Build review changed. Reopen it before removing this copy.'));
    }
    tx.objectStore('previous').delete(id);
    tx.objectStore('index').delete(id);
    current.delete(id);
    done(id);
  }).then(notifyDesignChange);
}
