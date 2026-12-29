// Run the candidate's actual SDK through the source bridge and host handlers, without a DOM,
// browser, wallet, network or signing. Only the transport and external state are fixtures.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import vm from 'node:vm';

assert.deepEqual(Object.keys(networkInterfaces()), ['lo'], 'Require loopback-only network namespace');
assert.equal(typeof window, 'undefined');
let forbiddenCalls = 0;
function forbidden() { forbiddenCalls++; throw Error('Forbidden external operation'); }
globalThis.fetch = globalThis.WebSocket = forbidden;

const root = new URL('../../frontend/', import.meta.url);
const bundle = resolve(process.argv[2]);
const sdk = readFileSync(resolve(bundle, 'site-sdk/v1.js'), 'utf8');
assert.equal(sdk === readFileSync(new URL('public/site-sdk/v1.js', root), 'utf8'), true, 'Different site SDK');
const runtime = new vm.Script(sdk, { filename:'site-sdk/v1.js' });
const { parse } = createRequire(new URL('package.json', root))('@babel/parser');
const jsx = readFileSync(new URL('src/sites/CreatorEventPage.jsx', root), 'utf8');
const parsed = parse(jsx, { sourceType:'module', plugins:['jsx'] });
const declarations = new Map();
function inspect(node) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' &&
      ['handlers','me','MIN_H','MAX_H','readTip'].includes(node.id.name)) {
    assert(!declarations.has(node.id.name));
    declarations.set(node.id.name, node.init);
  }
  if (node.type === 'FunctionDeclaration' && ['visitorTapped','readJson'].includes(node.id?.name)) {
    declarations.set(node.id.name, node);
  }
  for (const child of Object.values(node)) inspect(child);
}
inspect(parsed.program);
const text = node => jsx.slice(node.start, node.end);
const methods = declarations.get('handlers').properties;
function handler(name) {
  const members = methods.filter(p => p.key?.value === name);
  assert.equal(members.length, 1, 'Expected one host handler for '+name);
  assert.equal(members[0].value.type, 'ArrowFunctionExpression');
  return members[0].value;
}

// Fail closed when the candidate lacks a declaration or its host implementation. Do not
// evaluate a React bundle, or claim browser rendering or runtime reachability from this check.
const assets = resolve(bundle, 'assets');
const chunks = readdirSync(assets).filter(name => name.endsWith('.js'));
const read = name => readFileSync(resolve(assets, name), 'utf8');
const eventChunks = chunks.filter(name => /^CreatorEventPage-.*\.js$/.test(name));
assert.equal(eventChunks.length, 1, 'Missing or ambiguous CreatorEventPage chunk');
const eventChunk = read(eventChunks[0]);
const bridgeChunks = chunks.map(read).filter(s => s.includes('Not a bridge message.'));
assert.equal(bridgeChunks.length, 1, 'Missing or ambiguous bridge validator chunk');
const dispatch = bridgeChunks[0];
function requireBuilt(name, inline) {
  const member = JSON.stringify(name)+':';
  assert(dispatch.includes(member), 'Missing emitted validator for '+name);
  assert(inline ? eventChunk.includes(member) :
    dispatch.split(member).length > 2 || eventChunk.includes(member), 'Missing emitted handler for '+name);
}

const load = name => import(new URL('src/lib/'+name+'.js', root));
const { startBridge, outsideUrl } = await load('platform/bridge');
const { apiUrl } = await load('apiBase');
const { inRequestWindow } = await load('approvalWindow');
const { storeHandlers } = await load('platform/viewerStore');
const { siteStorageHandlers, memoryBackend } = await load('platform/siteStorage');
const { historyHandlers } = await load('platform/siteHistory');
const { netHandlers } = await load('platform/netBridge');
const { walletHandlers } = await load('platform/walletBridge');
const { addressOutputs, registryInstances } = await load('platform/eventCoins');
const { companionsOf } = await load('platform/companions');
const { descendantInstances } = await load('platform/descendantCoins');
const { readTx, getCoin, getInstancesFull, getAttestations } = await load('platform/api');
const { readChainTip } = await load('composer/nowDaa');
const { checkedItems } = await load('platform/attest');
const { chatMemoryStore } = await load('platform/chat/keys');
// Match Vite's extension resolution for the transitive extensionless local imports in chat.
const resolution = registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context); } catch (e) {
    if (e.code === 'ERR_MODULE_NOT_FOUND' && specifier.startsWith('.') &&
        context.parentURL?.startsWith(root.href+'src/')) return next(specifier+'.js', context);
    throw e;
  }
}});
const { chatHandlers } = await load('platform/chat/bridge');
const { findDue } = await load('platform/stepReadings');
resolution.deregister();

