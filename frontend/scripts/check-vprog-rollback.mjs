// Offline-only upgrade rehearsal. Each phase starts in a fresh Node process.
// There is no operator input, wallet, network or production activation path.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { recordIntent, replay, treasury } from '../src/lib/vprogModel.js';
import { appendStep, buildKit, openKit, replayKit, termsFor } from '../src/lib/treasurySettlement.js';
import { assertOpcodeOperation } from '../src/lib/opcodePolicy.js';
import { vprogDenials } from '../src/lib/vprogPolicy.js';

// Studio's bundler imports this JSON directly. Supply only the type attribute
// required by Node 22 for that one file, without replacing any implementation.
const vectors = new URL('../src/lib/vprogVectors.json', import.meta.url).href;
const hook = registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    return result.url === vectors ? { ...result, importAttributes: { type:'json' } } : result;
  },
});
const { exportProject, importProject, inspectProject, sourceText } = await import('../src/lib/vprogProject.js');
hook.deregister();

function original() {
  const legacy = JSON.stringify({ schema:'covex.vprog.project.v0', kind:'vprog', title:'Council', source:sourceText(treasury) });
  const migrated = importProject(legacy);
  assert.equal(migrated.original, legacy);
  const draft = exportProject(migrated.project);
  const { build, trace } = inspectProject(importProject(draft).project);
  assert.equal(build.manifest.enabledForValue, false);
  assert.equal(trace.rights.canPay, false);
  const kit = buildKit();
  const terms = termsFor(replayKit(kit));
  assert.equal(kit.plan.program, build.manifest.schema);
  assert.equal(terms.amount, build.model.amount);
  const binding = {
    program:build.manifest.program, builder:build.manifest.builder, runtime:build.manifest.runtime,
    history:trace.head, inputs:kit.plan.inputs, output:terms.output, recipient:terms.recipient,
    fee:terms.fee, proofCost:terms.proofCost, quote:terms.revision, grant:terms.grant,
  };
  return { legacy, draft, binding };
}

function upgrade({ draft }) {
  const project = importProject(draft).project;
  const { build, trace } = inspectProject(project);
  const record = recordIntent(build, trace, { grantId:'042', votes:['Mira','Leo'] });
  const updated = exportProject({ ...project, records:[record] });
  let kit = buildKit();
  // Reserve once, then lose the delivery response and encounter a new quote.
  for (const action of ['review','submit','receipt','review','submit','reprice']) {
    kit = appendStep(kit, action, 1000 + kit.events.length);
  }
  return { project:updated, pending:JSON.stringify(kit), history:kit.checksum };
}

function recover(saved) {
  const project = importProject(saved.project).project;
  assert.equal(exportProject(project), saved.project);
  const { build, trace } = inspectProject(project);
  assert.equal(project.source, importProject(saved.draft).project.source);
  const revised = { ...project, source:sourceText({ ...treasury, amount:251 }) };
  assert.equal(inspectProject(revised).trace.stale, true);
  assert.deepEqual(trace.state, { available:750, reserved:250, processed:['042'] });
  assert.equal(trace.rights.canPay, false);
  assert.equal(trace.settled, false);
  const checkpoint = JSON.parse(saved.project).checkpoint;
  assert.deepEqual(replay(build, project.records, checkpoint), trace);
  const kit = openKit(saved.pending, { expectedHistory:saved.history });
  assert.throws(() => openKit(JSON.stringify(buildKit()), { expectedHistory:saved.history }), /History differs/);
  const state = replayKit(kit);
  assert.equal(state.exit, 'wait');
  assert.equal(state.reserved, trace.state.reserved);
  assert.equal(state.available, trace.state.available);
  assert.equal(state.pending.fee, 5);
  assert.equal(state.pending.proofCost, 7);
  assert.equal(termsFor(state).fee, 7);
  assert.equal(termsFor(state).proofCost, 9);
  for (const action of ['review','submit','cancel','invalidate']) {
    assert.throws(() => appendStep(kit, action, 2000), /no receipt/);
  }
  const historical = '01dba6';
  for (const operation of ['inspect','reconcile']) {
    assertOpcodeOperation(historical, { network:'mainnet', operation });
  }
  assert.throws(() => assertOpcodeOperation(historical, { network:'mainnet', operation:'fund' }), /historical/);
  const denied = Object.keys(vprogDenials).sort();
  for (const capability of denied) {
    assert.throws(() => appendStep(kit, capability, 2000), { code:'VPROG_DISABLED', capability });
  }
  // Recover the missing local record on a copy. Nothing is retried.
  const observed = appendStep(kit, 'receipt', 2000);
  assert.throws(() => appendStep(observed, 'receipt', 2001), /No unresolved submission/);
  assert.equal(JSON.stringify(kit), saved.pending);
  return { denied, observed:JSON.stringify(observed), wait:state, received:replayKit(observed) };
}

const phase = process.argv[2];
assert.equal(process.argv.length, 3);
const initial = original();
if (phase === 'prepare') {
  console.log(JSON.stringify(initial));
} else {
  assert.ok(phase === 'upgrade' || phase === 'recover');
  const saved = JSON.parse(readFileSync(0,'utf8'));
  // An older, internally valid export still cannot substitute for this run.
  assert.equal(saved.legacy, initial.legacy);
  assert.equal(saved.draft, initial.draft);
  console.log(JSON.stringify(phase === 'upgrade' ? upgrade(saved) : recover(saved)));
}
