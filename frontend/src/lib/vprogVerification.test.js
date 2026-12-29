import { describe, expect, it } from 'vitest';
import { buildModel, recordIntent, replay } from './vprogModel.js';
import { createLocalProject } from './vprogProject.js';
import { inspectReceipt, exportComparison, modelBinding, proofReadiness, RECEIPT_LIMIT } from './vprogVerification.js';

const project = createLocalProject(true);
const build = buildModel(project.source);
project.records.push(recordIntent(build, replay(build,[]), {grantId:'042',votes:['Mira','Leo']}));
const original = exportComparison(project);
function challenge(raw, input = project) {
  const verdict = inspectReceipt(raw,input);
  expect(verdict).toMatchObject({verified:false,settled:false,enabledForValue:false,raw});
  return verdict;
}
describe('VP4 independent receipt boundary', () => {
  it('distinguishes a matching local run from proof, even if a provider claims success', () => {
    for (const providerClaim of ['success','failure','unavailable','none']) {
      const raw = JSON.stringify({...JSON.parse(original),providerClaim});
      expect(challenge(raw)).toMatchObject({matched:true,providerClaim});
    }
    expect(proofReadiness().enabled).toBe(false);
  });
  it.each(Object.keys(modelBinding(project)))('invalidates a changed or missing %s', key => {
    const altered = JSON.parse(original);
    altered.binding[key] = 'changed';
    expect(challenge(JSON.stringify(altered)).matched).toBe(false);
    delete altered.binding[key];
    expect(challenge(JSON.stringify(altered)).matched).toBe(false);
  });
  it.each(['dev','proof','production','unrecognized',null])('rejects receipt kind %j', format => {
    expect(challenge(JSON.stringify({...JSON.parse(original),format})).matched).toBe(false);
  });
  it('preserves invalid records without rendering the provider claim as evidence', () => {
    for (const raw of [null, '{}', 'true','[]','{', ' '.repeat(RECEIPT_LIMIT+1),
      original.replace('{','{"format":"other",'),original.replace('{','{"verified":true,')]) {
      expect(challenge(raw).matched).toBe(false);
    }
  });
  it('invalidates the comparison after a rollback, substitution or stale reference', () => {
    expect(challenge(original,{...project,records:[]}).matched).toBe(false);
    expect(challenge(original,{...project,source:project.source+' '}).matched).toBe(false);
    expect(challenge(original,{...project,records:[{...project.records[0],parent:'orphan'}]}).matched).toBe(false);
  });
});