// One SDK instance, bridge and dispatch per case. Check the actual message source and reply
// correlation, including an old frame whose request the host must silently ignore.
async function exchange(name, invoke, run, stale = false) {
  const timers = new Map();
  let sent, received, host, child, pending, entered = 0, calls = 0;
  const frame = { contentWindow:{ postMessage(data) {
    calls++;
    received = structuredClone(data);
    child({ source:parent, data:received });
  } } };
  const parent = { postMessage(data) {
    assert.equal(sent, undefined);
    sent = structuredClone(data);
    pending = host({ source:stale ? {} : frame.contentWindow, data:sent });
  } };
  const win = {
    addEventListener(type, cb) { assert.equal(type, 'message'); host = cb; },
    removeEventListener(type, cb) { assert.equal(type, 'message'); assert.equal(cb, host); host = null; },
  };
  const stop = startBridge({ win, frame, handlers:{ [name]:p => { entered++; return run(p); } } });
  const window = { parent, addEventListener(type, cb) { if (type === 'message') child = cb; } };
  try {
    runtime.runInNewContext({
      window, URL, URLSearchParams, atob, btoa,
      setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
      clearTimeout(id) { timers.delete(id); },
    }, { timeout:1000 });
    const output = invoke(window.Covex).then(result => ({ result }), error => ({ error:error.message }));
    await pending;
    assert.equal(sent?.method, name);
    assert.equal(sent.cvx, 1);
    if (stale) {
      assert.equal(calls, 0);
      assert.equal(entered, 0);
      assert.equal(timers.size, 1);
      const [expire] = timers.keys();
      timers.delete(expire);
      expire(); // advance only the test frame's SDK wait, never send a fabricated reply
    } else {
      assert.equal(calls, 1, 'Expected exactly one host response to '+name);
      assert.equal(received.id, sent.id);
      assert.equal(received.cvx, 1);
    }
    assert.equal(timers.size, 0);
    const outcome = await output;
    if (received) assert.equal(received.ok, 'result' in outcome);
    return { entered, replies:calls, ...outcome };
  } finally { stop(); assert.equal(host, null); }
}

const cases = {};
function add(name, run) {
  assert(!Object.hasOwn(cases, name));
  cases[name] = run;
}
const pid = 'ab'.repeat(32), cid = 'cd'.repeat(32), txid = 'ef'.repeat(32);
const amount = '9007199254740993';

// Real memory backend with a preview and another project in the same store. Only the public
// live scope may be changed. The negative enumeration cases model unavailable storage.
const storageCalls = {
  get:(api, bad) => api.storage.get(bad ? '' : 'draft'),
  set:(api, bad) => api.storage.set(bad ? 'x'.repeat(201) : 'draft', new Uint8Array([0,2,254,255]).subarray(1,3)),
  delete:(api, bad) => api.storage.remove(bad ? '' : 'draft'),
  keys:api => api.storage.keys(),
  clear:api => api.storage.clear(),
  estimate:api => api.storage.estimate(),
  text:api => api.call('storage.text', {}),
};
for (const [action, invoke] of Object.entries(storageCalls)) {
  const name = 'storage.'+action;
  add(name, async bad => {
    const backend = memoryBackend();
    const prefix = 'live:'+pid+'\0';
    await backend.put(prefix+'draft', { page:2 });
    await backend.put(prefix+'ls:theme', 'mint');
    await backend.put(prefix+'ls:flag', false);
    await backend.put('preview:'+pid+'\0draft', 'preview');
    await backend.put('live:'+cid+'\0draft', 'other');
    const failing = bad && ['keys','clear','text','estimate'].includes(action);
    const handlers = siteStorageHandlers({ projectId:pid.toUpperCase(), scope:'live',
      backend:failing ? { ...backend, async entries() { throw Error('Storage unavailable'); } } : backend });
    const seen = await exchange(name, api => invoke(api, bad), handlers[name]);
    const contents = Object.fromEntries(await backend.entries(''));
    return { ...seen, contents };
  });
}

