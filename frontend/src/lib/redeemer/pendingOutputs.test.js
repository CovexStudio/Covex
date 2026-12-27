import { describe, it, expect, vi } from 'vitest';
import { schnorr } from '@noble/curves/secp256k1';
import { encodeKaspaAddress } from '../multiparty/kaspaAddress.js';
import { outputScriptForAddress } from './spendSighash.js';
import { blake2b256, emptyBoard, termsFrom, filledCount, buyBoard } from '../luckyKaspian.js';
import { kitAddress, publicKit } from '../luckyPlan.js';
import { buyPublishedRaffleTicket, walkRaffleLive } from '../rafflePageBuy.js';
import { signPsktWithKey } from '../../wallet/ext/signPskt.js';
import { broadcastTransaction, transactionIdFor } from '../../wallet/core/broadcast.js';
import { createPendingChain } from '../../wallet/core/pendingChain.js';
import { importDrawRecords, privateFile } from '../ticketRecovery.js';
import { createPendingOutputs } from './pendingOutputs.js';

function setup(n = 0) {
  const privateKey = schnorr.utils.randomPrivateKey();
  const pub = schnorr.getPublicKey(privateKey);
  const payerAddress = encodeKaspaAddress(pub);
  const scriptHex = outputScriptForAddress(payerAddress).scriptHex;
  const terms = termsFrom(pub, pub, blake2b256('test'), 565768305n);
  const kit = publicKit(terms, emptyBoard());
  const board = kitAddress(kit);
  const originTxId = (200+n).toString(16).repeat(32);
  const posts = [];
  const config = {
    kind:'raffle_lucky', originTxId, originAddress: board.address, publishedKit:kit, payerAddress,
    protect: vi.fn(async () => true),
    readDaa: async () => ({ state:'live', nowDaa:565768304, network:'mainnet', fetchedAtMs:Date.now() }),
    fetchUtxos: async address => {
      if (address === payerAddress) return [{txid:(100+n).toString(16).repeat(32),index:1,scriptHex,amountSompi:'600000000'}];
      if (address === board.address) return [{txid:originTxId,index:0,scriptHex:board.scriptHex,amountSompi:'200000000'}];
      return [];
    },
    signTransactionInputs: vi.fn((txJsonString, indexes) => signPsktWithKey({
      txJsonString, options:{ signInputs:indexes.map(index => ({index,sighashType:1})) }, privateKey,
    }).signedJson),
    broadcastTransaction: tx => broadcastTransaction(tx, {fetchImpl:async () => {
      posts.push(tx);
      return new Response(JSON.stringify({transactionId:transactionIdFor(tx)}));
    }}),
  };
  return {config, posts};
}

