import { describe, it, expect, vi } from 'vitest';
import { pendingChain } from '../wallet/core/pendingChain.js';
import { transactionIdFor } from '../wallet/core/broadcast.js';
import { broadcast, restTransactionFromSigned } from './redeemer/covenantRedeemer.js';
import { postJson } from './gamePlay.js';

// Local mock transports only. Dropping the reply must leave exactly one
// discoverable reservation in the account that approved the request.
vi.mock('./kasSigner.js', () => ({
  requireKaspaWasm: async () => ({
    RpcClient: class {
      async connect() {}
      async getServerInfo() { return { networkId:'mainnet', isSynced:true }; }
      async submitTransaction() { throw new Error('dropped'); }
      async disconnect() {}
    },
    Resolver: class {},
  }),
}));
const alice = 'kaspa:qpesnkr4hedyj4qedmkpjf8k9pamfywfa249a7ehz05ekhhvw8vfjazlu3q6m';
const bob = 'kaspa:qp8junh7a32a374wkh7yrac9jl7x3sf4hl5pw3xvlvkpymutt3dus6zzy0xzf';
const lost = async () => { throw new Error('dropped'); };
function signed(index) {
  return { serializeToSafeJSON: () => ({
    version: 0,
    inputs: [{ transactionId:'cb'.repeat(32), index, sequence:'0', sigOpCount:1, signatureScript:'4101' }],
    outputs: [{ value:'4824500', scriptPublicKey:{ version:0, script:'20' + 'cd'.repeat(32) + 'ac' } }],
    lockTime:'0', subnetworkId:'0'.repeat(40), payload:'',
  }) };
}
const items = account => pendingChain.unresolved(account).map(row => row.id);
describe('Account receipts stay local to an explicit signer', () => {
  it.each([['REST', 1], ['direct node', 2]])('captures the %s request owner before awaiting the transport', async (transport, index) => {
    const tx = signed(index);
    const id = transactionIdFor(restTransactionFromSigned(tx));
    const opts = { accountAddress:alice, fetchImpl:lost, ...(index === 2 ? {restUrls:[]} : {}) };
    const pending = broadcast(tx, 'mainnet', opts);
    opts.accountAddress = bob;
    await expect(pending).rejects.toMatchObject({outcomeUnknown:true, txid:id});
    expect(items(alice)).toContain(id);
    expect(items(bob)).not.toContain(id);
    expect(items(null)).not.toContain(id);
  });
  it.each([[3, alice], [4, undefined]])('never infers game ownership from relay data (%i)', async (index, accountAddress) => {
    const body = { network:'mainnet', ...restTransactionFromSigned(signed(index)), source_addresses:[bob] };
    const id = transactionIdFor(body);
    const fetchImpl = vi.fn(lost);
    await expect(postJson('/covenant/broadcast', body, fetchImpl, {accountAddress})).rejects.toMatchObject({outcomeUnknown:true, txid:id});
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual(body);
    expect(items(accountAddress ?? null)).toContain(id);
    expect(items(bob)).not.toContain(id);
    expect(items(accountAddress ? null : alice)).not.toContain(id);
  });
});

