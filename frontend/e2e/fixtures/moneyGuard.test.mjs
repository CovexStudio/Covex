import assert from 'node:assert/strict';
import test from 'node:test';
import {classifyRequest, FATAL_VERDICTS} from './moneyGuard.js';
import {stubBackend} from './apiStubs.js';
const host = 'http://127.0.0.1:8080';
const decision = (path, method='GET') => classifyRequest(path.startsWith('/') ? host+path : path, method, {allowOrigins:[host]}).verdict;
test('public documents and scripts only use the pinned origin', () => {
  for (const path of ['/roadmap','/pricing','/assets/signed-example.js','/api/tiers']) assert.equal(decision(path),'allow');
  for (const path of ['http://127.0.0.1:8081/','https://example.invalid','file:///tmp/fixture','http://name@127.0.0.1:8080/']) assert.notEqual(decision(path),'allow');
});
test('refuse issuance, approvals, encoded paths, financial endpoints and ordinary mutations', () => {
  for (const path of ['/broadcast','/covenant/broadcast','/api/claim/challenge/a','/api/profile/name-challenge/a','/api/broadcast','/api/%62roadcast','/api/covenant/p2sh/submit-signed','/api/tier-intents','/api/auth-session','/api/platform/pending/a/signatures']) {
    assert.ok(FATAL_VERDICTS.has(decision(path)));
    assert.equal(FATAL_VERDICTS.has(decision(path,'POST')),true);
    assert.notEqual(decision(path,'POST'),'write');
  }
  for(const method of ['PUT','DELETE','PATCH','POST']) {
    assert.equal(decision('/api/data',method),'write');
    assert.equal(decision('https://example.invalid/api',method),'untrusted-write');
  }
});
test('fixtures require loopback and cannot intercept financial requests',async()=>{
  await assert.rejects(stubBackend({},'https://example.invalid'),/Loopback/);
  let dispatch;
  await stubBackend({route:(_,callback)=>{dispatch=callback;}},host);
  for(const [suffix,method] of [['/api/broadcast','POST'],['/api/claim/challenge/id','GET']]) {
    const result=await dispatch({request:()=>({url:()=>host+suffix,method:()=>method}),fallback:()=> 'guard'});
    assert.equal(result,'guard');
  }
});