describe('Published board output reconciliation', () => {
  it('signs three rapid transitions with a stale index, consuming the exact new board and change', async () => {
    const {config,posts} = setup();
    let previous;
    for (let i=0;i<3;i++) {
      const result = await buyPublishedRaffleTicket(config);
      if (previous) {
        expect(posts[i].transaction.inputs.map(inp => inp.previousOutpoint)).toEqual([
          {transactionId:previous,index:0},{transactionId:previous,index:1},
        ]);
      }
      previous = result.id;
    }
    const walked = await walkRaffleLive(config);
    expect(walked.coin).toMatchObject({txid:previous, pending:true, amount:500000000n});
    expect(walked.view.pending).toBe(true);
    expect(filledCount(walked.board)).toBe(3);
    expect(config.signTransactionInputs).toHaveBeenCalledTimes(3);
    expect(posts).toHaveLength(3);
  });

  it('prevents a second review and a send when the coin changes during approval', async () => {
    const {config,posts} = setup(1);
    let release;
    const sign = config.signTransactionInputs;
    config.signTransactionInputs = (...args) => new Promise(resolve => { release = () => resolve(sign(...args)); });
    const first = buyPublishedRaffleTicket(config);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    await expect(buyPublishedRaffleTicket(config)).rejects.toThrow('already awaiting approval');
    // The same closure now sees the competing spend.
    const action = setup(2);
    const before = action.config.fetchUtxos;
    const original = action.config.signTransactionInputs;
    let spent = false;
    action.config.fetchUtxos = addr => spent && addr === action.config.originAddress ? [] : before(addr);
    action.config.signTransactionInputs = (...args) => { spent = true; return original(...args); };
    release();
    await first;
    expect(posts).toHaveLength(1);
    await expect(buyPublishedRaffleTicket(action.config)).rejects.toThrow('board changed');
    expect(action.posts).toHaveLength(0);
  });

  it('does not resurface the child of a parent invalidated by a collision', async () => {
    const {config, posts} = setup(4);
    await buyPublishedRaffleTicket(config);
    config.broadcastTransaction = tx => broadcastTransaction(tx, {
      fetchImpl: async () => new Response('missing outpoint', {status:400}),
    });
    await expect(buyPublishedRaffleTicket(config)).rejects.toMatchObject({code:'coin_moved'});
    await expect(walkRaffleLive(config)).rejects.toThrow('does not list a coin');
    expect(posts).toHaveLength(1);
  });

  it('ignores a late approval and never submits a transaction after timeout', async () => {
    const {config, posts} = setup(3);
    vi.useFakeTimers();
    try {
      let release;
      config.signTransactionInputs = () => new Promise(resolve => { release = resolve; });
      const failure = expect(buyPublishedRaffleTicket(config)).rejects.toThrow('expired');
      await vi.advanceTimersByTimeAsync(156000);
      await failure;
      release({});
      await vi.advanceTimersByTimeAsync(1000);
      expect(posts).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  });

  it('drops stale descendants after an inconsistent parent, and never restores pending authority', () => {
    const storage = { getItem(){return this.value;}, setItem(_, value){this.value=value;} };
    const chain = createPendingChain({storage});
    const board = createPendingOutputs({chain});
    const id = 'ab'.repeat(32), parent = '12'.repeat(32);
    const input = transactionId => ({previousOutpoint:{transactionId,index:0}});
    const output = {scriptPublicKey:{version:0,scriptPublicKey:'51'},amount:'200000000'};
    chain.accepted(id,{inputs:[input(parent)],outputs:[output]});
    board.remember({txid:parent,index:0,scriptHex:'52'},id,0,'51',output.amount,{turn:2});
    const restored = createPendingOutputs({chain:createPendingChain({storage})});
    expect(restored.merge('51',[])).toEqual([]);
    expect(restored.merge('52',[{txid:parent,index:0,amountSompi:'1',scriptHex:'52'}])).toEqual([]);
    const current = {txid:id,index:0,amountSompi:output.amount,scriptHex:'51'};
    expect(restored.merge('51',[current])).toEqual([current]);
    expect(() => board.merge('51',[{...current,amountSompi:'1'}])).toThrow('changed');
    expect(board.merge('51',[])).toEqual([]);
    expect(board.next(parent,0,'52')).toBeNull();
  });
});

describe('indexed changes after several accepted spends', () => {
  it.each([{evicted:true}, {replaced:true}, {reorged:true}, {unspent:false}, {isSpent:true}, {isAccepted:false},
    {covenantId:'ef'.repeat(32)}, {amountSompi:'21'}, {scriptHex:'00'}])('drops the entire local branch on %j', flags => {
    const chain = createPendingChain();
    const board = createPendingOutputs({chain});
    const origin = '12'.repeat(32), first = '34'.repeat(32), next = '56'.repeat(32);
    function move(parent, id, previousScript, scriptHex, value) {
      chain.accepted(id, {inputs:[{previousOutpoint:{transactionId:parent, index:0}}],
        outputs:[{scriptPublicKey:{version:0, scriptPublicKey:scriptHex}, amount:String(value)}]});
      board.remember({txid:parent, index:0, scriptHex:previousScript, amount:BigInt(value - 10)}, id, 0, scriptHex, value, {value});
    }
    move(origin, first, '51', '52', 20);
    move(first, next, '52', '53', 30);
    expect(board.merge('53',[])).toMatchObject([{txid:next, pending:true}]);
    const ancestor = {txid:first, index:0, scriptHex:'52', amountSompi:'20'};
    expect(board.merge('52',[ancestor])).toEqual([]);
    expect(() => board.merge('52',[{...ancestor, ...flags}])).toThrow('changed');
    expect(board.merge('53',[])).toEqual([]);
    expect(board.next(origin,0,'51')).toBeNull();
    expect(board.next(first,0,'52')).toBeNull();
    // Being unable to see the child is not evidence that the first spend failed.
    expect(() => chain.assertAvailable([{transactionId:first,index:0}])).toThrow('already in use');
  });
});

describe('published raffle entry, recovery and last-seat competition', () => {
  it('secures an importable private reveal before signing and keeps it out of the public kit and wire', async () => {
    const {config, posts} = setup(10);
    const result = await buyPublishedRaffleTicket(config);
    expect(config.protect).toHaveBeenCalledOnce();
    expect(config.protect.mock.invocationCallOrder[0]).toBeLessThan(config.signTransactionInputs.mock.invocationCallOrder[0]);
    const [backup, quote] = config.protect.mock.calls[0];
    expect(quote.ticket).toBe(100000000n);
    expect(quote.debit).toBe(quote.ticket + quote.fee);
    expect(backup.seat).toBe(1);
    expect(backup.family).toBe('covex.lucky-kaspian.kit.v1');
    expect(importDrawRecords(privateFile([backup]),backup.family,result.nextKit)).toHaveLength(1);
    expect(JSON.stringify({ result, posts }).includes(backup.reveal)).toBe(false);
  });

  it.each(['declined','missing','displaced','expired','no score'])('does not open a wallet after %s backup or changed eligibility', async cause => {
    const {config, posts} = setup(11);
    const before = config.fetchUtxos;
    if (cause === 'missing') delete config.protect;
    if (cause === 'declined') config.protect = async () => false;
    if (cause === 'displaced') {
      let spent=false;
      config.fetchUtxos = a => spent && a === config.originAddress ? [] : before(a);
      config.protect = async () => { spent=true; return true; };
    }
    if (cause === 'expired') config.readDaa = async () => ({ state:'live', network:'mainnet', nowDaa:565768305, fetchedAtMs:Date.now() });
    if (cause === 'no score') config.readDaa = async () => null;
    await expect(buyPublishedRaffleTicket(config)).rejects.toThrow();
    expect(config.signTransactionInputs).not.toHaveBeenCalled();
    expect(posts).toHaveLength(0);
  });

  it('credits just the accepted actor for the final seat while the competing board changes', async () => {
    const alice = setup(12), bob = setup(13);
    const base=kitAddress(alice.config.publishedKit);
    let b=base.board;
    for(let i=0;i<49;i++) b=buyBoard(b,base.terms.creator,blake2b256('seat '+i));
    const kit=publicKit(base.terms,b);
    const board=kitAddress(kit);
    for(const {config} of [alice,bob]) {
      const read=config.fetchUtxos;
      Object.assign(config,{publishedKit:kit,originAddress:board.address,originTxId:alice.config.originTxId,
        fetchUtxos:async addr=>addr===board.address ? [{txid:config.originTxId,index:0,scriptHex:board.scriptHex,amountSompi:String(board.value)}] : read(addr)});
    }
    let release;
    alice.config.protect=()=>new Promise(resolve=>{release=resolve;});
    const first=buyPublishedRaffleTicket(alice.config);
    await vi.waitFor(()=>expect(release).toBeTypeOf('function'));
    await expect(buyPublishedRaffleTicket(bob.config)).rejects.toThrow('already awaiting approval');
    release(true);
    const accepted=await first;
    expect(filledCount(kitAddress(accepted.nextKit).board)).toBe(50);
    const fill=await walkRaffleLive({...bob.config, viewerAddress:bob.config.payerAddress});
    expect(fill.view.open).toBe(0);
    expect(fill.view.yours).toHaveLength(0);
    await expect(buyPublishedRaffleTicket(bob.config)).rejects.toThrow('full');
    expect(bob.config.signTransactionInputs).not.toHaveBeenCalled();
    expect(alice.posts).toHaveLength(1);
    expect(bob.posts).toHaveLength(0);
  });
});

describe('D2b output-specific continuation evidence',()=>{
  it('preserves independent siblings and clears moved continuations in every tab',async()=>{
    const store=new Map();
    const storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)};
    const locks={request:(_,options,work)=>work({})};
    const tab=()=>createPendingChain({storage,locks,requireDurable:true});
    const chain=tab(), board=createPendingOutputs({chain}), other=createPendingOutputs({chain:tab()});
    const id=n=>String(n).padStart(64,'0');
    const output={amount:'1000',scriptPublicKey:{version:0,scriptPublicKey:'51'}};
    const spend=(n,index=0)=>({inputs:[{previousOutpoint:{transactionId:id(n),index}}],outputs:[output]});
    await chain.submit(id(1),{...spend(0),outputs:[output,output]},async()=>true);
    for(const index of [0,1]){
      await chain.submit(id(index+2),spend(1,index),async()=>true);
      board.remember({txid:id(1),index,scriptHex:'51',amount:1000n},id(index+2),0,'51',1000,{index});
    }
    expect(board.merge('51',[]).map(c=>c.txid)).toEqual([id(2),id(3)]);
    const parent={txid:id(1),index:0,scriptHex:'51',amountSompi:'1000'};
    expect(()=>other.merge('51',[{...parent,isSpent:true}])).toThrow('changed');
    expect(board.next(id(1),0,'51')).toBeNull();
    expect(board.next(id(1),1,'51').txid).toBe(id(3));
    expect(board.merge('51',[]).map(c=>c.txid)).toEqual([id(3)]);
    expect(()=>other.merge('51',[{...parent,reorged:true}])).toThrow('changed');
    expect(board.next(id(1),1,'51')).toBeNull();
    expect(board.merge('51',[])).toEqual([]);
  });
});