describe('Chat receipts and event permissions', () => {
  const pid = 'dd'.repeat(32);
  const spend = index => ({ network:'mainnet', ...restTransactionFromSigned(signed(index)) });
  it('only takes ownership from a current trusted event permit', async () => {
    const {createEventDispatch} = await import('./platform/eventDispatch.js');
    const signal = new AbortController().signal;
    const submit = vi.fn(async () => ({}));
    const host = createEventDispatch({submit});
    const body = spend(6);
    host.release(body,signal,alice);
    await host.send({body,check_only:true,accountAddress:bob},signal);
    await host.send({body,accountAddress:bob},signal);
    expect(submit.mock.calls.map(([,options]) => options.accountAddress)).toEqual([alice,alice,alice]);
    expect(submit.mock.calls[2][0]).toEqual(body);
    await host.send({body,check_only:true,accountAddress:bob},signal);
    expect(submit.mock.calls[3][1].accountAddress).toBeUndefined();
  });
  it('distinguishes accepted but unindexed chat from a second payment request',async()=>{
    const {chatApi}=await import('./platform/chat/net.js');
    const body=spend(24);
    const id=transactionIdFor(body);
    const fetchImpl=vi.fn(async()=>Response.json({ok:true,txid:id,tx_id:id,indexed:false}));
    expect(await chatApi(pid,{fetchImpl}).send(body)).toEqual({txid:id,indexed:false,seq:null});
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
  it.each(['send','relay'])('checks wall-clock consent after reservation before %s',async method=>{
    const {chatApi}=await import('./platform/chat/net.js');
    const body=spend(method==='send'?25:26);
    const fetchImpl=vi.fn(lost);
    const beforeDispatch=vi.fn(()=>{ throw Object.assign(Error('Review expired'),{beforeDispatch:true}); });
    await expect(chatApi(pid,{fetchImpl})[method](body,{beforeDispatch})).rejects.toMatchObject({beforeDispatch:true});
    expect(beforeDispatch).toHaveBeenCalledOnce();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(items(null)).not.toContain(transactionIdFor(body));
  });
  const reply = (id, seq=1) => ({ok:true, txid:id, tx_id:id, seq});
  it.each(['wrong','extra','duplicate','interrupted','false','proxy','server','contradiction'])('guards a %s chat receipt against resubmission', async mode => {
    const {chatApi} = await import('./platform/chat/net.js');
    const body = spend(10+['wrong','extra','duplicate','interrupted','false','proxy','server','contradiction'].indexOf(mode));
    const id = transactionIdFor(body);
    const fetchImpl = vi.fn(async () => {
      if (mode === 'interrupted') throw new Error('dropped');
      if (mode === 'duplicate') return new Response('{"ok":false,' + JSON.stringify(reply(id)).slice(1));
      if (mode === 'proxy') return new Response('Busy', { status: 503 });
      if (mode === 'contradiction') return Response.json({ok:false,error:'rate',message:'The transaction may already have been submitted.'}, {status:429});
      if (mode === 'server') return Response.json({ok:false,error:'node',message:'Rejected transaction: duplicate',reply:{success:false,tx_id:null,error:'Rejected transaction: duplicate'}}, {status:400});
      const data = mode === 'wrong' ? reply('00'.repeat(32)) :
        mode === 'extra' ? {...reply(id),pending:true} : {...reply(id),ok:false};
      return Response.json(data);
    });
    const chat = chatApi(pid,{fetchImpl});
    for (let i=0; i<2; ++i) await expect(chat.send(body,{accountAddress:alice})).rejects.toMatchObject({outcomeUnknown:true, txid:id});
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(items(alice)).toContain(id);
    expect(items(null)).not.toContain(id);
  });
  it('checks a chat response against the original snapshot, keeping chat-key entries unbound', async () => {
    const {chatApi} = await import('./platform/chat/net.js');
    const body = spend(20);
    const id = transactionIdFor(body);
    const fetchImpl = vi.fn(async () => Response.json(reply(id,33)));
    const task = chatApi(pid,{fetchImpl}).send(body);
    body.transaction.outputs[0].amount = '9000';
    await expect(task).resolves.toEqual({txid:id,seq:33});
    const [url,init] = fetchImpl.mock.calls[0];
    expect(url).toContain('/platform/chat/'+pid+'/send');
    expect(init.redirect).toEqual('error');
    expect(JSON.parse(init.body)).toEqual({transaction:spend(20).transaction});
    expect(items(null)).not.toContain(id);
  });
  it('releases only an explicit pre-submission refusal or a typed node refusal', async () => {
    const {chatApi} = await import('./platform/chat/net.js');
    const body = spend(21);
    const id = transactionIdFor(body);
    const error = 'Rejected transaction: bad signature';
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(Response.json({ok:false,error:'rate',message:'one message per second per chat key'}, {status:429}))
      .mockResolvedValueOnce(Response.json({ok:false,error:'node',message:error,reply:{error,success:false,tx_id:null}}, {status:400}))
      .mockResolvedValueOnce(Response.json(reply(id)));
    const chat = chatApi(pid,{fetchImpl});
    await expect(chat.send(body)).rejects.toThrow(/rate|slow/i);
    await expect(chat.send(body)).rejects.toMatchObject({nodeVerdict:true});
    await expect(chat.send(body)).resolves.toEqual({txid:id,seq:1});
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
});

it('keeps name registration tied to the exact approved object and leaves a keyless reveal unbound', async () => {
  const {Registrar} = await import('@dotk/sdk-tx');
  const {createRegistrar, restFromTx} = await import('./dotkHall.js');
  const registrar = createRegistrar({address:alice, dotk:{ownerOf:() => ({})}});
  const tx = index => ({
    version:1,
    inputs:[{previousOutpoint:{transactionId:'db'.repeat(32),index},signatureScript:'51',sequence:0n,computeBudget:20}],
    outputs:[{value:100000000n,scriptVersion:0,scriptPublicKey:'20' + '22'.repeat(32) + 'ac'}],
    lockTime:0n,subnetworkId:'00'.repeat(20),
  });
  const a = tx(1), b = tx(2);
  const sdk = vi.spyOn(Registrar.prototype,'signedTx').mockResolvedValueOnce(a).mockResolvedValueOnce(b);
  const fetcher = vi.spyOn(globalThis,'fetch').mockImplementation(lost);
  try {
    const funded = await registrar.signedTx({request:{fundingInputs:[0]}});
    const reveal = await registrar.signedTx({request:{fundingInputs:[]}});
    for (const [transaction,owner] of [[reveal,null],[funded,alice]]) {
      const id = transactionIdFor(restFromTx(transaction));
      await expect(registrar.node.submit(transaction)).rejects.toMatchObject({outcomeUnknown:true, txid:id});
      expect(items(owner)).toContain(id);
      expect(items(owner ? null : alice)).not.toContain(id);
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally { sdk.mockRestore(); fetcher.mockRestore(); }
});
