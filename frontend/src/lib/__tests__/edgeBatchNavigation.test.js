import { expect, it, vi } from 'vitest';
import { createEdgeReadPacer } from '../edgeReadPace.js';

const url = '/api/address/balances?addresses=kaspa%3Afirst%2Ckaspa%3Asecond';

it('cancels the Explore balance batch before WebKit tears down the old page', async () => {
  const host = new EventTarget();
  vi.stubGlobal('window',host);
  const started = Promise.withResolvers();
  const fetchImpl = vi.fn((_url,{signal}) => new Promise((_resolve,reject) => {
    started.resolve(signal);
    signal.addEventListener('abort', () => reject(new Error('interrupted')));
  }));
  const ctrl = new AbortController();
  const {pacedFetch} = createEdgeReadPacer({fetchImpl});
  const result = pacedFetch(url, {signal:ctrl.signal}).catch(error=>error.name);
  try {
    const signal = await started.promise;
    host.dispatchEvent(new Event('beforeunload'));
    expect(signal.aborted).toBe(true);
    expect(await result).toBe('AbortError');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  } finally {
    ctrl.abort();
    await result;
    vi.unstubAllGlobals();
  }
});

it('does not register an unload handler for a write, a lookalike or a query string', async () => {
  const host = new EventTarget();
  vi.stubGlobal('window',host);
  const add=vi.spyOn(host,'addEventListener');
  const remove=vi.spyOn(host,'removeEventListener');
  try {
    const {pacedFetch}=createEdgeReadPacer({fetchImpl:async()=>new Response('{}')});
    await pacedFetch(url,{method:'POST'});
    await pacedFetch('/api/address/balances-list');
    await pacedFetch('/api/submit?next=/address/balances');
    expect(add).not.toHaveBeenCalled();
    await pacedFetch(url);
    expect(add).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith('beforeunload',add.mock.calls[0][1]);
  } finally { vi.unstubAllGlobals(); }
});