describe('independent clients competing for one remaining raffle seat', () => {
  it.each([0,1])('credits only client %i and never retries the other signed request', async winner => {
    // Each client has its own pending-output and reservation modules. A tab
    // lock shared by both would stop the second request before this race.
    const host = kitAddress(setup(19).config.publishedKit);
    let initial = host.board;
    for (let i=0; i<49; i++) initial=buyBoard(initial,host.terms.creator,blake2b256('filled '+i));
    const kit = publicKit(host.terms,initial);
    const board = kitAddress(kit);
    const originTxId = 'c0'.repeat(32);
    const attempts = [];
    const clients = [];
    const unspent = new Map([[originTxId+':0',board.value]]);
    const gates = [Promise.withResolvers(),Promise.withResolvers()];
    let accepted;
    for (const actor of [0,1]) {
      vi.resetModules();
      const {buyPublishedRaffleTicket:buy, walkRaffleLive:walk} = await import('../rafflePageBuy.js');
      const {broadcastTransaction:relay} = await import('../../wallet/core/broadcast.js');
      const {config} = setup(20 + actor);
      const read=config.fetchUtxos;
      const [coin] = await read(config.payerAddress);
      const key = coin.txid+':'+coin.index;
      unspent.set(key,BigInt(coin.amountSompi));
      Object.assign(config, {
        publishedKit:kit, originAddress:board.address, originTxId,
        fetchUtxos:address => address === board.address ?
          [{txid:originTxId,index:0,scriptHex:board.scriptHex,amountSompi:String(board.value)}] : read(address),
        broadcastTransaction:(tx,opts) => relay(tx,{...opts,fetchImpl:async () => {
          attempts.push({actor,tx});
          await gates[actor].promise;
          const spent=tx.transaction.inputs.map(({previousOutpoint:p})=>p.transactionId+':'+p.index);
          if (!spent.every(point=>unspent.has(point))) return Response.json({error:'already spent'}, {status:400});
          const id=transactionIdFor(tx);
          spent.forEach(point=>unspent.delete(point));
          tx.transaction.outputs.forEach((out,index)=>unspent.set(id+':'+index,BigInt(out.amount)));
          accepted={actor,id,tx};
          return Response.json({transactionId:accepted.id});
        }}),
      });
      clients.push({buy,walk,config,key,coin});
    }

    const requests=clients.map(({config,buy})=>buy(config));
    const outcomes=Promise.allSettled(requests);
    const loser=1-winner;
    try {
      await vi.waitFor(()=>expect(attempts).toHaveLength(2),{timeout:4000});
      gates[winner].resolve();
      await requests[winner];
    } finally {
      gates[0].resolve();
      gates[1].resolve();
    }
    const replies=await outcomes;
    expect(accepted.actor).toBe(winner);
    expect(replies[loser]).toMatchObject({
      status:'rejected', reason:{code:'coin_moved', nodeVerdict:true, nodeText:'already spent'},
    });
    const advice=replies[loser].reason.message;
    expect(advice).toMatch(/check your transaction history and refresh your balance/i);
    expect(advice).not.toMatch(/nothing was taken|sign again|try again|someone entered/i);
    expect(replies[winner]).toMatchObject({status:'fulfilled',value:{id:accepted.id}});
    const nextKit=replies[winner].value.nextKit;
    const final=kitAddress(nextKit);
    expect(final.value-board.value).toBe(100_000_000n);
    const initialSpendable=600_000_000n;
    for (const {actor,tx:{transaction}} of attempts) {
      expect(transaction.inputs[0].previousOutpoint).toEqual({transactionId:originTxId,index:0});
      expect(transaction.inputs).toHaveLength(2);
      expect(transaction.outputs).toHaveLength(2);
      const {config,coin}=clients[actor];
      expect(transaction.inputs[1].previousOutpoint).toEqual({transactionId:coin.txid,index:coin.index});
      expect(transaction.outputs[1].scriptPublicKey.scriptPublicKey).toBe(coin.scriptHex);
      const [backup,quote]=config.protect.mock.calls[0];
      const restore=()=>importDrawRecords(privateFile([backup]),backup.family,nextKit);
      if (actor===winner) expect(restore()).toHaveLength(1);
      else expect(restore).toThrow('No matching backup');
      expect(BigInt(transaction.outputs[0].amount)).toBe(final.value);
      expect(BigInt(transaction.outputs[1].amount)+quote.debit).toBe(initialSpendable);
      expect(quote.debit).toBe(100_000_000n+quote.fee);
      expect(quote.fee).toBeGreaterThan(0n);
    }
    expect(accepted.tx.transaction.outputs[0].scriptPublicKey.scriptPublicKey).toBe(final.scriptHex);
    const winnerChange=BigInt(accepted.tx.transaction.outputs[1].amount);
    const fee=clients[winner].config.protect.mock.calls[0][1].fee;
    // The losing funding coin remains intact. Only the winning fee is charged.
    expect(unspent).toEqual(new Map([[clients[loser].key,initialSpendable],
      [accepted.id+':0',final.value],[accepted.id+':1',winnerChange]]));
    const remaining=[...unspent.values()].reduce((sum,value)=>sum+value,0n);
    expect(board.value+2n*initialSpendable).toBe(remaining+fee);
    for (const [actor,{walk,config,buy}] of clients.entries()) {
      const current={...config,originTxId:accepted.id,originAddress:final.address,publishedKit:nextKit,
        fetchUtxos:async address=>address===final.address ?
          [{txid:accepted.id,index:0,scriptHex:final.scriptHex,amountSompi:String(final.value)}] : []};
      const next = await walk({...current,viewerAddress:config.payerAddress});
      expect(next.view.open).toBe(0);
      expect(next.view.yours).toEqual(actor===winner ? [50] : []);
      await expect(buy(current)).rejects.toThrow('full');
      expect(config.signTransactionInputs).toHaveBeenCalledOnce();
      expect(config.protect).toHaveBeenCalledOnce();
    }
    expect(attempts).toHaveLength(2);
  });
});
