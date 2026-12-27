import {describe,expect,it} from 'vitest';
import {waitingSummary} from '../waitingSummary.js';

const key='ab'.repeat(32), id='ce'.repeat(32), now=1800000000000;
const row={id,signers:[key],signed:1,slots:2,expires_ms:now+3600000,project:'Garden'};
describe('Co-sign waiting list',()=>{
  it('deduplicates request IDs and separates incomplete summaries from usable entries',()=>{
    expect(waitingSummary([row,{...row}],key,now)).toEqual({rows:[row],incomplete:false});
    expect(waitingSummary([{},row,null],key,now)).toEqual({rows:[row],incomplete:true});
    expect(waitingSummary({length:1},key,now)).toEqual({rows:[],incomplete:true});
  });
  it('does not present conflicting rows as one verified count',()=>{
    for(const delta of [{slots:3},{signed:2},{expires_ms:now+1000},{project:'Other'}]){
      for(const rows of [[row,{...row,...delta}],[{...row,...delta},row,row]]){
        expect(waitingSummary(rows,key,now)).toEqual({rows:[],incomplete:true});
      }
    }
  });
  it('refuses invalid details, missing counts, expired entries and another signer',()=>{
    for(const delta of [{signed:undefined},{signed:3},{signed:-1},{signed:1.5},{slots:0},{slots:201},
      {id:'xx'}, {expires_ms:now}, {expires_ms:now-1},{expires_ms:undefined},{entry:{}},{project:false},
      {note:[]},{signers:[]},{signers:['de'.repeat(32)]}]){
      expect(waitingSummary([{...row,...delta}],key,now)).toEqual({rows:[],incomplete:true});
    }
  });
});
