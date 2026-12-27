// Run from any directory. The sole input is the shipped public exercise.
// Results describe the local model only. There is no activation path here.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildModel, recordIntent, replay, treasury } from '../src/lib/vprogModel.js';
import { exportComparison, inspectReceipt, proofReadiness } from '../src/lib/vprogVerification.js';
import { vprogDenials } from '../src/lib/vprogPolicy.js';
import { appendStep, buildKit, openKit, replayKit } from '../src/lib/treasurySettlement.js';

assert.equal(process.argv.length,2,'This offline review accepts no arguments.');
const names = ['vProg.proofForValue','vProg.deposit','vProg.publishForValue','vProg.settlement','vProg.withdrawal'];
assert.deepEqual(Object.keys(vprogDenials).sort(),[...names].sort());
assert.equal(proofReadiness().enabled,false);
assert.equal(vprogDenials['vProg.proofForValue'].observed,proofReadiness().reason);
const source = JSON.stringify(treasury);
const guest = buildModel(source);
assert.equal(guest.manifest.native,false);
assert.equal(guest.manifest.enabledForValue,false);
const records = [recordIntent(guest,replay(guest,[]),{grantId:'042',votes:['Mira','Leo']})];
const model = replay(guest,records);
assert.equal(model.rights.canPay,false);
assert.equal(model.settled,false);
assert.equal(model.state.reserved,250);
const comparison = JSON.parse(exportComparison({source,records}));
comparison.providerClaim = 'success';
const inspected = inspectReceipt(JSON.stringify(comparison),{source,records});
assert.equal(inspected.matched,true);
for (const flag of ['verified','settled','enabledForValue']) assert.equal(inspected[flag],false);

const checker = fileURLToPath(new URL('../src/lib/treasuryExit.py',import.meta.url));
function independent(kit,expectedStatus) {
  const result = spawnSync('python3',['-I','-S',checker,'-'],{
    env:{},input:JSON.stringify(kit),encoding:'utf8',timeout:5000,
  });
  assert.equal(result.status,expectedStatus,result.error?.message || result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.realSettlement,false);
  return output;
}
const checks = [];
function check(kit,exit,figures) {
  const state = replayKit(kit);
  assert.equal(state.realSettlement,false);
  assert.equal(state.exit,exit);
  assert.deepEqual([state.available,state.reserved,state.recipient,state.fees,state.proofCosts],figures);
  const other = independent(kit,0);
  assert.equal(other.ok,true);
  for (const key of ['exit','available','reserved','recipient','fees','proofCosts','payee','pending','receipts'])
    assert.deepEqual(other[key],state[key]);
  const before = JSON.stringify(kit);
  for (const capability of names) {
    const policy = vprogDenials[capability];
    assert.equal(policy.enabled_for_new_value,false);
    for (const field of ['observed','owner','next_check']) assert.ok(policy[field]?.trim());
    assert.throws(()=>appendStep(kit,capability,2000),{code:'VPROG_DISABLED',capability});
  }
  assert.equal(JSON.stringify(kit),before);
  checks.push({exit,history:kit.checksum,denials:names.length,reserved:state.reserved,
    recipient:state.recipient,fees:state.fees,proofCosts:state.proofCosts});
}
let kit = buildKit();
function advance(...actions) {
  for (const action of actions) kit = appendStep(kit,action,1000+kit.events.length);
}
check(kit,'retain',[1000,0,0,0,0]);
advance('review','submit','receipt');
check(kit,'return',[750,250,0,3,0]);
const damaged = structuredClone(kit);
delete damaged.plan.inputs;
assert.throws(()=>openKit(JSON.stringify(damaged)),/Missing treasury inputs/);
const rejected = independent(damaged,1);
assert.equal(rejected.ok,false);
assert.equal(rejected.exit,null);
assert.match(rejected.error,/input/i);
advance('review','submit','reprice');
kit = openKit(JSON.stringify(kit));
const pending = replayKit(kit).pending;
assert.equal(pending.fee+pending.proofCost,12);
for (const action of ['submit','cancel','review','invalidate'])
  assert.throws(()=>appendStep(kit,action,2000),/no receipt/);
check(kit,'wait',[750,250,0,3,0]);
advance('receipt');
check(kit,'received',[750,0,250,8,7]);
advance('invalidate');
assert.equal(replayKit(kit).invalidated,true);
check(kit,'return',[750,250,0,8,7]);

console.log(JSON.stringify({
  schema:'covex.vprog.denials.v1', automatic_activation:false, restricted:vprogDenials,
  rehearsal:{
    program:guest.manifest.program,providerClaim:inspected.providerClaim,
    matched:inspected.matched,verified:inspected.verified,realSettlement:replayKit(kit).realSettlement,
    missingInputRejected:true,checks,
  },
},null,2));
