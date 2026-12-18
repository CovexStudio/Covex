// Run the actual README snippets in a new browser context, with the local
// Studio SDK and injected provider module. No RPC, wallet or credentials.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(new URL('../../frontend/package.json', import.meta.url));
const { chromium } = require('playwright');
const source = path => readFileSync(new URL(path,import.meta.url),'utf8');
function snippet(path,language) {
  const match=source(path).split('```'+language+'\n');
  assert.equal(match.length,2,'Expected one example in '+path);
  return match[1].split('\n```')[0];
}
const sample=snippet('../../README.md','html');
const status=snippet('../../../Covex-Wallet/README.md','js');
const observe=snippet('../../../Covex-Wallet/docs/index.md','js');
const files=new Map([
  ['/site-sdk/v1.js',source('../../frontend/public/site-sdk/v1.js')],
  ['/providerShape.js',source('../../frontend/src/wallet/ext/providerShape.js')],
  ['/messages.js',source('../../frontend/src/wallet/ext/messages.js')],
]);
const browser=await chromium.launch();
const context=await browser.newContext({serviceWorkers:'block'});
const page=await context.newPage();
const issues=[];
page.on('pageerror',()=>issues.push('Example threw'));
page.setDefaultTimeout(4000);
await context.route('**/*',route=>{
  const url = new URL(route.request().url());
  if(url.origin==='https://docs.test') {
    if(url.pathname==='/') return route.fulfill({ contentType:'text/html', body:'<!doctype html><body></body>' });
    if(url.pathname==='/studio') return route.fulfill({contentType:'text/html',body:sample});
    if(files.has(url.pathname)) return route.fulfill({contentType:'text/javascript',body:files.get(url.pathname)});
  }
  issues.push('Unexpected request');
  return route.abort();
});
try {
  for (const [result,expected] of [
    [{daa:'12345'},'DAA score 12345'],[{daa:'0'},'Chain data unavailable'],[null,'Chain data unavailable'],
  ]) {
    await page.goto('https://docs.test/');
    await page.evaluate(result=>{
      const frame=document.createElement('iframe');
      window.requests=[];
      window.addEventListener('message',e=>{
        if(e.source!==frame.contentWindow||!e.data?.method) return;
        const {id,method}=e.data;
        window.requests.push(method);
        const value=method==='chain.tip'?result:{};
        frame.contentWindow.postMessage({id,cvx:1,ok:!!value,result:value},e.origin);
      });
      frame.src='/studio';
      document.body.append(frame);
    },result);
    await page.frameLocator('iframe').getByText(expected,{exact:true}).waitFor();
    const calls=await page.evaluate(()=>window.requests);
    assert.equal(calls.filter(c=>c==='chain.tip').length,1);
    assert(!calls.some(c=>/^(wallet|tx)\./.test(c)));
  }
  await page.goto('https://docs.test/');
  await page.addScriptTag({content:status+'\n'+observe});
  const result=await page.evaluate(async () => {
    const {createCovexProvider}=await import('/providerShape.js');
    const requests=[];
    let network='mainnet';
    let connected=false;
    const provider=createCovexProvider(async type=>{
      requests.push(type);
      if(type==='covex.page.getNetwork') return network;
      if(type==='covex.page.getAccounts') return connected?['fixture']:[];
      throw new Error('Unexpected non-read call');
    });
    const output=[await walletStatus(undefined),await walletStatus(provider)];
    connected=true;
    output.push(await walletStatus(provider));
    network='testnet';
    output.push(await walletStatus(provider));
    output.push(await walletStatus(createCovexProvider(()=>Promise.reject(new Error('Unavailable')))));
    let invalidated=0;
    const stop=observeWallet(provider,()=>{ invalidated++; });
    provider._emit('accountsChanged',[]);
    provider._emit('networkChanged','testnet');
    stop();
    provider._emit('networkChanged','mainnet');
    provider._emit('accountsChanged',[]);
    return {output,invalidated,requests};
  });
  assert.deepEqual(result.output,['Covex Wallet unavailable','Unlock or connect','Connected','Check the selected network','Wallet did not respond']);
  assert.equal(result.invalidated,2);
  assert(result.requests.every(call=>['covex.page.getNetwork','covex.page.getAccounts'].includes(call)));
  assert.deepEqual(issues,[]);
  console.log('Passed 3 chain responses, 5 wallet states and listener cleanup in isolated Chromium.');
} finally { await browser.close(); }
