import { describe, expect, it } from 'vitest';
import vectors from './vprogVectors.json';
import { evaluateGrant } from './treasuryExample.js';
import {
  treasury, buildModel, recordIntent, replay, checkpoint, reconcile, verifyTrace, guestAdapter,
} from './vprogModel.js';

const build = (overrides = {}) => buildModel(JSON.stringify({ ...treasury, ...overrides }));
const votes = ['Mira', 'Leo'];
const propose = (artifact, prior, grantId, selected = votes) => recordIntent(artifact, prior, { grantId, votes:selected });
const timeline = (artifact, ids) => ids.reduce((events,id) =>
  [...events, propose(artifact,replay(artifact,events),id)], []);

describe('VP2a • Community treasury', () => {
  for (const row of vectors.cases) {
    it(row.id, () => {
      const artifact = build({processed:row.processed_before});
      const start = replay(artifact, []);
      const first = propose(artifact, start, '042', row.reviewers);
      const result = replay(artifact, [first]);
      expect(start.state).toMatchObject({available:row.available_before,reserved:row.reserved_before});
      expect(result.state).toEqual({available:row.available_after,reserved:row.reserved_after,processed:row.processed_after?['042']:[]});
      expect(result.trace[0]).toMatchObject({accepted:row.accept,verdict:row.verdict});
      expect(result.state.available + result.state.reserved).toBe(1000);
      expect(evaluateGrant(row.reviewers,row.processed_before)).toMatchObject({
        accepted:row.accept,available:row.available_after,reserved:row.reserved_after,
      });
      const restored = replay(artifact, JSON.parse(JSON.stringify([first])));
      const next = propose(artifact,restored,'042',row.reviewers);
      expect(replay(artifact,[first,next]).state).toEqual(result.state);
      expect(result).toMatchObject({native:false,settled:false,proved:false});
    });
  }
});

describe('VP2b • bounded fixture interpreter', () => {
  it('keeps build and runtime evidence separate from native, proof and settlement', () => {
    const artifact = build();
    expect(artifact.manifest).toMatchObject({native:false,enabledForValue:false,kind:'local-model'});
    expect(guestAdapter.reason).toMatch(/upstream/);
    const changed = structuredClone(artifact);
    changed.manifest.runtime = 'other-version';
    expect(() => replay(changed,[])).toThrow(/build changed/);
    expect(() => build({total:Number.MAX_SAFE_INTEGER+1})).toThrow(/integer/);
    expect(() => build({total:1e9+1})).toThrow(/budget/);
    expect(() => build({amount:-1})).toThrow(/positive/);
    expect(() => build({required:0})).toThrow(/approvals/);
    expect(() => build({reviewers:['Mira','mira']})).toThrow(/distinct/);
  });
  it('rejects duplicate, expired, changed, and out-of-scope commitments before writing',()=>{
    const artifact = build(), origin = replay(artifact,[]);
    const intent = propose(artifact,origin,'042');
    const changed = build({reviewers:['Mira','Sam','Kai']});
    const attempts = [
      ['duplicate', propose(artifact,origin,'042',['Mira','Mira','Leo'])],
      ['unauthorized',propose(artifact,origin,'042',['Mira','Sam'])],
      ['changed',{...intent,grantId:'099'}],
      ['changed',{...intent,amount:251}],
      ['expired',recordIntent(artifact,origin,{grantId:'042',votes,expires:0})],
    ];
    for (const [verdict,row] of attempts) {
      const current = replay(artifact,[row]);
      expect(current.state).toEqual(origin.state);
      expect(current.trace[0]).toMatchObject({accepted:false,verdict,writes:[]});
    }
    expect(replay(changed,[intent])).toMatchObject({stale:true,position:0});
  });
  it('matches an independent threshold and capacity evaluator under a fixed counterexample seed', () => {
    let seed = 90703;
    const random = n => (seed = Math.imul(1664525,seed)+1013904223 >>> 0) % n;
    for (let i=0; i<128; i++) {
      const total = 100 + random(5000), amount = 1 + random(total), required = 1 + random(3);
      const artifact = build({total,amount,required});
      const selected = treasury.reviewers.filter(() => random(3)>0);
      const records = [];
      const reserved = new Set();
      for (let j=0; j<5; j++) {
        const grantId = String(random(4));
        records.push(propose(artifact,replay(artifact,records),grantId,selected));
        if (selected.length >= required && (reserved.size+1)*amount <= total) reserved.add(grantId);
      }
      const result = replay(artifact,records);
      expect(result.state, 'seed 90703 run '+i).toEqual({
        available:total-reserved.size*amount,reserved:reserved.size*amount,processed:[...reserved],
      });
    }
  });
  it('serializes competing requests for the last allocation and rejects a missing segment', () => {
    const artifact = build({total:250});
    const rows = timeline(artifact,['alpha','bravo']);
    const trace = replay(artifact,rows);
    expect(trace.trace.map(s=>s.verdict)).toEqual(['accepted','insufficient']);
    expect(trace.state).toEqual({reserved:250,available:0,processed:['alpha']});
    expect(replay(artifact,rows.toReversed())).toMatchObject({stale:true,position:0});
    expect(() => verifyTrace(artifact,rows.toReversed(),trace)).toThrow(/stale/);
    expect(() => replay(artifact,Array(65).fill(rows[0]))).toThrow(/64/);
  });
});

describe('VP3 • trusted prefix, restart and suffix replacement',()=>{
  const artifact = build();
  const records = timeline(artifact,['042','043','044','045']);
  const before = replay(artifact,records);
  it('rederives each checkpoint from its complete prefix and rejects state substitution',()=>{
    for (let position=0;position<=records.length;position++) {
      const prefix = replay(artifact,records.slice(0,position));
      const saved = JSON.parse(JSON.stringify(checkpoint(prefix)));
      expect(replay(build(),structuredClone(records),saved)).toEqual(before);
      saved.state.available++;
      expect(() => replay(artifact,records,saved)).toThrow(/checkpoint/);
    }
    expect(replay(artifact,[records[0],records[2]])).toMatchObject({stale:true,position:1,state:before.trace[0].after});
  });
  it('replaces a fork once, reports undo records and denies cross-lane or mismatched history',()=>{
    const fork = timeline(artifact,['042','043','046']);
    const result = reconcile(artifact,before,[...fork,fork.at(-1)]);
    expect(result.current).toEqual(replay(artifact,fork));
    expect(result.undo).toEqual([before.trace[3].undo,before.trace[2].undo]);
    expect(result.suffix).toHaveLength(1);
    expect(result.invalidateDependencies).toBe(true);
    expect(result.invalidated).toHaveLength(2);
    expect(() => verifyTrace(artifact,fork,before)).toThrow(/stale/);
    for(const bad of [{lane:'other'},{program:'other'},{network:'mainnet'},{action:'settle'},{parent:'fork'}]) {
      const denied = reconcile(artifact,before,[fork[0],{...fork[1],...bad}]);
      expect(denied.current).toMatchObject({position:1,stale:true,settled:false});
    }
    expect(before.position).toBe(4);
  });
});