// Pre-seed independently of the handler to detect changes to the persisted slot, viewer or project.
const viewerCalls = {
  get:(api, bad) => api.store.get(bad ? 'invalid key' : 'mode'),
  set:api => api.store.set('mode', 'night'),
  delete:api => api.store.remove('mode'),
  keys:api => api.store.keys(),
};
for (const [action, invoke] of Object.entries(viewerCalls)) {
  const name = 'store.'+action;
  add(name, async bad => {
    const viewer = 'synthetic-reader';
    const slot = 'cvx.viewer.v1:'+pid+':';
    const records = new Map([[slot+viewer,'{"mode":"day","panel":"history"}'], [slot+'guest','{"mode":"guest"}']]);
    let writes = 0;
    const storage = {
      getItem:key => records.get(key) ?? null,
      setItem(key, value) { if (bad) throw Error('Read only'); records.set(key, value); writes++; },
    };
    const handlers = storeHandlers({projectId:pid.toUpperCase(), storage,
      getViewer:() => bad && action === 'keys' ? '' : viewer.toUpperCase() });
    const seen = await exchange(name, api => invoke(api, bad), handlers[name]);
    return { ...seen, writes, reader:JSON.parse(records.get(slot+viewer)), guest:JSON.parse(records.get(slot+'guest')) };
  });
}

// Inject a read-only transport at the public API boundary. There is no fallback to fetch.
const historyCalls = {
  list:(api, bad) => api.history.list({ before:'42-'+txid, address:'reader A', kind:'move', limit:bad ? 201 : 2 }),
  stats:api => api.history.stats(),
  leaderboard:(api, bad) => api.history.leaderboard({ by:bad ? 'unknown' : 'deposited', since:1000, until:2000, limit:10 }),
};
for (const [action, invoke] of Object.entries(historyCalls)) {
  const name = 'history.'+action;
  add(name, async bad => {
    const paths = [];
    const handlers = historyHandlers({ eventId:pid.toUpperCase(), fetchJson:async path => {
      paths.push(path);
      if (bad) throw Error('History unavailable');
      const state = { indexed:2, waiting:1, capped:true, indexing:true };
      if (path.endsWith('/stats')) return { state, stats:{ txs:2, deposited:amount, received:'125000000' } };
      if (path.includes('/leaderboard?')) return { state, by:'deposited', rows:[{ address:'reader A', deposited:amount }] };
      return { state, total:2, items:[{ txid, kind:'move', deposited:amount }], next:'41-'+cid };
    } });
    return { ...await exchange(name, api => invoke(api, bad), handlers[name]), paths };
  });
}
add('net.get', async bad => {
  const requests = [];
  const handlers = netHandlers({ apiUrl, fetchImpl:async (url, opts) => {
    requests.push({ url, method:opts.method, credentials:opts.credentials, redirect:opts.redirect, accept:opts.headers.accept });
    return Response.json({ count:3 });
  } });
  return { ...await exchange('net.get', api => api.net.get(bad ? '/settings' : '/explore?limit=3'), handlers['net.get']), requests };
});

const player = 'ff'.repeat(32); // invalid public key, used solely as a mute preference identifier
const chatCalls = {
  cost:api => api.chat.cost(),
  key:(api, bad) => api.chat.key(bad ? '' : 'lobby'),
  read:api => api.chat.read('lobby', 7),
  mute:(api, bad) => api.chat.mute(bad ? 'unavailable' : player.toUpperCase()),
  muted:api => api.chat.muted(),
};
for (const [action, invoke] of Object.entries(chatCalls)) {
  const name = 'chat.'+action;
  add(name, async bad => {
    const store = chatMemoryStore(), reads = [];
    const pref = pid+'|viewer|public|mute';
    if (action === 'muted') await store.put(pref, [player]);
    let viewer = bad && action === 'muted' ? 'other-reader' : '';
    const handlers = chatHandlers({ projectId:pid, store, viewer:() => viewer, api:{
      async list(room, after) {
        reads.push({ room, after });
        if (bad) viewer = 'changed-reader';
        return { binds:[], items:[], next:9 };
      },
    } });
    const seen = await exchange(name, api => invoke(api, bad), handlers[name], bad && action === 'cost');
    return { ...seen, reads, muted:await store.get(pref), slots:(await store.keys()).length };
  });
}

// No provider or keys. Even the connect case only reads a pre-existing, deliberately invalid
// display identity or refuses a gestureless request. Any attempt to open a wallet fails the run.
const account = { address:'invalid display account', canSignCovenant:false, network:'mainnet', walletMeta:{ name:'Reader' } };
const xonlyOfAddress = value => value === account.address ? 'invalid display key' : '';
add('wallet.info', async bad => {
  const handlers = walletHandlers({ getWallet:() => bad ? null : account, openWallet:forbidden, xonlyOf:xonlyOfAddress });
  return exchange('wallet.info', api => api.wallet.info(), handlers['wallet.info']);
});

