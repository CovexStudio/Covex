import {describe,expect,it} from 'vitest';
import {schnorr} from '@noble/curves/secp256k1';
import {blake2b} from '@noble/hashes/blake2b';
import {sha256} from '@noble/hashes/sha256';
import {encodeDataPush} from '../../rawInstruction.js';
import {p2shSpkHex} from '../../platform/codec.js';
import {bytes,hex,utf8} from '../wire.js';
import {parseHistoricalMessage,verifyHistoricalRound,verifyHistoricalUse} from '../historical.js';

// Deterministic isolated fixtures, unrelated to any provider or wallet.
// Sign only the synthetic sample message; never a transaction.
const sample=n=>new Uint8Array(32).fill(n);
const publicKey=n=>hex(schnorr.getPublicKey(sample(n)));
const key=publicKey(1), otherKey=publicKey(2);
const domain=(width=9)=>'x'.repeat(width)+':v2:KAS-USD:';
const message=(suffix='901:4:100:7',width)=>domain(width)+suffix;
const digest=text=>blake2b(utf8(text),{dkLen:32});
function record(text=message(),n=1,hash=digest){
  return {message:text,signature:hex(schnorr.sign(hash(text),sample(n),new Uint8Array(32)))};
}
const push=data=>hex(encodeDataPush(data.length>510?77:data.length>150?76:data.length/2,data).bytes);
const label=width=>push(hex(utf8(domain(width))));
const scriptHex=label()+push(key)+'d7';
const binding={scriptHex,constructorValues:{x:1,y:key,unrelated:otherKey,data:[0,1,2],more:'sample'}};
const funded={verified:true,network:'mainnet',txid:'31'.repeat(32),index:0,covenantId:'32'.repeat(32),
  amountSompi:'9007199254740993',scriptHex:p2shSpkHex(bytes(scriptHex))};
const guard={mode:'price_event',phase:0,thresholds:['900'],windowStart:'100',windowSeconds:'20',funded};
const use=(changes={},round=record(),context=binding)=>verifyHistoricalUse(round,context,{...guard,...changes});

