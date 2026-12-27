import {it,expect} from 'vitest';
import {mobileEventUrl} from '../walletButtonHelpers.js';

const origin='https://covex.studio', id='9f'.repeat(32);
it.each(['/covenant/'+id,'/studio/c/'+id,'/covenant/e/'+id+'/'+id,'/studio/c/raffle/'+id,'/c/chess/'+id+'/'+id])('copies the public path alone on %s',path=>{
  expect(mobileEventUrl(new URL(origin+path+'?p.name=local#attachment'))).toBe(origin+path);
});
it.each(['/build#source=marker','/cosign#slot.'+id,'/recover?record=marker','/address/account','/studio/w/'+id,'/covenant/'+id+'/fix','/studio/c/private-text'])('does not share %s from wallet help',url=>{
  expect(mobileEventUrl(new URL(origin+url))).toBe('');
});
