import { apiUrl } from '../apiBase';

export function chessTableUrl(id) {
  return apiUrl(`/chess-table/${encodeURIComponent(id)}`);
}

function jsonType(response) {
  const type = response?.headers?.get?.('content-type') || '';
  return type.toLowerCase().includes('application/json');
}

export async function fetchChessTable(id, fetcher = fetch) {
  const response = await fetcher(chessTableUrl(id), { cache: 'no-store' });
  if (response?.status === 404) return null;
  if (!response?.ok || !jsonType(response)) {
    throw new Error('Chess table sync is unavailable.');
  }
  const body = await response.json();
  if (!body || body.success !== true || !body.chess || String(body.chess.hostTx || '').toLowerCase() !== String(id).toLowerCase()) {
    throw new Error(body?.error || 'Chess table sync is unavailable.');
  }
  return body.chess;
}

function localSeekingTables() {
  try {
    const rows = JSON.parse(typeof localStorage === 'undefined' ? '[]' : (localStorage.getItem('cvx-chess-matches-v2') || '[]'));
    return Array.isArray(rows) ? rows.filter((row) => row && row.status === 'seeking' && row.hostTx) : [];
  } catch {
    return [];
  }
}

function mergeSeeking(rows) {
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    const id = String(row?.hostTx || '').toLowerCase();
    if (!id || seen.has(id) || row.status !== 'seeking') continue;
    seen.add(id);
    out.push(row);
  }
  return out;
}

let lobbyListMissing = false;

export function resetChessLobbyMiss() {
  lobbyListMissing = false;
}

export async function fetchChessLobby(fetcher = fetch) {
  let remote = [];
  if (!lobbyListMissing) {
    try {
      const response = await fetcher(apiUrl('/chess-tables'), { cache: 'no-store' });
      if (response?.status === 404) {
        lobbyListMissing = true;
      } else if (response?.ok && jsonType(response)) {
        const body = await response.json().catch(() => null);
        if (body && body.success === true && Array.isArray(body.tables)) remote = body.tables;
      }
    } catch { /* local seats still list */ }
  }
  return mergeSeeking([...remote, ...localSeekingTables()]);
}

export async function postChessTable(row, fetcher = fetch) {
  const id = String(row?.hostTx || '');
  const response = await fetcher(chessTableUrl(id), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(row),
    cache: 'no-store',
  });
  if (!jsonType(response)) {
    throw new Error('Chess table sync is unavailable.');
  }
  const body = await response.json().catch(() => null);
  if (!response?.ok || !body || body.success !== true || String(body.chess?.hostTx || '').toLowerCase() !== id.toLowerCase()) {
    throw new Error(body?.error || 'Could not save this chess table.');
  }
  return body.chess;
}