describe('historical signed price observations',()=>{
  it('separates structural parsing from signature verification and explicit funded eligibility',()=>{
    const raw=record(), parsed=parseHistoricalMessage(raw.message);
    expect(parsed.parts).toEqual(['901','4','100','7']);
    expect(parsed.prefix===domain()).toBe(true);
    expect(parsed).toMatchObject({price:'901',confidence:'4',time:'100',round:'7'});
    expect(parsed).not.toHaveProperty('key');
    const checked=verifyHistoricalRound(raw,binding);
    expect(checked.scope).toBe('signature');
    expect(checked.key===key).toBe(true);
    expect(checked.digest===hex(digest(raw.message))).toBe(true);
    expect(Object.isFrozen(checked.parts)).toBe(true);
    expect(use().scope).toBe('funded');
    const incomplete={...funded,verified:false};
    delete incomplete.scriptHex;
    expect(use({funded:incomplete}).scope).toBe('signature');
    expect(use({funded:{...funded,verified:false}}).scope).toBe('signature');
  });
  it('accepts distinct synthetic labels only when a complete matching push is present',()=>{
    for(const n of [1,9,65,257]){
      const raw=record(message(undefined,n));
      const signed=verifyHistoricalRound(raw,{...binding,scriptHex:label(n)+push(key)+'d7'});
      expect(signed.prefix===domain(n)).toBe(true);
      if(n!==9)expect(()=>verifyHistoricalRound(raw,binding)).toThrow();
    }
    const zero=parseHistoricalMessage(message('0:0:0:0'));
    expect(zero.parts).toEqual(['0','0','0','0']);
    const max='9'.repeat(12);
    expect(parseHistoricalMessage(message([max,max,max,max].join(':'))).price).toBe(max);
  });
  it('requires all four canonical unsigned decimal strings and the exact message family',()=>{
    for(const bad of ['','01','00','-1','+1','-0','1.2','1e2',' 1','1 ','9'.repeat(13),'\n','１']){
      for(let i=0;i<4;i++){
        const parts=['0','0','0','0'];
        parts[i]=bad;
        expect(()=>parseHistoricalMessage(message(parts.join(':')))).toThrow();
      }
    }
    for(const invalid of [null,{},[],0,message('1:2:3'),message('1:2:3:4:5'),message()+'\n',' '+message(),
      message().replace('v2','v1'),message().replace('KAS-USD','USD-KAS'),
      message().replace('KAS-USD','kas-usd'),message(undefined,0),message(undefined,4096)]){
      expect(()=>parseHistoricalMessage(invalid)).toThrow();
    }
  });
  it('never promotes a receipt key, digest or verification flag, or another message digest',()=>{
    const raw=record();
    for(const change of [{key},{pubkey:key},{verified:true},{digest:hex(digest(raw.message))},
      {signature:raw.signature.slice(2)},{signature:'0'.repeat(128)},{message:message('902:4:100:7')}]){
      expect(()=>verifyHistoricalRound({...raw,...change},binding)).toThrow();
    }
    expect(()=>verifyHistoricalRound(record(message(),2),binding)).toThrow();
    expect(()=>verifyHistoricalRound(record(message(),1,text=>sha256(utf8(text))),binding)).toThrow();
  });
  it('uses decoded boundaries and rejects embedded controls, truncated pushes and competing identities',()=>{
    for(const invalid of ['',scriptHex+'4c',scriptHex+'4d0101',scriptHex+'4e01000000',
      push(scriptHex),push(label())+push(key)+'d7',label()+push(push(key)+'d7'),
      label()+push(key)+push('d7'),scriptHex+label(10),scriptHex+push(otherKey)+'d7',
      label()+push(key)+'75d7',label()+push(otherKey)+'d7']){
      expect(()=>verifyHistoricalRound(record(),{...binding,scriptHex:invalid})).toThrow();
    }
  });
  it('permits a state-bound key only with a real message check, script push and unique constructor value',()=>{
    const indirect={...binding,scriptHex:label()+push(key)+'75d7',verifiedStateKey:Array.from(bytes(key))};
    const arrayKey=Array.from(bytes(key));
    expect(verifyHistoricalRound(record(),indirect).key===key).toBe(true);
    expect(verifyHistoricalRound(record(),{...binding,constructorValues:{a:arrayKey}}).key===key).toBe(true);
    for(const change of [{verifiedStateKey:otherKey},{verifiedStateKey:'ff'},
      {scriptHex:label()+push(otherKey)+'75d7'},{scriptHex:label()+push(key)+'75'},
      {constructorValues:{}},{constructorValues:{a:key,b:arrayKey}},{constructorValues:{a:key,b:key.toUpperCase()}},
      {constructorValues:{a:new Array(32)}},{constructorValues:{a:[...arrayKey.slice(0,31),256]}}]){
      expect(()=>verifyHistoricalRound(record(),{...indirect,...change})).toThrow();
    }
    let reads=0;
    const getter=Object.defineProperty({},'x',{enumerable:true,get(){reads++;return key;}});
    expect(()=>verifyHistoricalRound(record(),{...binding,constructorValues:getter})).toThrow();
    const lazy=Array.from(bytes(key));
    Object.defineProperty(lazy,'2',{enumerable:true,get(){reads++;return arrayKey[2];}});
    expect(()=>verifyHistoricalRound(record(),{...binding,constructorValues:{a:lazy}})).toThrow();
    expect(reads).toBe(0);
  });
  it('does not use one immediate key to authorize a second indirect signature check',()=>{
    const raw=record();
    for (const script of [scriptHex+'75d7',label()+'75d7'+push(key)+'d7']){
      const dual={...binding,scriptHex:script};
      expect(()=>verifyHistoricalRound(raw,dual)).toThrow();
      expect(()=>verifyHistoricalRound(raw,{...dual,verifiedStateKey:otherKey})).toThrow();
      expect(verifyHistoricalRound(raw,{...dual,verifiedStateKey:key}).scope).toBe('signature');
    }
    const repeated={...binding,scriptHex:scriptHex+label()+push(key)+'d7'};
    expect(verifyHistoricalRound(raw,repeated).scope).toBe('signature');
  });
  it('accepts a canonical state key only when all direct and indirect evidence agrees',()=>{
    const raw=record();
    const upper={...binding,scriptHex:scriptHex.toUpperCase(),verifiedStateKey:key.toUpperCase()};
    expect(verifyHistoricalRound({...raw,signature:raw.signature.toUpperCase()},upper).key===key).toBe(true);
    for (const stateKey of [otherKey,'',[],[key],new Array(32),false,0,{}]){
      expect(()=>verifyHistoricalRound(raw,{...binding,verifiedStateKey:stateKey})).toThrow();
    }
    for (const script of [scriptHex+'0',scriptHex+'gg','51'.repeat(10000)+scriptHex,
      label()+push(key)+'d7'+label(65)+push(key)+'d7']){
      expect(()=>verifyHistoricalRound(raw,{...binding,scriptHex:script})).toThrow();
    }
  });
});