const { p2shSpkHex } = await load('platform/codec');
const inline = {
  'ui.toast':(api, bad) => api.ui.toast(bad ? 'x'.repeat(201) : 'Saved locally'),
  'ui.copy':api => api.ui.copy('Event notes'),
  'ui.haptic':api => api.ui.haptic([12.7,-8,1100]),
  'ui.resize':(api, bad) => api.ui.resize(bad ? 20001 : 123),
  'ui.open':api => api.ui.open('https://example.invalid/Read this'),
  'ui.download':(api, bad) => api.ui.download('draft.txt', bad ? 'text/html' : 'text/plain', 'Tm90ZXM='),
  'page.back':api => api.pages.back(),
  'page.explore':api => api.backToExplore(),
  'live.state':api => api.live.state(),
  'wallet.address':api => api.wallet.address(),
  'wallet.connect':api => api.wallet.connect(),
  'chain.utxos':api => api.chain.utxos('kaspa:'+'0'.repeat(61)),
  'chain.coin':api => api.chain.coin(cid),
  'chain.tx':api => api.chain.tx(txid.toUpperCase()),
  'chain.tip':api => api.chain.tip(),
  'registry.instances':api => api.registry.instances('Book'),
  'registry.project':api => api.registry.project(),
  'registry.companions':api => api.registry.companions(),
  'attest.list':(api, bad) => api.attest.list(bad ? 'unknown' : 'reading', 'value:'),
  'steps.due':api => api.steps.due(),
};

// In-memory replies for the real API readers. Out-of-order outputs, precision beyond 2^53,
// stale status, duplicate outpoints, a partial registry and an unbound step are intentional.
function reader(name, bad, trace) {
  return async (url, options = {}) => {
    assert.equal(options.method ?? 'GET', 'GET');
    assert.equal(options.body, undefined);
    trace.push(url);
    if (url === '/api/status') return Response.json({ network:'mainnet', node_connected:true,
      node_sync:{ mainnet:{ connected:true, stalled:false, tip_daa:300, last_ok_age_secs:bad && name === 'chain.tip' ? 10000 : 0 } } });
    if (url.startsWith('/api/address/')) {
      const row = { outpoint:{ transactionId:txid, index:4 }, utxoEntry:{
        amount, blockDaaScore:299, scriptPublicKey:{ version:0, scriptPublicKey:'AA' }, covenantId:cid } };
      return Response.json(bad ? [row, row] : [row]);
    }
    if (url === '/api/platform/coins/'+cid) return bad ? Response.json({ message:'Coin unavailable' }, {status:404}) :
      Response.json({ covenant_id:cid, value_sompi:amount });
    if (url.startsWith('https://api.kaspa.org/transactions/')) return Response.json({
      transaction_id:txid, is_accepted:true, block_time:5000, payload:'AB', inputs:[],
      outputs:[{ index:bad ? 2 : 1, amount, script_public_key:'FF' }, { index:0, amount:10000, script_public_key:'AA' }],
    });
    if (url.startsWith('/api/platform/projects/'+pid+'/instances')) {
      const row = { contract:'Book', txid, index:0, unspent:true, value:amount, covenant_id:cid };
      if (name === 'steps.due') {
        row.state_hex = '0101';
        row.observation = { txid, index:0, value_sompi:amount, block_daa_score:290,
          script_public_key_hex:bad ? '00' : p2shSpkHex(Uint8Array.of(0,1,1,0)) };
      }
      return Response.json({ project:pid, instances:[row], children:[], node_read:true, truncated:bad && name === 'registry.instances' });
    }
    if (url.startsWith('/api/platform/projects/'+pid+'/attestations/')) {
      return Response.json({ items:[{ message:'value:unknown' }] }); // unsigned claims must not escape
    }
    return forbidden();
  };
}

