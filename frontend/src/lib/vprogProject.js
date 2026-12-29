import { readSpendJson } from './spendJson.js';
import { blank, treasury, buildModel, fingerprint, replay, readGraph, checkpoint, requireModel, MAX_EVENTS } from './vprogModel.js';
import vectors from './vprogVectors.json';

export const SCHEMA = 'covex.vprog.project.v1';
export const LIMIT = 512 * 1024;
const prefix = 'covex:studio-vprog:v1:';
export const tones = ['Mint', 'Amber', 'Blue'];
export const fields = ['available', 'reserved', 'processed'];
export const scenes = ['Current', 'Pending', 'Rejected', 'Disputed', 'Settled', 'Stale', 'Recovery'];
export const sampleName = 'Community treasury';
export const sourceText = model => JSON.stringify(model,null,2);
const exact = (object,keys) => object && Object.keys(object).length === keys.length && keys.every(k=>Object.hasOwn(object,k));
const short = (s,max=80) => typeof s === 'string' && s.length <= max;

export function createLocalProject(example = false) {
  const model = example ? treasury : blank;
  return {title:example ? sampleName : 'Untitled vProg', source:sourceText(model), records:[],
    scenario:{grantId:model.grantId,votes:[]},
    view:{heading:example ? 'Grant council' : 'Review request', label:'Review allocation', read:'available',
      intent:'review', tone:'Mint', scene:'Current'}};
}

export function inspectProject(project) {
  let graph = null, build = null;
  try {
    graph = readGraph(project.source);
    build = buildModel(project.source);
    const trace = replay(build,project.records);
    return {graph,build,trace,issue:trace.issue};
  } catch (error) {
    return {graph,build,trace:null,issue:error.message};
  }
}

function validateProject(project) {
  requireModel(exact(project,['title','source','records','scenario','view']) &&
    short(project.title) && short(project.source,16384) && Array.isArray(project.records) &&
    project.records.length <= MAX_EVENTS, 'Check the title, program and ordered history.');
  const {view,scenario} = project;
  requireModel(exact(view,['heading','label','read','intent','tone','scene']) &&
    short(view.heading) && short(view.label) && fields.includes(view.read) && tones.includes(view.tone) &&
    ['review','inspect'].includes(view.intent) && scenes.includes(view.scene), 'Unsupported interface. Keep the original file.');
  requireModel(exact(scenario,['grantId','votes']) && short(scenario.grantId,32) &&
    Array.isArray(scenario.votes) && scenario.votes.length <= 8 &&
    scenario.votes.every(s=>short(s,32)), 'Check the scenario inputs.');
}

function bundle(project) {
  validateProject(project);
  const {graph,build,trace} = inspectProject(project);
  const complete = trace && !trace.stale;
  const proof = {native:false,verified:false,settled:false};
  const context = {kind:'vprog',schema:SCHEMA,project,visual:graph,manifest:build?.manifest ?? null,
    vectors,checkpoint:complete ? checkpoint(trace) : null,
    recovery:{origin:trace?.origin ?? null,history:complete ? trace.head : null,proof}};
  return {...context,digest:fingerprint(context)};
}

export function exportProject(project) {
  const raw = JSON.stringify(bundle(project));
  requireModel(new TextEncoder().encode(raw).length <= LIMIT,'This project exceeds 512 KiB. Reduce the replay history.');
  return raw;
}