describe('historical action eligibility',()=>{
  it('binds the exact version-zero lock and positive exact funded output',()=>{
    for(const patch of [{network:'other'},{verified:1},{index:'01'},{index:4294967296},{index:-1},{txid:'0'.repeat(64)},
      {covenantId:'ab'},{scriptHex:'0000'+funded.scriptHex},{scriptHex},{scriptHex:p2shSpkHex(bytes(scriptHex+'51'))},
      {amountSompi:'0'},{amountSompi:'01'},{amountSompi:'1.2'},{amountSompi:Number.MAX_SAFE_INTEGER+1}]){
      expect(()=>use({funded:{...funded,...patch}})).toThrow();
    }
    const missing={...funded};
    delete missing.scriptHex;
    expect(()=>use({funded:missing})).toThrow();
    expect(use({funded:{...funded,index:'4294967295'}}).scope).toBe('funded');
  });
  it('never promotes unauthenticated output metadata or accepts inconsistent preflight locks',()=>{
    for(const verified of [false,true]){
      for (const changes of [{txid:'not-hex'},{covenantId:'00'.repeat(32)},{network:null},
        {amountSompi:'18446744073709551616'},{index:-0},{scriptHex:'00'.repeat(35)},{scriptHex:''}]){
        expect(()=>use({funded:{...funded,verified,...changes}})).toThrow();
      }
      const precise={...funded,verified,index:0,amountSompi:'18446744073709551615'};
      expect(use({funded:precise}).scope).toBe(verified?'funded':'signature');
    }
    const missing={...funded};
    delete missing.verified;
    expect(()=>use({funded:missing})).toThrow();
  });
  it('keeps observations outside the inclusive interval available only as signed history',()=>{
    for(const ts of ['99','100','120','121']){
      const raw=record(message('901:4:'+ts+':7'));
      expect(verifyHistoricalRound(raw,binding).scope).toBe('signature');
      if(ts==='99'||ts==='121')expect(()=>use({},raw)).toThrow();
      else expect(use({},raw)).toMatchObject({scope:'funded',start:'100',end:'120',earlier:false});
    }
    expect(use({windowSeconds:'0'}).scope).toBe('funded');
    expect(use({phase:2,priorTime:'101'}).earlier).toBe(true);
    expect(use({phase:'1',stateWindowStart:100,stateWindowSeconds:'20'}).earlier).toBe(false);
    const last='999999999999';
    expect(use({windowStart:last,windowSeconds:last},record(message('1:1:'+last+':1'))).end).toBe('1999999999998');
    for(const patch of [{stateWindowStart:99},{stateWindowSeconds:'21'},{phase:2},{phase:2,priorTime:100},
      {phase:2,priorTime:99},{windowStart:'0100'},{windowSeconds:'-1'},{phase:3},{phase:[1]}]){
      expect(()=>use(patch)).toThrow();
    }
  });
  it('checks cardinality, ordered cut points and all historical phase and score requirements',()=>{
    for(const mode of ['price_event','pool_event']){
      const thresholds=mode==='price_event'?[900]:[800,900,1000];
      for(const phase of [0,1,2])expect(use({mode,phase,thresholds,priorTime:101}).scope).toBe('funded');
    }
    for(const options of [{mode:'other'},{thresholds:[]},{thresholds:['0900']},{thresholds:[1,2]},
      {thresholds:['1000000000000']},{thresholds:new Array(1)},{thresholds:[-0]},
      {mode:'pool_event',thresholds:[1,1,2]},{mode:'pool_event',thresholds:[3,2,1]},{mode:'pool_event',thresholds:[1,2]}]){
      expect(()=>use(options)).toThrow();
    }
    for(const mode of ['guess_cent','guess_pips']){
      const base={mode,phase:1,thresholds:[],minimumDaa:'300',currentDaa:300};
      expect(use(base).scope).toBe('funded');
      for(const invalid of [{phase:0},{thresholds:[1]},{minimumDaa:'301'},{currentDaa:'299'},{currentDaa:'300.0'}]){
        expect(()=>use({...base,...invalid})).toThrow();
      }
      const earlier={...base,phase:2,priorTime:101};
      if(mode==='guess_cent')expect(()=>use(earlier)).toThrow();
      else expect(use(earlier).scope).toBe('funded');
    }
  });
});
