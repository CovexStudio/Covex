import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  RECORD_BACKOFF_MS, RECORD_GENESIS_PATH, classifyRecordReply, recordGenesisDeploy, recordMessage,
} from '../genesisDeployRecord.js';

const TX = 'ab'.repeat(32);
const REDEEM = '20' + 'cd'.repeat(32) + 'ac';
const answers = (list) => {
  const calls = [];
  const post = async (path, body) => { calls.push({ path, body }); const a = list[Math.min(calls.length - 1, list.length - 1)]; if (a instanceof Error) throw a; return a; };
  return { post, calls };
};
const waits = [];
const sleep = async (ms) => { waits.push(ms); };
const ok = { ok: true, status: 200, body: { success: true, classification_source: 'deploy-record' } };

describe('classifyRecordReply', () => {
  it('takes 200 with success as done', () => {
    expect(classifyRecordReply(200, { success: true })).toBe('done');
    expect(classifyRecordReply(200, { success: false })).toBe('retry');
  });
  it('waits on the node and index catching up', () => {
    expect(classifyRecordReply(409, { error: 'That coin is not unspent at the address of this redeem. Record right after the deploy is accepted.' })).toBe('retry');
    expect(classifyRecordReply(503, { error: 'Who funded this transaction cannot be read right now: index answered 404 Not Found' })).toBe('retry');
    expect(classifyRecordReply(0, null)).toBe('retry');
    expect(classifyRecordReply(502, null)).toBe('retry');
    expect(classifyRecordReply(429, null)).toBe('retry');
  });
  it('stops on answers that waiting cannot change', () => {
    expect(classifyRecordReply(400, { error: 'redeem_hex must be hex.' })).toBe('stop');
    expect(classifyRecordReply(404, {})).toBe('stop');
    expect(classifyRecordReply(409, { error: 'This coin was made by spending a script hash or covenant coin, so it is a successor, not a genesis.' })).toBe('stop');
    expect(classifyRecordReply(409, { error: 'That covenant id is already recorded as p2sh.' })).toBe('stop');
    expect(classifyRecordReply(409, { error: 'That coin belongs to a different covenant id.' })).toBe('stop');
  });
});

describe('recordGenesisDeploy', () => {
  it('posts the genesis to the record route and stops at the first yes', async () => {
    const { post, calls } = answers([ok]);
    const r = await recordGenesisDeploy({ genesisTxId: TX.toUpperCase(), redeemHex: `0x${REDEEM}`, post, sleep });
    expect(r).toMatchObject({ ok: true, attempts: 1, status: 200 });
    expect(calls).toEqual([{ path: RECORD_GENESIS_PATH, body: { genesis_tx_id: TX, outpoint_index: 0, redeem_hex: REDEEM } }]);
    expect(RECORD_GENESIS_PATH).toBe('/covenant/p2sh/record-genesis-deploy');
  });
  it('retries with a growing wait until the node and index catch up (the mainnet proof pattern 409, 503, 200)', async () => {
    waits.length = 0;
    const { post, calls } = answers([
      { ok: false, status: 409, body: { error: 'That coin is not unspent at the address of this redeem.' } },
      { ok: false, status: 503, body: { error: 'Who funded this transaction cannot be read right now: index answered 404 Not Found' } },
      ok,
    ]);
    const r = await recordGenesisDeploy({ genesisTxId: TX, redeemHex: REDEEM, post, sleep });
    expect(r.ok).toBe(true);
    expect(r.attempts).toBe(3);
    expect(calls).toHaveLength(3);
    expect(waits).toEqual([1500, 2500]);
    for (let i = 1; i < RECORD_BACKOFF_MS.length; i += 1) expect(RECORD_BACKOFF_MS[i]).toBeGreaterThanOrEqual(RECORD_BACKOFF_MS[i - 1]);
  });
  it('treats a thrown network error as not yet and keeps trying', async () => {
    waits.length = 0;
    const { post } = answers([new Error('Failed to fetch'), ok]);
    const r = await recordGenesisDeploy({ genesisTxId: TX, redeemHex: REDEEM, post, sleep });
    expect(r).toMatchObject({ ok: true, attempts: 2 });
  });
  it('does not retry a final refusal', async () => {
    waits.length = 0;
    const { post, calls } = answers([{ ok: false, status: 409, body: { error: 'This coin was made by spending a script hash or covenant coin, so it is a successor, not a genesis.' } }]);
    const r = await recordGenesisDeploy({ genesisTxId: TX, redeemHex: REDEEM, post, sleep });
    expect(r).toMatchObject({ ok: false, attempts: 1, status: 409 });
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
  });
  it('gives up after the last wait and reports how often it tried', async () => {
    waits.length = 0;
    const { post, calls } = answers([{ ok: false, status: 503, body: { error: 'storage unavailable' } }]);
    const r = await recordGenesisDeploy({ genesisTxId: TX, redeemHex: REDEEM, post, sleep });
    expect(r).toMatchObject({ ok: false, status: 503, error: 'storage unavailable', attempts: RECORD_BACKOFF_MS.length + 1 });
    expect(calls).toHaveLength(RECORD_BACKOFF_MS.length + 1);
    expect(waits).toEqual([...RECORD_BACKOFF_MS]);
  });
  it('refuses to call the server with no transaction id or script, and never throws', async () => {
    const { post, calls } = answers([ok]);
    expect(await recordGenesisDeploy({ genesisTxId: 'nope', redeemHex: REDEEM, post, sleep })).toMatchObject({ ok: false, attempts: 0 });
    expect(await recordGenesisDeploy({ genesisTxId: TX, redeemHex: 'zz', post, sleep })).toMatchObject({ ok: false, attempts: 0 });
    expect(await recordGenesisDeploy({})).toMatchObject({ ok: false });
    expect(calls).toHaveLength(0);
  });
  it('a listener that throws does not stop the record', async () => {
    const { post } = answers([ok]);
    const r = await recordGenesisDeploy({ genesisTxId: TX, redeemHex: REDEEM, post, sleep, onTry: () => { throw new Error('ui gone'); } });
    expect(r.ok).toBe(true);
  });
});

