import { describe, expect, it, vi } from 'vitest';
import { readSpendFile, readSpendPlan, compileSpendSource } from '../spendImport.js';
import { encodeSource } from '../../sourceProject.js';
import { inspectRedeem } from '../../spendLookup.js';

const file = (name, value) => new File([value],name);
const external = { language:'silverscript', source:'contract Gift() { entrypoint function give() { require(true); } }' };

describe('local external spend import', () => {
  it.each([
    ['public.asm','OP_1','51'],
    ['redeem.hex','0x03 ff 00 51','03ff0051'],
    ['redeem.bin',new Uint8Array([3,255,0,81]),'03ff0051'],
    ['script.json',encodeSource({ language:'script', name:'raw', source:'OP_1', network:'mainnet' }),'51'],
  ])('preserves the redeem bytes and lock of %s', async (name, text, expected) => {
    const { record } = await readSpendFile(file(name,text));
    expect(record.redeem_hex).toBe(expected);
    expect(record.script_public_key).toBe(inspectRedeem(expected).script);
  });

  it.each([
    ['external.pskt','pskt'],
    ['external.json','{"global":{},"inputs":[]}'],
    ['transport.PSKB','PSKB5b5d'],
    ['bundle.json','[{"global":{},"inputs":[],"outputs":[]}]'],
    ['wrapped.json','{"state":"Signer","payload":{"global":{},"inputs":[],"outputs":[]}}'],
    ['reply.json','{"id":"abc","signedJson":"{}"}'],
    ['signed.json','{"txJsonString":"{}"}'],
    ['raw.json','{"version":1,"inputs":[{"utxo":{}}]}'],
  ])('detects %s before attempting a lossy PSKT conversion', async (name,text) => {
    await expect(readSpendFile(file(name,text))).rejects.toThrow(/PSKT.*Co-sign/);
  });

  it('recognizes PSKB transport in pasted text and never treats the first item as a spend', () => {
    const inner = { global:{ txVersion:1 }, inputs:[], outputs:[] };
    const transport = 'PSKB'+Buffer.from(JSON.stringify([inner, inner])).toString('hex');
    for (const text of [transport, JSON.stringify(transport), Buffer.from(transport).toString('hex')]) {
      expect(() => readSpendPlan(text)).toThrow(/PSKT.*Co-sign/);
    }
    const plan = { entry:'PSKB', inputs:[], payload_hex:Buffer.from(transport).toString('hex') };
    expect(readSpendPlan(JSON.stringify(plan))).toEqual(plan);
  });

  it('preserves the original ordered file and refuses ambiguous values', async () => {
    const text=' { "inputs": [], "lock_time": "18446744073709551615" }\n';
    expect((await readSpendFile(file('external.json',text))).text).toBe(text);
    expect(() => readSpendPlan('{"inputs":[],"inputs":[1]}')).toThrow(/Duplicate/);
    expect(() => readSpendPlan('{"inputs":[],"lock_time":9007199254740993}')).toThrow(/exact/);
    await expect(readSpendFile(file('broken.hex','1 2'))).rejects.toThrow();
  });

  it('reads source locally and checks the public compiler reply separately', async () => {
    const { source } = await readSpendFile(file('public.sil',external.source));
    expect(source).toEqual(external);
    const fetchImpl = vi.fn(async (_url, init) => {
      expect(init.credentials).toBe('omit');
      expect(JSON.parse(init.body)).toEqual({ source:external.source, constructor_args:[] });
      return Response.json({ success:true, script_hex:'51', p2sh_script_hex:inspectRedeem('51').script });
    });
    await expect(compileSpendSource(source,'[{"private_key":"example"}]','',{ fetchImpl })).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
    const result = await compileSpendSource(source,'[]','',{ fetchImpl });
    expect(result.redeem_hex).toBe('51');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const mismatch = async () => Response.json({ success:true, script_hex:'51', p2sh_script_hex:'00' });
    await expect(compileSpendSource(source,'[]','',{ fetchImpl:mismatch })).rejects.toThrow(/mismatch/);
  });

  it('checks explicit actor selection', async () => {
    const { source } = await readSpendFile(file('public.arg','actor Send {}'));
    const fetchImpl = async () => Response.json({ success:true, script_hex:'51', argent:{ selected_actor:'Other' } });
    await expect(compileSpendSource(source,'[]','Send',{ fetchImpl })).rejects.toThrow(/actor/);
  });
});
