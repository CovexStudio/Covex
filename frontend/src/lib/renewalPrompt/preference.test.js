import {describe,it,expect,vi} from 'vitest';
import {disablePrompt} from './preference.js';

const address='fixtureA';
const nonce='a914317c-bde3-4f26-89cb-87e73cc9ef76';
const challenge={nonce,message:'covex-renewal-prompt:'+address+':'+nonce};
const receipt={ok:true,address,renewal_prompt_enabled:false};
function fixture() {
  const session=new AbortController();
  const read=vi.fn(async()=>challenge);
  const review=vi.fn(async()=>'fixture-approval');
  const write=vi.fn(async()=>receipt);
  return {session,read,review,write,run:()=>disablePrompt(address,session.signal,read,review,write)};
}
describe('renewal prompt scope',()=>{
  it('disables the named preference on one explicit review and a matching reply',async()=>{
    const f=fixture();
    expect(await f.run()).toBe(true);
    expect(f.review).toHaveBeenCalledExactlyOnceWith(challenge.message,null,f.session.signal);
    expect(f.write).toHaveBeenCalledExactlyOnceWith({address,enabled:false,signature:'fixture-approval',nonce});
  });
  it.each(['read','review','write'])('stops after %s if the original provider unmounts',async phase=>{
    const f=fixture();
    f[phase].mockImplementationOnce(async()=>{
      f.session.abort();
      return {read:challenge,review:'fixture-approval',write:receipt}[phase];
    });
    expect(await f.run()).toBe(false);
    if(phase==='read')expect(f.review).not.toHaveBeenCalled();
    if(phase!=='write')expect(f.write).not.toHaveBeenCalled();
  });
  it.each([null,{}, {message:'other'}, {nonce:'invalid'}, {error:'expired'}, {ok:false},
    {message:challenge.message.replace('fixtureA','fixtureB')},
    {nonce:'a914317c-bde3-4f26-89cb-87e73cc9ef77'}])('never reviews a substituted or failed challenge %j',async patch=>{
    const f=fixture();
    f.read.mockResolvedValueOnce(patch&&Object.keys(patch).length?{...challenge,...patch}:patch);
    expect(await f.run()).toBe(false);
    expect(f.review).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
  });
  it.each([null,{},true,'',false])('does not send an invalid approval %j',async reply=>{
    const f=fixture();
    f.review.mockResolvedValueOnce(reply);
    expect(await f.run()).toBe(false);
    expect(f.write).not.toHaveBeenCalled();
  });
  it.each([null,{ok:true},{...receipt,address:'fixtureB'},{...receipt,renewal_prompt_enabled:0},
    {...receipt,ok:'true'},{...receipt,error:'expired'}])('requires explicit acknowledgment for this account %j',async reply=>{
    const f=fixture();
    f.write.mockResolvedValueOnce(reply);
    expect(await f.run()).toBe(false);
  });
});
