import { exportDesign, importDesign } from '../../lib/platform/studioDraftProject.js';
import { newDraftId, readDraftCovenant, saveDraftCovenant } from '../../lib/platform/studioDrafts.js';
import { localFiles, readDraft, saveLocalFiles } from './ideApi.js';
import { programFingerprint } from './localProgram.js';

export function freezeReview(design,inspection,revision) {
  if (!inspection?.script || inspection.language!=='silverscript' ||
      inspection.fingerprint!==programFingerprint(design.program)) {
    throw Error('Compile the current SilverScript source and constructor inputs before review.');
  }
  const archive=exportDesign(design);
  if (new TextEncoder().encode(archive).length>4*1024*1024) {
    throw Error('Build review needs a copy under 4 MiB. Export this design before reducing the assets in a new project.');
  }
  return {id:newDraftId(),archive,revision,inspection};
}

// Maintain the existing Build review and recovery path. Never rewrite a
// previously saved source, accepted record, submission marker, or page here.
export function resumeReview(review) {
  const {id,archive,inspection}=review;
  if (!/^[0-9a-f]{64}$/.test(id)) throw Error('The saved review link is unavailable.');
  const design=importDesign(archive);
  const target='/build?draft='+id;
  const prior=readDraftCovenant(id);
  const uncertain=localStorage.getItem('covex:studio-funding:'+id)!==null;
  if (uncertain || prior?.funded_as) return target;
  if (programFingerprint(design.program)!==inspection.fingerprint) throw Error('The saved review inputs changed.');
  if (!prior) {
    const drafts=JSON.parse(localStorage.getItem('covex:studio-drafts') ?? '[]');
    if (!Array.isArray(drafts) || drafts.length>=50 || drafts.some(d=>!/^[0-9a-f]{64}$/.test(d?.id))) {
      throw Error('Check your saved Build drafts. Export old work before adding a new review.');
    }
  }
  const page=readDraft(id,'');
  if (page) {
    const loaded=localFiles(page);
    const paths=Object.keys(design.files);
    const files=Object.fromEntries(paths.map(path=>[path,loaded[path]]));
    if (Object.keys(loaded).length!==paths.length || paths.some(path=>!files[path]) ||
        exportDesign({...design,files})!==archive) throw Error('The Build page changed. Check the original in Build before continuing.');
  } else if (prior || readDraft(id) || !saveLocalFiles(id,design.files,{name:design.name,summary:'',event_id:''})) {
    throw Error('Could not save an independent page for review. Your Studio project is unchanged.');
  }
  if (prior) {
    if (prior.source!==design.program.source || prior.artifact?.script_hex!==inspection.script ||
        JSON.stringify(prior.constructor_args)!==JSON.stringify(inspection.args)) {
      throw Error('The existing Build draft changed. Check your saved review in Build.');
    }
  } else if (!saveDraftCovenant({id,source:design.program.source,constructor_args:inspection.args,
    contract:inspection.contract,artifact:{language:'silverscript',script_hex:inspection.script}})) {
    throw Error('Could not save a separate Build review. Free browser storage or export the Studio project.');
  }
  return target;
}
