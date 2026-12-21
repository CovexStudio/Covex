import {describe, it, expect} from 'vitest';
import {explorerBase, explorerTxUrl, explorerAddressUrl, explorerBlockUrl, explorerOutpoint} from '../explorer.js';
import {encodeKaspaAddress} from '../multiparty/kaspaAddress.js';

const root='https://kaspa.stream';
const hash='ef'.repeat(32);
const address=encodeKaspaAddress(new Uint8Array(32).fill(42));
describe('Public explorer destinations',()=>{
  it.each(['mainnet','mainnet-1'])('builds exact paths for %s', net=>{
    expect(explorerBase(net)).toBe(root);
    for(const [length,version] of [[32,0],[33,1],[32,8]]){
      const payload=new Uint8Array(length).fill(42);
      if(version===1)payload[0]=2;
      const a=encodeKaspaAddress(payload,{version});
      expect(explorerAddressUrl(a,net)).toBe(root+'/addresses/'+a);
      expect(explorerAddressUrl(a.toUpperCase(),net)).toBe(root+'/addresses/'+a);
    }
    expect(explorerTxUrl(hash,net)).toBe(root+'/transactions/'+hash);
    expect(explorerBlockUrl(hash,net)).toBe(root+'/blocks/'+hash);
  });
  it('keeps the original output reference separate from the transaction URL',()=>{
    for(const i of [0,1,4294967295]){
      const outpoint=hash+':'+i;
      expect(explorerOutpoint(outpoint)).toEqual({txid:hash,index:i});
      expect(explorerTxUrl(outpoint,'mainnet')).toBe(root+'/transactions/'+hash);
      expect(explorerBlockUrl(outpoint,'mainnet')).toBeUndefined();
    }
  });
  it('never sends other or unrecognized networks to mainnet',()=>{
    for(const net of [null,undefined,'','testnet-10','testnet-12','simnet','unknown','constructor',{},['mainnet']]){
      expect(explorerBase(net)).toBeUndefined();
      expect(explorerAddressUrl(address,net)).toBeUndefined();
      expect(explorerTxUrl(hash,net)).toBeUndefined();
      expect(explorerBlockUrl(hash,net)).toBeUndefined();
    }
  });
  it('rejects malformed, pre-encoded and mixed-network IDs instead of following them',()=>{
    for(const value of [undefined,0,null,'','https://example.invalid','//other','a'.repeat(63),hash+'1',hash+'?token=1',
      hash+'#test',hash+'/x',hash+':',hash+':-1',hash+':00',hash+':1:2',hash+':4294967296',hash+'%3A1',hash+'\n',[hash]]){
      expect(explorerTxUrl(value,'mainnet')).toBeUndefined();
      expect(explorerBlockUrl(value,'mainnet')).toBeUndefined();
    }
    for(const value of [undefined,0,null,'','kaspa:abc',encodeURIComponent(address),address.replace('kaspa:','kaspatest:'),
      address.replace('kaspa:','Kaspa:'),address+'?amount=1',address+'#key',address+'/x',' '+address,
      address.slice(0,-1)+(address.endsWith('a')?'b':'a'),[address]]){
      expect(explorerAddressUrl(value,'mainnet')).toBeUndefined();
    }
  });
});
