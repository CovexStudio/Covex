import { beforeEach, describe, expect, it } from 'vitest';
import { fetchChessLobby, fetchChessTable, postChessTable, resetChessLobbyMiss } from './tableSync';

const ID = 'ab'.repeat(32);

function response({ status = 200, type = 'application/json', body = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => type },
    json: async () => body,
  };
}

describe('chess table sync', () => {
  beforeEach(() => {
    resetChessLobbyMiss();
  });

  it('saves through the API and returns the stored seat', async () => {
    const calls = [];
    const chess = { hostTx: ID, status: 'seeking' };
    const saved = await postChessTable(chess, async (url, options) => {
      calls.push({ url, options });
      return response({ body: { success: true, chess } });
    });
    expect(saved).toEqual(chess);
    expect(calls[0].url).toBe(`/api/chess-table/${ID}`);
    expect(calls[0].options.method).toBe('POST');
  });

  it('refuses the website HTML that used to stand in for a saved table', async () => {
    const html = response({ type: 'text/html', body: {} });
    await expect(postChessTable({ hostTx: ID }, async () => html)).rejects.toThrow(/unavailable/);
    await expect(fetchChessTable(ID, async () => html)).rejects.toThrow(/unavailable/);
  });

  it('reads a saved seat and treats a missing one as empty', async () => {
    const chess = { hostTx: ID, status: 'seeking' };
    await expect(fetchChessTable(ID, async () => response({ body: { success: true, chess } }))).resolves.toEqual(chess);
    await expect(fetchChessTable(ID, async () => response({ status: 404, body: { success: false } }))).resolves.toBeNull();
  });

  it('lists seeking tables and treats a missing lobby route as empty', async () => {
    const tables = [{ hostTx: ID, status: 'seeking', stakeKas: 1 }];
    await expect(fetchChessLobby(async () => response({ body: { success: true, tables } }))).resolves.toEqual(tables);
    await expect(fetchChessLobby(async () => response({ status: 404, body: { success: false } }))).resolves.toEqual([]);
  });

  it('does not keep hitting a missing lobby route', async () => {
    let n = 0;
    const missing = async () => {
      n += 1;
      return response({ status: 404, body: { success: false } });
    };
    await expect(fetchChessLobby(missing)).resolves.toEqual([]);
    await expect(fetchChessLobby(missing)).resolves.toEqual([]);
    expect(n).toBe(1);
  });
});
