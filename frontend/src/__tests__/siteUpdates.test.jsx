import { it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ErrorBoundary from '../components/ErrorBoundary.jsx';

function renderFailure(message) {
  const boundary = new ErrorBoundary({});
  boundary.state = ErrorBoundary.getDerivedStateFromError(new TypeError(message));
  return renderToStaticMarkup(boundary.render());
}

it.each([
  "Failed to fetch dynamically imported module: https://local.invalid/assets/Roadmap-hash.js",
  "error loading dynamically imported module: https://local.invalid/assets/Roadmap-hash.js",
  "'text/html' is not a valid JavaScript MIME type for module script 'https://local.invalid/assets/Roadmap-hash.js'.",
  "'text/plain' is not a valid JavaScript MIME type for module script 'https://local.invalid/assets/OpcodeCookbook-hash.js'.",
])('offers recovery without exposing a failed module URL for %s', message => {
  const html = renderFailure(message);
  expect(html).toContain('Page files unavailable');
  expect(html).toContain('check wallet history first');
  expect(html).toContain('Reload Page');
  expect(html).toContain('open this page in a new tab');
  expect(html).toContain('href="/recover"');
  expect(html).not.toContain('local.invalid');
  expect(html).not.toContain('<pre');
});

it.each([
  "Cannot read properties of undefined (reading 'script')",
  "'text/html' is not a valid JavaScript MIME type for an uploaded file.",
])('keeps unrelated type failures on the generic error panel for %s', message => {
  const html = renderFailure(message);
  expect(html).toContain('Something went wrong');
  expect(html).not.toContain('Page files unavailable');
});

function worker() {
  const handlers = {};
  const data = new Map();
  const names = ['covex-v9','covex-v10','covex-v11','wallet-offline','covex-wallet-v9','guide'];
  const caches = {
    keys:async()=>names,
    delete:vi.fn(async()=>true),
    match:vi.fn(async(key,options)=>options?.cacheName ? data.get(key) : undefined),
    open:async()=>({put:vi.fn(async(key,res)=>data.set(key,res)), addAll:async()=>{}}),
  };
  const host={self:{
    addEventListener:(name,fn)=>{handlers[name]=fn;},clients:{claim:async()=>{}},skipWaiting:async()=>{},
    location:new URL('https://local.invalid/sw.js'),caches,
  },caches,URL,Response,fetch:vi.fn()};
  vm.runInNewContext(readFileSync(new URL('../../public/sw.js',import.meta.url),'utf8'),host);
  const event=(path,mode='cors')=>{
    let reply;
    const pending=[];
    handlers.fetch({request:{method:'GET',mode,url:'https://local.invalid'+path},
      respondWith:r=>{reply=r;},waitUntil:r=>pending.push(r)});
    return {reply,pending};
  };
  return {handlers,data,caches,host,event};
}

it('registers the same new generation as the public cache and retires the research client',()=>{
  const shell=readFileSync(new URL('../main.jsx',import.meta.url),'utf8');
  const sw=readFileSync(new URL('../../public/sw.js',import.meta.url),'utf8');
  const version=shell.match(/\/sw\.js\?site=(\d+)/)?.[1];
  expect(Number(version)).toBeGreaterThan(10);
  expect(sw).toContain(`const CACHE = 'covex-v${version}'`);
});

it('suppresses legacy query strings before loading any site assets',()=>{
  const html=readFileSync(new URL('../../index.html',import.meta.url),'utf8');
  const policy=html.indexOf('<meta name="referrer" content="no-referrer"');
  expect(policy).toBeGreaterThan(0);
  expect(policy).toBeLessThan(html.search(/<(?:script|link)\b/i));
});

it('only purges the superseded site caches',async()=>{
  const {handlers,caches}=worker();
  let activation;
  handlers.activate({waitUntil:p=>{activation=p;}});
  await activation;
  expect(caches.delete.mock.calls).toEqual([['covex-v9'],['covex-v10']]);
});

it('does not cache an HTML fallback as a lazy chunk or replace the shell with recovery pages',async()=>{
  const {data,caches,event,host}=worker();
  host.fetch.mockResolvedValue(new Response('<p>Wrong document</p>',{headers:{'content-type':'text/html'}}));
  for (const [path,mode] of [['/assets/Section-hash.js','cors'],['/tools/cold-recovery/','navigate']]) {
    const {reply,pending}=event(path,mode);
    await reply;
    await Promise.all(pending);
  }
  expect(data.size).toBe(0);
  expect(caches.match.mock.calls.every(([,options])=>options?.cacheName)).toBe(true);
  expect(event('/release.json').reply).toBeUndefined();
  expect(event('/wallet/assets/wallet.js').reply).toBeUndefined();
});

it('never reloads the route or touches private session data on a missing lazy import',()=>{
  const reload=vi.fn();
  const setItem=vi.fn();
  vi.stubGlobal('window',{location:{reload},setTimeout:vi.fn()});
  vi.stubGlobal('sessionStorage',{getItem:()=>null,setItem});
  try {
    const boundary=new ErrorBoundary({});
    const error=new TypeError('Failed to fetch dynamically imported module');
    boundary.componentDidCatch?.(error,{});
    expect(reload).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
  } finally {vi.unstubAllGlobals();}
});

it('stops new hosted, extension, connector and standalone requests while preserving in-flight responses', async()=>{
  const {flagSiteUpdate,watchSiteUpdates} = await import('../lib/siteUpdate.js');
  const {boundedPayment,reviewedSigner} = await import('../lib/signingRequest.js');
  const {sendWithProvider} = await import('../lib/walletSendAdapters.js');
  const {payFromExtension} = await import('../lib/extPay.js');
  const {walletReviewRequest} = await import('../lib/walletReviewRequest.js');
  const address='kaspa:q'+'w'.repeat(60);
  const send=vi.fn();
  const result=Promise.withResolvers();
  const inFlight=walletReviewRequest(null,()=>result.promise);
  const notify=vi.fn(),stop=watchSiteUpdates(notify);
  const extension=payFromExtension({walletId:'KasWare',to:address,amountKas:'1',win:{kasware:{
    requestAccounts:async()=>[address],getNetwork:async()=>'kaspa_mainnet',
    getBalance:async()=>{flagSiteUpdate();return {total:'900000000000'};},
    sendKaspa:send,
  }}});
  await expect(extension).resolves.toMatchObject({stage:'review',error:expect.stringMatching(/Reload Covex/)});
  flagSiteUpdate();
  expect(notify).toHaveBeenCalledTimes(1);
  stop();
  await expect(boundedPayment({current:null},async()=>true,send)).rejects.toMatchObject({beforeDispatch:true});
  for (const provider of [{isCovexHosted:true,isCovex:true},{isCovex:true},{isCovex:false}]) {
    const signer=reviewedSigner({...provider,signPskt:send},()=>{},undefined);
    expect(()=>signer.signPskt({})).toThrow(/Reload Covex/);
  }
  for(const provider of [{sendTransaction:send},{request:send},{sendKaspa:send}]){
    await expect(sendWithProvider(provider,'KasWare',address,100000000n)).rejects.toMatchObject({beforeDispatch:true});
  }
  expect(send).not.toHaveBeenCalled();
  result.resolve({receipt:'fixture'});
  await expect(inFlight).resolves.toEqual({receipt:'fixture'});
});

function lifecycle(handlers, phase) {
  const pending = [];
  handlers[phase]({waitUntil: promise => pending.push(promise)});
  expect(pending.length).toBeGreaterThan(0);
  return Promise.all(pending);
}

it.each(['open','addAll','keys','delete'])('keeps the worker update usable when cache %s fails', async operation => {
  const {handlers,caches,host}=worker();
  host.self.skipWaiting=vi.fn(async()=>{});
  host.self.clients.claim=vi.fn(async()=>{});
  const refuse=vi.fn(async()=>{throw new DOMException('Unavailable','QuotaExceededError');});
  if (operation==='addAll') caches.open=async()=>({addAll:refuse});
  else caches[operation]=refuse;
  await lifecycle(handlers,'install');
  expect(host.self.skipWaiting).toHaveBeenCalledOnce();
  await lifecycle(handlers,'activate');
  expect(refuse).toHaveBeenCalledTimes(operation==='delete'?2:1);
  expect(host.self.clients.claim).toHaveBeenCalledOnce();
  if (operation==='delete') expect(refuse.mock.calls).toEqual([['covex-v9'],['covex-v10']]);
});

it('reports a worker lifecycle failure separately from unavailable storage',async()=>{
  const {handlers,host}=worker();
  host.self.skipWaiting=async()=>{throw new Error('install refused');};
  await expect(lifecycle(handlers,'install')).rejects.toThrow('install refused');
  host.self.clients.claim=async()=>{throw new Error('claim refused');};
  await expect(lifecycle(handlers,'activate')).rejects.toThrow('claim refused');
});

it('keeps the network response when the browser denies cache access synchronously', async()=>{
  const {caches,event,host}=worker();
  const blocked=vi.fn(()=>{throw new DOMException('Storage blocked','SecurityError');});
  caches.match=blocked;
  caches.open=blocked;
  host.fetch.mockResolvedValue(new Response('valid module',{headers:{'content-type':'application/javascript'}}));
  const {reply,pending}=event('/assets/LogicStudio-bundle.js');
  const [response]=await Promise.all([reply,...pending]);
  expect(await response.text()).toBe('valid module');
  expect(host.fetch).toHaveBeenCalledOnce();
  expect(blocked).toHaveBeenCalledTimes(2);
  expect(event('/api/health').reply).toBeUndefined();
});
