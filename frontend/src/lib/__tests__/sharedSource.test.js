import {it,expect} from 'vitest';
import {encodeBuildShare,decodeBuildShare,sourceShareLink,readSharedSource} from '../sharedSource.js';

const net='mainnet';
const source='\r\n  // κόσμος ☀\nOP_1 \r\n';
it.each(['silverscript','argent','script'])('shares only the original %s text in a fragment',language=>{
  const url = new URL(sourceShareLink(source,language,net),'https://covex.studio');
  expect(url.pathname).toBe('/build');
  expect(url.search).toBe('');
  expect(readSharedSource(url.hash,net)).toMatchObject({source,language,network:net});
  expect(readSharedSource(url.hash.slice(0,-5),net)).toBeNull();
  expect(readSharedSource(url.hash,'another-network')).toBeNull();
});
it('preserves line endings and spaces in legacy imports',()=>{
  expect(decodeBuildShare(encodeBuildShare(source))).toBe(source);
  expect(decodeBuildShare('AAAA')).toBe('');
});
it.each(['', '  ', 'private_key = example', 'seed phrase: example', 'A'.repeat(100001), 'bad\0text'])('does not create an unsafe source link, case %#',text=>{
  expect(sourceShareLink(text,'script',net)).toBe('');
  expect(encodeBuildShare(text)).toBe('');
});
