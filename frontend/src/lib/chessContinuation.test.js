import { describe, expect, it, vi } from 'vitest';
import { chessCoinProof, checkedChessDaa, checkedClock, checkMovePlan, createMoveJournal } from './chessContinuation.js';
import { nextMoveLog, routeBody } from './chessTable.js';
import { p2shLockHex } from './kaspaScript.js';
import { p2shAddressOf } from './claim/claimModel.js';
import { walletRequestFromPlan } from './redeemer/v1PlanSigning.js';
import { fetchWalletCoins, p2pkScript } from './gamePlay.js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
vi.mock('../components/WalletContext', () => ({ useWallet: () => ({}) }));
import { ChessGameView } from '../components/ChessGamePage.jsx';
import { observeCoin } from './chessGameReads.js';

// Synthetic plans exercise the node/adapter boundary, without signing or VM execution.
const id = n => n.toString(16).padStart(2, '0').repeat(32);
const hash = id(1), game = id(2), cid = id(3), amount = 140000000;
function coin(n) {
  const script = p2shLockHex(Uint8Array.of(n));
  return { tx_id:id(n), index:0, redeem_hex:n.toString(16), value_sompi:amount, unspent:true,
    address:p2shAddressOf(script.slice(4,68)) };
}
function row(n) {
  return {template_hash:hash, genesis_tx_id:game, covenant_id:cid, last_move_daa:201, current_coin:coin(n)};
}
function utxo(n, entry = {}) {
  const c = coin(n);
  return { address:c.address, outpoint:{ transactionId:c.tx_id, index:0 }, utxoEntry:{
    amount:String(amount), scriptPublicKey:{version:0, scriptPublicKey:p2shLockHex(Uint8Array.of(n))},
    covenantId:cid, isCoinbase:false, blockDaaScore:'201', ...entry,
  } };
}
function plan(n, entry = 'route') {
  const c = coin(n), out = coin(n+1), route = entry === 'route';
  const witness = route ? '41'+'00'.repeat(65) : '51';
  return { success:true, signed:false, submit:false, broadcast:false, kind:'chess', entry, tx_version:1,
    clock:{elapsed_daa:4,last_move_daa:205}, lock_time:route ? 205 : 0,
    inputs:[{previous_outpoint:{transaction_id:c.tx_id, index:0}, value_sompi:amount,
      sequence:route ? 4 : 0, compute_budget:20, redeem_hex:c.redeem_hex,
      witness_hex:witness, signature_script_hex:witness+'01'+c.redeem_hex,
      sig_slots:route ? [{param:'s', kind:'schnorr_sighash_all', signer:id(8), witness_offset:1}] : []}],
    outputs:[{value_sompi:amount, redeem_hex:out.redeem_hex, address:out.address,
      script_public_key_hex:p2shLockHex(Uint8Array.of(n+1)), covenant:{authorizing_input:0, covenant_id:cid}}],
  };
}
const route = routeBody(row(81), {from:'e2',to:'e4',coinDaa:201,nowDaa:205});
function context() {
  let time = 10;
  const store = new Map(), storage = {
    getItem:k => store.get(k), setItem:(k,v) => store.set(k,v), removeItem:k => store.delete(k),
  };
  return { store, open:(g=game) => createMoveJournal(hash,g,{ storage, now:() => time }), tick:ms => { time += ms; } };
}

