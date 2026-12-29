import { describe, expect, it } from 'vitest';
import { relayMass, walletCoins, p2pkScript } from './gamePlay.js';
import { planSeedSend } from './luckyPlan.js';
import { checkRaffleCoin, checkRafflePlan } from './raffleFunding.js';
import { loadChess, targetsFrom, positionNote } from './chessTable.js';
import { chessGameRow } from './chessGameReads.js';

describe('Transaction preparation', () => {
  it('uses the committed v1 budget, covenant binding bytes and full witness', () => {
    const plan = {
      inputs: [{compute_budget: 11, signature_script_hex:'11'.repeat(66)}],
      outputs: [{script_public_key_hex:'aa'.repeat(35), covenant:{}}],
    };
    expect(relayMass(plan)).toBe(94+54+66+18+35+34+1100+370);
    expect(relayMass({...plan, payload_hex:'44'.repeat(2000)})).toBe(2*(94+54+66+18+35+34+2000));
    expect(() => relayMass({...plan, payload_hex:'abc'})).toThrow('hex');
    expect(() => relayMass({inputs:[{compute_budget:65536}]})).toThrow('budget');
  });

  it('deduplicates outpoints, filters non-wallet coins and rejects rounded amounts', () => {
    const key = 'aa'.repeat(32);
    const row = {outpoint:{transactionId:'cc'.repeat(32),index:1},entry:{amount:'9007199254740993',scriptPublicKey:p2pkScript(key)}};
    expect(walletCoins([row,row],key)).toMatchObject([{amount:9007199254740993n}]);
    expect(walletCoins([row],'ab'.repeat(32))).toEqual([]);
    expect(walletCoins([{...row,entry:{...row.entry,covenantId:key}}],key)).toEqual([]);
    expect(() => walletCoins([{...row,entry:{...row.entry,amount:9007199254740992}}],key)).toThrow('exact');
  });

  it('refuses unfunded, duplicated, off-account, wrong-network and excessive storage-mass raffle locks', () => {
    const fromAddress = 'kaspa:qzndvzfdmma2q9zce0fszuencaqpjlds5h09xngrhkj0qav92rtzswaygcmk4';
    const toScriptHex = 'aa20'+'12'.repeat(32)+'87';
    const coin = {txid:'df'.repeat(32), index:0, amountSompi:'150000000'};
    const build = utxos => planSeedSend({utxos, fromAddress, toScriptHex});
    expect(() => build([])).toThrow('wallet needs');
    expect(() => build([coin,coin])).toThrow('wallet needs');
    expect(() => build([coin,{...coin,index:1,scriptHex:'51'}])).toThrow('wallet needs');
    const plan = build([coin,{...coin,index:1}]);
    expect(plan.change+plan.fee).toBe(100000000n);
    expect(() => planSeedSend({utxos:[coin], fromAddress:'kaspatest:bad', toScriptHex})).toThrow('mainnet');
    expect(() => checkRaffleCoin({...coin,amount:10n,scriptHex:toScriptHex},toScriptHex,11n)).toThrow('ticket count');
    expect(() => checkRafflePlan(plan.inputs,[{valueSompi:1n,scriptHex:toScriptHex}],299999999n)).toThrow('storage mass');
  });
});

describe('Chess index and local move hints', () => {
  const liveCoin = {
    status:'live',state:{member:'router',fields:{status:0}},
    current_coin:{tx_id:'2'.repeat(64),index:0,unspent:true,value_sompi:999000000},
  };
  it('distinguishes an empty scan from a failed live check of a known game',async()=>{
    const target={...liveCoin,cursor:11,genesis_tx_id:'wanted'};
    const scan={games:[target]};
    expect(await chessGameRow('table','wanted',async()=>({games:[]}))).toBeNull();
    for (const bad of [{},{games:[]},{games:[null]},{games:[{...target,genesis_tx_id:'other'}]},
      {games:[{cursor:11,genesis_tx_id:'wanted'}]}, {games:[{...target,current_coin:null}]},
      {games:[{...target,status:null}]}, {games:[{...target,current_coin:{...liveCoin.current_coin,unspent:'yes'}}]},
      {games:[{...target,current_coin:{...liveCoin.current_coin,index:-1}}]},
      {games:[{...target,current_coin:{...liveCoin.current_coin,value_sompi:null}}]},
      {games:[{...target,current_coin:{...liveCoin.current_coin,tx_id:'bad'}}]},
      {games:[{...target,cursor:12}]},{games:[target,target]},{success:false,games:[target]}]) {
      const read=path=>path.includes('live_check=false')?scan:bad;
      await expect(chessGameRow('table','wanted',read)).rejects.toThrow('game index');
      await expect(chessGameRow('table','wanted',read,11)).rejects.toThrow('game index');
    }
    await expect(chessGameRow('table','wanted',async()=>({games:[]}),11)).rejects.toThrow('game index');
    await expect(chessGameRow('table','wanted',async()=>({games:[{genesis_tx_id:'wanted'}]}))).rejects.toThrow('game index');
    const moved=path=>path.includes('cursor=11')?{games:[]}:path.includes('live_check=false')?scan:{games:[target]};
    expect(await chessGameRow('table','wanted',moved,10)).toEqual(target);
  });
  it('finds older rows with a bounded cursor and requests live status only for the target game', async () => {
    const calls = [];
    const row = {cursor: 11, genesis_tx_id:'wanted'};
    const get = async path => {
      calls.push(path);
      if (path.endsWith('limit=1&cursor=12')) return {games:[{...row,...liveCoin,live:true}]};
      return path.endsWith('cursor=50') ? {games:[row]} : {games:[],next_cursor:50};
    };
    expect(await chessGameRow('table','wanted',get)).toMatchObject({live:true});
    expect(calls).toHaveLength(3);
    expect(await chessGameRow('table','wanted',get,11)).toMatchObject({live:true});
    expect(calls).toHaveLength(4);
    await expect(chessGameRow('table','wanted',async () => ({games:[],next_cursor:11}))).rejects.toThrow('index window');
  });

  it('covers en passant, four promotion choices, mate and stalemate', async () => {
    const Chess = await loadChess();
    const ep = new Chess();
    for (const move of ['e4','h6','e5','d5']) ep.move(move);
    expect(targetsFrom(ep,'e5')).toContainEqual(expect.objectContaining({to:'d6',capture:true}));
    const promotion = new Chess('8/P5k1/8/8/8/8/8/6K1 w - - 0 1');
    expect(promotion.moves({square:'a7'})).toHaveLength(4);
    expect(targetsFrom(promotion,'a7')).toMatchObject([{to:'a8',promotion:true}]);
    expect(positionNote(new Chess('7k/6Q1/6K1/8/8/8/8/8 b - - 0 1'))).toBe('Checkmate');
    expect(positionNote(new Chess('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'))).toBe('Stalemate');
  });
});