// Unknown versions are kept as the original input, byte-for-byte, with no
// interpreted interface or program. Known records are independently rebuilt.
export function importProject(raw) {
  requireModel(short(raw,LIMIT) && new TextEncoder().encode(raw).length <= LIMIT,'Select a file up to 512 KiB.');
  let document;
  try { document = JSON.parse(raw); } catch { throw new Error('Select a vProg JSON project.'); }
  requireModel(document?.kind === 'vprog' && typeof document.schema === 'string', 'Select a local vProg project.');
  if (document.schema !== SCHEMA && document.schema !== 'covex.vprog.project.v0') {
    return {opaque:raw,reason:'This project version is unsupported. Export the original file to keep it intact.'};
  }
  document = readSpendJson(raw,LIMIT);
  if (document.schema === 'covex.vprog.project.v0') {
    if (!exact(document,['schema','kind','title','source']) || !short(document.title) || !short(document.source,16384)) {
      return {opaque:raw,reason:'Unrecognized legacy fields. Export the original file.'};
    }
    const project = {...createLocalProject(),title:document.title,source:document.source};
    const graph = inspectProject(project).graph;
    project.scenario.grantId = graph?.grantId || '';
    return {project,original:raw,reason:'Opened a separate v1 copy. The original source is unchanged.'};
  }
  const rebuilt = bundle(document.project);
  requireModel(fingerprint(rebuilt) === fingerprint(document),
    'The file does not match its program, interface or checkpoint. Keep the original and restore a matching export.');
  return {project:document.project};
}

export function previewIntent(project) {
  validateProject(project);
  const {trace} = inspectProject(project);
  requireModel(trace && !trace.stale && project.view.scene === 'Current',
    'Return to Current with a valid model to inspect an intent.');
  // The host can only change its own selected panel. There is no message
  // listener, iframe execution, transaction, network or wallet capability.
  return project.view.intent === 'inspect' ? 'State Explorer' : 'Simulator';
}

export function exportTrace(project) {
  const {build,trace} = inspectProject(project);
  requireModel(trace && !trace.stale, 'Restore the correct program and history to export this trace.');
  return JSON.stringify({schema:'covex.vprog.replay.v1',manifest:build.manifest,ordered:project.records,
    checkpoint:checkpoint(trace),trace},null,2);
}

export const localId = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
function slot(id) {
  requireModel(localId(id),'Invalid local vProg ID.');
  return prefix + id;
}
export function readLocal(id, storage = globalThis.localStorage) {
  const raw = storage.getItem(slot(id));
  requireModel(raw !== null, 'This local file is unavailable. Import a saved copy.');
  const loaded = importProject(raw);
  return {...loaded,id,revision:fingerprint(raw)};
}
export function listLocal(storage = globalThis.localStorage) {
  const rows = [];
  for (let i=0; i<storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(prefix)) continue;
    const id = key.slice(prefix.length);
    if (!localId(id)) continue;
    let title;
    try { title = readLocal(id,storage).project?.title; } catch { title = 'Check stored project'; }
    rows.push({id,title:title || 'Untitled vProg'});
  }
  return rows;
}

// One atomic value per draft. An import never chooses a storage key.
// Compare the previous bytes under an origin-wide lock before replacing it.
export async function saveLocal(project, {id,revision} = {}, storage = globalThis.localStorage, locks = globalThis.navigator?.locks) {
  requireModel(storage && locks?.request, 'Browser storage or locking unavailable. Export a file instead.');
  const raw = exportProject(project);
  const target = id || crypto.randomUUID().replaceAll('-','');
  const key = slot(target);
  return locks.request(key,{ifAvailable:true}, lock => {
    requireModel(lock,'Another tab is saving. Export your edits before trying again.');
    const previous = storage.getItem(key);
    requireModel(id ? previous !== null && fingerprint(previous) === revision : previous === null,
      'This draft changed in another tab. Save a separate copy or export your edits.');
    try {
      storage.setItem(key,raw);
      requireModel(storage.getItem(key) === raw, 'The saved copy could not be verified.');
    } catch (cause) {
      try {
        if (storage.getItem(key) === raw) {
          if (previous === null) storage.removeItem(key);
          else storage.setItem(key,previous);
        }
      } catch { /* Reopen and verify the stored version before another save. */ }
      throw new Error('Save interrupted. Export your edits and check the stored version.',{cause});
    }
    return {id:target,revision:fingerprint(raw)};
  });
}