describe('indexed game coin and chess clock', () => {
  it('carries real DAA and covenant ID into an unsigned V1 review', () => {
    const score = checkedChessDaa([utxo(81)], row(81));
    expect(checkedClock('205', score)).toBe(205);
    const p = plan(81);
    expect(checkMovePlan(row(81), p, 'route', route)).toEqual(p.outputs[0]);
    const req = walletRequestFromPlan(p,{coinCovenantId:cid,coinDaaScore:score});
    const tx = JSON.parse(req.txJsonString);
    expect(tx.inputs[0].utxo).toMatchObject({blockDaaScore:'201',covenantId:cid});
    expect(tx.inputs[0].sequence).toBe('4');
    expect(tx.outputs[0].covenant).toEqual({authorizingInput:0,covenantId:cid});
    for (const now of [200,0,null,'1.2','18446744073709551615']) expect(() => checkedClock(now,score)).toThrow('clock');
  });

  it('waits for the exact coin and refuses conflicting, displaced or incomplete rows', () => {
    const u = utxo(81);
    const invalid = [[], [u,u], [utxo(82)], [{...u, reorged:true}], [{...u,address:coin(82).address}],
      [{...u, outpoint:{...u.outpoint,index:1}}], ...[
        {covenantId:undefined}, {covenantId:id(5)}, {amount:'1'}, {isCoinbase:true}, {spent:true},
        {blockDaaScore:0}, {blockDaaScore:'18446744073709551615'}, {scriptPublicKey:{version:0,scriptPublicKey:'51'}},
      ].map(entry => [utxo(81,entry)])];
    for (const rows of invalid) expect(() => checkedChessDaa(rows, row(81))).toThrow();
    expect(() => checkedChessDaa([u], {...row(81), current_coin:{...coin(81), unspent:false}})).toThrow();
  });

  it('stops before engine replay if the same coin reappears in another block during review', async () => {
    const read = vi.fn().mockResolvedValueOnce([utxo(81)]).mockResolvedValueOnce([utxo(81,{blockDaaScore:'203'})]);
    const proof = await chessCoinProof(row(81),read);
    expect(proof.score).toBe(201);
    await expect(proof.recheck()).rejects.toThrow('changed blocks');
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('checks both bindings, exact value, script lock, approval role and clock before review', () => {
    for (const change of [
      p => {p.inputs[0].previous_outpoint.index = 4;}, p => {p.inputs[0].sig_slots=[];},
      p => {p.inputs[0].sequence++;}, p => {p.outputs[0].covenant.covenant_id = id(5);},
      p => {p.outputs[0].value_sompi--;}, p => {p.outputs[0].address = coin(84).address;},
      p => {p.outputs[0].redeem_hex = '11';}, p => {p.outputs.push(p.outputs[0]);},
      p => {p.outputs[0].covenant.authorizing_input=1;}, p => {p.signed=true;},
    ]) {
      const proposed = plan(81);
      change(proposed);
      expect(() => checkMovePlan(row(81),proposed,'route',route)).toThrow('proof');
    }
    const clock = plan(81);
    clock.clock.elapsed_daa++;
    clock.inputs[0].sequence++;
    clock.clock.last_move_daa++;
    clock.lock_time++;
    expect(() => checkMovePlan(row(81),clock,'route',route)).toThrow('proof');
    expect(checkMovePlan(row(81),plan(81,'timeout'),'timeout').value_sompi).toBe(amount);
  });

  it('excludes pending, evicted and missing-context fee coins and rejects nested conflicts', async () => {
    const key = id(5), address = 'kaspa:fixture';
    const rows = [{}, {evicted:true}, {spent:true}, {isAccepted:false}, {blockDaaScore:null},
      {blockDaaScore:'18446744073709551615'}, {pending:true}].map((flags,i) => ({
      address, outpoint:{transactionId:id(91+i),index:1},
      utxoEntry:{amount:'10000000',scriptPublicKey:p2pkScript(key),blockDaaScore:'81', ...flags},
    }));
    expect(await fetchWalletCoins(address,key,async () => Response.json(rows))).toMatchObject([{txid:id(91)}]);
    for (const flag of [{replaced:true},{spent:true},{evicted:true},{is_accepted:false}]) {
      const p = plan(81);
      p.inputs[0].utxo = flag;
      expect(() => walletRequestFromPlan(p,{coinCovenantId:cid,coinDaaScore:201})).toThrow('index');
    }
  });
});

describe('observer-only restart recovery', () => {
  it('reconstructs the accepted route and two worker transitions in sequence, only once indexed', async () => {
    const { open,store } = context();
    for (const n of [81,82,83]) {
      const step = n === 81 ? 'route' : 'apply';
      const data = { ...route, secret_hex:'never-save', signature:'never-save', board:'never-save' };
      open().accepted(row(n),plan(n,step),data,id(n+1));
      expect([...store.values()][0]).not.toMatch(/never-save|redeem|witness|signature|board/);
      expect(open(id(98)).read()).toBeNull();
      const session = open(), observe = vi.fn();
      const resume = {prepare:vi.fn(async () => plan(n,step)),utxos:vi.fn(async () => []), observe};
      const source = {...row(n), current_coin:{ ...coin(n), unspent:false }};
      await expect(session.recover(source,resume)).rejects.toThrow('index');
      expect(observe).not.toHaveBeenCalled();
      resume.utxos.mockResolvedValue([utxo(n+1)]);
      await session.recover(source,resume);
      expect(observe).toHaveBeenCalledExactlyOnceWith({tx_id:id(n+1),index:0,redeem_hex:coin(n+1).redeem_hex});
      const [op,body] = resume.prepare.mock.calls[0];
      expect(op).toBe(step);
      expect(body).toMatchObject({coin_tx_id:id(n), redeem_hex:coin(n).redeem_hex, covenant_id:cid});
      if (n===81) expect(body).toEqual(route);
      else expect(body).not.toHaveProperty('now_daa');
      expect(open().read()).toBeNull();
      await expect(session.recover(source,resume)).rejects.toThrow('changed');
      expect(observe).toHaveBeenCalledTimes(1);
    }
  });

  it('does not trust storage, a competing branch, a replacement lock or an expired hint', async () => {
    const { open,store,tick } = context();
    open().accepted(row(81),plan(81),route,id(82));
    const [key] = store.keys();
    const recover = {prepare:vi.fn(async () => plan(81)),utxos:vi.fn(async () => [utxo(82)]),observe:vi.fn()};
    await expect(open().recover(row(83),recover)).rejects.toThrow('changed');
    expect(recover.prepare).not.toHaveBeenCalled();
    const entry = JSON.parse(store.get(key));
    store.set(key,JSON.stringify({...entry,lock:plan(82).outputs[0].script_public_key_hex}));
    await expect(open().recover(row(81),recover)).rejects.toThrow('changed');
    expect(recover.utxos).not.toHaveBeenCalled();
    store.set(key,JSON.stringify({...entry,move:{...entry.move,from:[-1,8]}}));
    expect(open().read()).toBeNull();
    store.set(key,JSON.stringify(entry));
    tick(600000);
    await expect(open().recover(row(81),recover)).rejects.toThrow('changed');
    expect(recover.observe).not.toHaveBeenCalled();
  });

  it('preserves the receipt on a lost response and refuses a late read after expiry', async () => {
    const { open,tick } = context();
    open().accepted(row(81),plan(81),route,id(82));
    const actions = {prepare:async () => plan(81),utxos:async () => [utxo(82)],
      observe:vi.fn(async () => { throw new Error('offline'); })};
    await expect(open().recover(row(81),actions)).rejects.toThrow('offline');
    expect(open().read().id).toBe(id(82));
    actions.utxos = async () => { tick(600001); return [utxo(82)]; };
    await expect(open().recover(row(81),actions)).rejects.toThrow('changed');
    expect(actions.observe).toHaveBeenCalledTimes(1);
  });

  it('requires a positive observer receipt, handles reconnect, and does not retry cancellation', async () => {
    const output = { tx_id:id(82), redeem_hex:'52', outpoint_index:3 };
    for (const body of [{success:true,recorded:false},{success:false,recorded:true},{}]) {
      await expect(observeCoin(hash,game,output,{fetchImpl:async () => Response.json(body)})).rejects.toThrow('index');
    }
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(Response.json({}, {status:503}))
      .mockResolvedValueOnce(Response.json({success:true,recorded:true}));
    await expect(observeCoin(hash,game,output,{fetchImpl,waitMs:0,tries:2})).resolves.toMatchObject({ok:true});
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).toEqual({...output,index:0});
    const controller = new AbortController();
    controller.abort(new Error('offline'));
    await expect(observeCoin(hash,game,output,{fetchImpl,signal:controller.signal})).rejects.toThrow('offline');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('renders only the index action for an accepted but unobserved worker transition after reload', () => {
    const storage = { getItem() { return this.value; }, setItem(_, value) { this.value = value; } };
    vi.stubGlobal('sessionStorage',storage);
    try {
      const current = {...row(81), state:{member:'pawn', fields:{status:0,turn:0,ply:1}}};
      const view = () => renderToStaticMarkup(createElement(MemoryRouter, null,
        createElement(ChessGameView, {hash,gtx:game,data:{row:current,daa:205,table:{}}})));
      expect(view()).toContain('data-action="apply"');
      createMoveJournal(hash,game).accepted(current,plan(81,'apply'),{},id(82));
      const html = view();
      expect(html).toContain('data-action="check-move"');
      expect(html).not.toContain('data-action="apply"');
      expect(html).not.toContain('data-action="timeout"');
    } finally { vi.unstubAllGlobals(); }
  });

  it('trims superseded local hints on a rewind or a different board at the same ply', () => {
    const log = [1,2,3].map(ply => ({ply,san:String(ply)}));
    const current = {ply:3,board:'A'};
    expect(nextMoveLog(log,current,{ply:2,board:'B'})).toEqual(log.slice(0,1));
    expect(nextMoveLog(log,current,{ply:3,board:'B'})).toEqual(log.slice(0,2));
    expect(nextMoveLog(log,current,current)).toEqual(log);
  });
});

describe('chess submission and observer handoff', () => {
  it('writes before the send settles and blocks another send after a lost response and restart', async () => {
    const { open,store } = context();
    const session = open(), id82 = id(82);
    const send = vi.fn(async () => {
      expect(open().read()).toMatchObject({ id:id82, amount:String(amount) });
      throw Object.assign(new Error('offline'), { txid:id82, outcomeUnknown:true });
    });
    await expect(session.submit(row(81),plan(81),{...route,witness:'never-save'},id82,send)).rejects.toThrow('offline');
    expect([...store.values()][0]).not.toMatch(/never-save|redeem|witness|signature|board/);
    const resumed = open();
    await expect(resumed.submit(row(81),plan(81),route,id(83),send)).rejects.toThrow('previous move');
    expect(send).toHaveBeenCalledTimes(1);
    const actions = { prepare: async () => plan(81), utxos: async () => [utxo(82)], observe:vi.fn(), retainUntilIndexed:true };
    await resumed.recover(row(81),actions);
    expect(actions.observe).toHaveBeenCalledTimes(1);
    expect(resumed.progress(row(81),open().read())).toBe('parent');
    expect(resumed.progress(row(82),open().read())).toBe('indexed');
  });

  it('releases an unsent local hint after rejection or a prior transaction reservation', async () => {
    for (const reason of [new Error('refused'), { outcomeUnknown:true, txid:id(90) }]) {
      const { open } = context();
      await expect(open().submit(row(81),plan(81),route,id(82),async () => { throw reason; })).rejects.toBe(reason);
      expect(open().read()).toBeNull();
    }
  });

  it('distinguishes a different board from an exact, currently indexed successor', () => {
    const session = context().open();
    const entry = session.accepted(row(81),plan(81),route,id(82));
    expect(session.progress(row(83),entry)).toBe('different');
    expect(session.progress({...row(82), covenant_id:id(90)},entry)).toBe('waiting');
    for (const patch of [{index:1},{unspent:false},{reorged:true},{pending:true},{evicted:true},
      {value_sompi:amount-1},{address:coin(83).address},{redeem_hex:'53'}]) {
      expect(session.progress({...row(82), current_coin:{...coin(82),...patch}},entry)).toBe('waiting');
    }
    expect(session.progress(row(82),entry)).toBe('indexed');
  });

  it('recovers the exact post-reveal amount when the spent v5 parent falls back to gross deposits', async () => {
    const { open } = context();
    const gross = amount + 4_000_000;
    open().accepted(row(81),plan(81),route,id(82));
    const source = { ...row(81), deposit_sompi:gross/2, current_coin:{ ...coin(81), unspent:false, value_sompi:gross } };
    const actions = {
      prepare:vi.fn(async () => plan(81)), utxos:vi.fn(async () => [utxo(82,{amount:String(gross)})]), observe:vi.fn(),
    };
    await expect(open().recover({ ...source, current_coin:{ ...source.current_coin, unspent:true } },actions)).rejects.toThrow('changed');
    await expect(open().recover({ ...source, deposit_sompi:1 },actions)).rejects.toThrow('changed');
    expect(actions.prepare).not.toHaveBeenCalled();
    await expect(open().recover(source,actions)).rejects.toThrow('changed');
    expect(actions.observe).not.toHaveBeenCalled();
    for (const patch of [{evicted:true},{reorged:true},{pending:true},{covenantId:null},{blockDaaScore:null}]) {
      actions.utxos.mockResolvedValueOnce([utxo(82,patch)]);
      await expect(open().recover(source,actions)).rejects.toThrow();
      expect(actions.observe).not.toHaveBeenCalled();
    }
    actions.utxos.mockResolvedValueOnce([utxo(82)]);
    await open().recover(source,actions);
    expect(actions.prepare).toHaveBeenLastCalledWith('route',route);
    expect(actions.observe).toHaveBeenCalledTimes(1);
    expect(source.current_coin.value_sompi).toBe(gross);
  });

  it('resumes a separately funded timeout only, refusing self-funded timeout plans', async () => {
    const { open } = context();
    const timeout = plan(81,'timeout');
    const selfFunded = { ...timeout, keyless:true, funding_input_needed:false };
    expect(() => open().accepted(row(81),selfFunded,{},id(82))).toThrow('fee from the game coin');
    expect(open().read()).toBeNull();
    open().accepted(row(81),timeout,{secret:'omit'},id(82));
    const prepare = vi.fn(async () => timeout);
    await open().recover(row(81), { prepare, utxos:async () => [utxo(82)], observe:vi.fn() });
    expect(prepare).toHaveBeenCalledExactlyOnceWith('timeout',expect.objectContaining({ coin_tx_id:id(81) }));
    expect(prepare.mock.calls[0][1]).not.toHaveProperty('secret');
  });
});

describe('move fee review and resume', () => {
  function request(p) {
    return walletRequestFromPlan(p,{coinCovenantId:cid,coinDaaScore:201,
      extraInputs:[{transactionId:id(100),index:1,sequence:'0',sigOpCount:0,computeBudget:11,signatureScript:'',
        utxo:{amount:'100000000',scriptPublicKey:'0000'+p2pkScript(id(10)),isCoinbase:false,blockDaaScore:'199'}}],
      signExtra:[0], extraOutputs:[{value:'97500000',scriptPublicKey:'0000'+p2pkScript(id(10))}]});
  }
  it('quotes the second wallet fee from the actual projected worker before approving the first', async () => {
    const {moveFees}=await import('./chessMoveFees.js');
    const p={...plan(81),successor:{member:'pawn'},next:{step:'prepare-apply',member:'pawn'}};
    const prepare=vi.fn(async body=>{
      const worker=plan(82,'apply');
      worker.inputs[0].previous_outpoint.transaction_id=body.coin_tx_id;
      worker.inputs[0].compute_budget=340;
      return {...worker,successor:{member:'router'},next:null};
    });
    const quote=await moveFees(p,request(p),prepare);
    expect(quote.fee).toBe(2500000);
    expect(quote.nextFee).toBeGreaterThan(quote.fee);
    expect(prepare).toHaveBeenCalledExactlyOnceWith({coin_tx_id:quote.id,coin_index:0,coin_value_sompi:amount,covenant_id:cid,redeem_hex:coin(82).redeem_hex});
    const {open}=context();
    const later=open();
    const prepared=await prepare(prepare.mock.calls[0][0]);
    later.accepted(row(81),p,route,quote.id);
    const indexed={...row(82),current_coin:{...coin(82),tx_id:quote.id}};
    expect(open().progress(indexed,open().read())).toBe('indexed');
    const tx=JSON.parse(request(prepared).txJsonString);
    tx.outputs[1].value=String(100000000-quote.nextFee);
    const second=await moveFees(prepared,{txJsonString:JSON.stringify(tx)},prepare);
    expect(second.nextFee).toBeNull();
    expect(second.fee).toBe(quote.nextFee);
    expect(second.id).not.toBe(quote.id);
    expect(prepare).toHaveBeenCalledTimes(2);
  });
  it('refuses an unpriced or mismatched continuation, changed wallet fee or wrong target', async () => {
    const {moveFees}=await import('./chessMoveFees.js');
    const p={...plan(81),successor:{member:'pawn'},next:{step:'prepare-apply',member:'pawn'}};
    const req=request(p);
    for(const bad of [null,plan(82,'apply')]) await expect(moveFees(p,req,async()=>bad)).rejects.toThrow();
    const tx=JSON.parse(req.txJsonString);
    tx.outputs[1].value='95000000';
    const apply=vi.fn();
    await expect(moveFees(p,{txJsonString:JSON.stringify(tx)},apply)).rejects.toThrow(/fee/);
    await expect(moveFees({...p,next:null},req,apply)).rejects.toThrow();
    expect(apply).not.toHaveBeenCalled();
  });
});