function fixture(name, bad, trace) {
  const project = { id:pid, record:{ name:'Field notes', contracts:[{ name:'Book' }] } };
  if (name === 'registry.companions') {
    project.record.contracts.push({ name:'Page', companion_of:bad ? ' ' : 'Book' });
    project.compiled = { Page:{ template_hash:[0,1,254,255], code_prefix_hex:'01', code_suffix_hex:'02' } };
  }
  if (name === 'attest.list') project.record.attesters = [{ label:'reading', pubkey:player, source_url:'https://example.invalid' }];
  if (name === 'steps.due') {
    project.compiled = { Book:{ state_len:2, state_fields:[{ name:'ready', type:{kind:'bool'} }],
      code_prefix_hex:'00', code_suffix_hex:'00', entries:{ advance:{ params:[], dispatch_tag:'01' } } } };
    project.record.steps = [{ contract:'Book', label:'Continue', entry:'advance', fee:'10000', budget:100,
      when:[{ left:'tip_daa - coin_daa', op:'>=', right:'10' }], outputs:[{ to:'script:00', value:'value - fee' }] }];
  }
  const frame = {}, walletRef = { current:bad ? null : account };
  let blob;
  const context = vm.createContext({
    project, pid, addressOutputs, registryInstances, descendantInstances, companionsOf, checkedItems, findDue,
    liveState:{ current:bad ? 'closed' : 'open' }, frameRef:{ current:frame }, walletRef,
    xonlyOfAddress, walletHandlers, openWallet:forbidden, outsideUrl, inRequestWindow, apiUrl,
    getCoin:(id) => getCoin(id, { fetchImpl:transport }),
    readTx:(id) => readTx(id, { fetchImpl:transport }),
    readChainTip:(network, opts) => readChainTip(network, { ...opts, fetchImpl:transport }),
    getInstancesFull:(id, opts, contract) => getInstancesFull(id, { ...opts, fetchImpl:transport }, contract),
    getAttestations:(id, label, opts, prefix) => getAttestations(id, label, { ...opts, fetchImpl:transport }, prefix),
    reviews:{ signal:() => new AbortController().signal }, fetch:transport,
    say:value => trace.push(value), setHeight:value => trace.push(value),
    askLeave:url => { trace.push(url); return false; },
    window:{
      history:{ back:() => trace.push('back') }, location:{ assign:url => trace.push(url) },
      setTimeout(fn, ms) { trace.push(ms); fn(); },
    },
    navigator:{
      userActivation:{ isActive:!bad },
      clipboard:{ async writeText(value) { if (bad) throw Error('Clipboard unavailable'); trace.push(value); } },
      vibrate(value) { trace.push(value); return !bad; },
    },
    document:{
      activeElement:frame, body:{ appendChild(el) { trace.push(el.localName); } },
      createElement(localName) { return { localName,
        click() { trace.push([this.href,this.download,this.rel]); }, remove() { trace.push('remove'); } }; },
    },
    URL:{ createObjectURL(value) { blob = value; return 'blob:fixture'; }, revokeObjectURL(url) { trace.push(url); } },
    atob, Blob, Uint8Array,
  });
  function transport(...args) { return reader(name, bad, trace)(...args); }
  const compile = node => vm.runInContext('('+text(node)+')', context, { timeout:1000 });
  for (const key of ['MIN_H','MAX_H','visitorTapped','readJson','readTip']) context[key] = compile(declarations.get(key));
  context.me = compile(declarations.get('me').arguments[0]); // useCallback's exact body
  return { run:compile(handler(name)), blob:() => blob, transport };
}
for (const [name, invoke] of Object.entries(inline)) {
  add(name, async bad => {
    const trace = [];
    const env = fixture(name, bad, trace);
    const stale = bad && ['registry.project','page.back','page.explore'].includes(name);
    const start = Date.now();
    // findDue passes the signal to two imported readers that bind globalThis.fetch by default.
    if (name === 'steps.due') globalThis.fetch = env.transport;
    try {
      const seen = await exchange(name, api => invoke(api, bad), env.run, stale);
      if (name === 'chain.tip' && seen.result) {
        const { at, ...rest } = seen.result;
        seen.result = { ...rest, sampledDuringCall:Number.isSafeInteger(at) && at >= start && at <= Date.now() };
      }
      if (env.blob()) trace.push([env.blob().type, await env.blob().text()]);
      return { ...seen, trace };
    } finally { globalThis.fetch = forbidden; }
  });
}

const observations = {};
for (const [name, run] of Object.entries(cases)) {
  requireBuilt(name, Object.hasOwn(inline, name));
  const positive = await run(false);
  assert('result' in positive, name+' unexpectedly refused: '+positive.error);
  observations['bridge:'+name] = { positive, negative:await run(true) };
}
assert.equal(forbiddenCalls, 0, 'External call attempted');
process.stdout.write(JSON.stringify(observations));