describe('recordMessage', () => {
  it('says plainly what happened', () => {
    expect(recordMessage({ ok: true })).toMatch(/Deploy record saved/);
    expect(recordMessage({ ok: false, status: 503, error: 'storage unavailable.' })).toMatch(/not saved the deploy record yet \(storage unavailable\)\. Nothing was lost/);
    expect(recordMessage({ ok: false, status: 409, error: 'successor, not a genesis' })).toMatch(/successor, not a deploy/);
    expect(recordMessage({ ok: false, status: 409, error: 'That covenant id is already recorded as p2sh.' })).toMatch(/Another deploy already has this covenant id/);
    expect(recordMessage({ ok: false, status: 400, error: 'redeem_hex must be hex.' })).toMatch(/did not save a deploy record\. redeem_hex must be hex\./);
    expect(recordMessage(null)).toMatch(/Nothing was lost/);
  });
  it('has no template voice or symbols', () => {
    const all = [recordMessage({ ok: true }), recordMessage({ ok: false, status: 503, error: 'x' }), recordMessage({ ok: false, status: 409, error: 'successor' })].join(' ');
    expect(all).not.toMatch(/[\u2014\u2013\u2728\u2705\u274c]|seamless|leverage|unlock|supercharge|!/i);
  });
});

describe('PublishEvent wiring', () => {
  const src = readFileSync(fileURLToPath(new URL('../../components/PublishEvent.jsx', import.meta.url)), 'utf8');
  it('records the deploy after the genesis broadcast, in parallel with registering, and never fails the publish for it', () => {
    expect(src).toContain("from '../lib/genesisDeployRecord.js'");
    const sent = src.indexOf("const txid = s.body?.transaction_id");
    const start = src.indexOf('const recording = recordGenesisDeploy(');
    const reg = src.indexOf("postJson('/events/publish/register'");
    const awaited = src.indexOf('await recording');
    expect(sent).toBeGreaterThan(0);
    expect(start).toBeGreaterThan(sent);
    expect(reg).toBeGreaterThan(start);
    expect(awaited).toBeGreaterThan(reg);
    expect(src).toContain('redeemHex: pre.redeem');
    expect(src).toContain('data-deploy-record');
    expect(src).toContain('Try the deploy record again');
  });
  it('hands the record the compiled redeem script, not the lock', () => {
    expect(src).toContain("redeem: String(r.body.script_hex || '').toLowerCase()");
  });
});
