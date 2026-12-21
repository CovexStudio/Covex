import { expect, it, vi } from 'vitest';
import { listingReads } from '../listingReads.js';
import { clearCreatorCache, creatorPending, resolveCreators, rowCreator } from '../creatorResolve.js';
import { createEdgeReadPacer } from '../edgeReadPace.js';
import { readStudioConfigByAlias } from '../studioConfigAlias.js';

function restore(host) {
  host.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
}

it.each(['beforeunload', 'pagehide'])('stops creator batches on %s and ignores late replies after Back', async event => {
  clearCreatorCache();
  const host = new EventTarget();
  const rows = ['ab','cd'].map(prefix => ({ tx_id: prefix.repeat(32) }));
  const first = Promise.withResolvers();
  const waves = [];
  const fetcher = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({ creator_addr: 'owner' });
  const clean = listingReads(signal => {
    waves.push(resolveCreators(rows, id => fetcher(id, signal), () => signal.aborted));
  }, host);
  host.dispatchEvent(new Event(event));
  expect(fetcher.mock.calls[0][1].aborted).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(rows.every(creatorPending)).toBe(true);
  restore(host);
  restore(host);
  expect(waves).toHaveLength(2);
  expect(await waves[1]).toBe(2);
  first.resolve({ creator_addr: 'old' });
  expect(await waves[0]).toBe(0);
  expect(rows.map(rowCreator)).toEqual(['owner','owner']);
  clean();
  restore(host);
  expect(waves).toHaveLength(2);
  clearCreatorCache();
});

it('cancels the queued alias without aborting another consumer of the same public read', async () => {
  const host = new EventTarget();
  const answer = Promise.withResolvers();
  const fetchImpl = vi.fn(() => answer.promise);
  const { pacedFetch } = createEdgeReadPacer({ fetchImpl, maxConcurrent: 1 });
  const other = pacedFetch('/api/terminal-config/item');
  let lookup;
  const clean = listingReads(signal => {
    lookup = readStudioConfigByAlias('item', path => pacedFetch('/api'+path, { signal }));
  }, host);
  await Promise.resolve();
  host.dispatchEvent(new Event('beforeunload'));
  await expect(lookup).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchImpl.mock.calls[0][1].signal.aborted).toBe(false);
  answer.resolve(new Response('{"revision":7}'));
  expect(await (await other).json()).toEqual({ revision: 7 });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  clean();
});
