// Many pools, kept in the browser. A pool is one booking plus the positions
// people have described. Nothing here is broadcast.

const KEY = 'covex-two-outcome-pools-v1';

function memory() {
  const box = new Map();
  return {
    getItem: (key) => (box.has(key) ? box.get(key) : null),
    setItem: (key, value) => { box.set(key, String(value)); },
  };
}

function read(storage) {
  try {
    const parsed = JSON.parse(storage.getItem(KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function write(storage, pools) {
  storage.setItem(KEY, JSON.stringify(pools));
}

export function listPools(storage = memory()) {
  return read(storage);
}

export function openPool(pool, storage = memory()) {
  if (!pool || pool.kind !== 'two_outcome_pool' || !pool.requestId) {
    throw new Error('Open a pool from a two-outcome booking.');
  }
  const next = {
    ...pool,
    positions: Array.isArray(pool.positions) ? pool.positions : [],
    openedAt: pool.openedAt || Date.now(),
  };
  const pools = read(storage).filter((row) => row.id !== next.id);
  pools.unshift(next);
  write(storage, pools);
  return next;
}

export function addPosition(poolId, position, storage = memory()) {
  const pools = read(storage);
  const pool = pools.find((row) => row.id === poolId);
  if (!pool) throw new Error('That pool is not on this browser.');
  if (pool.positions.length >= 8) throw new Error('This pool already has 8 positions.');
  const row = {
    id: position.id || `${poolId}:${pool.positions.length + 1}`,
    side: position.side,
    stake: position.stake,
    extra: position.extra,
    owner: String(position.owner || '').trim(),
  };
  pool.positions = [...pool.positions, row];
  write(storage, pools);
  return pool;
}
