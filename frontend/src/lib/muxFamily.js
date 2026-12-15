// One mux coin, several worker templates, one spend.
// A worker does not keep a second copy of the state and does not get a page.
// Nothing here signs, broadcasts, or funds.

import { blake2b } from '@noble/hashes/blake2b';

// version, side to move, status, piece, from, to, challenge line, 64 squares.
export const MUX_LAYOUT = Object.freeze([
  ['version', 1],
  ['side', 1],
  ['status', 1],
  ['piece', 1],
  ['from', 1],
  ['to', 1],
  ['line', 1],
  ['squares', 64],
]);

export const MUX_STATE_BYTES = MUX_LAYOUT.reduce((sum, row) => sum + row[1], 0);

const STATUS_MOVE = 0;
const STATUS_CHALLENGE = 1;
const STATUS_CLOSED = 2;

function fail(message) {
  throw new Error(message);
}

function hexOf(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function specText() {
  return MUX_LAYOUT.map(([name, size]) => `${name}:${size}`).join(',');
}

/** The only connection between the mux and a worker. A different layout is refused. */
export function muxLayoutHash() {
  return hexOf(blake2b(new TextEncoder().encode(specText()), { dkLen: 32 }));
}

function closed(reason) {
  return {
    ok: false,
    reason,
    signed: false,
    broadcast: false,
    submit: false,
    sendsKas: false,
    exec_verified: false,
    transactionId: '',
  };
}

/**
 * One app. Workers are templates inside the mux spend.
 * A worker whose layout hash differs is refused. There is no second site.
 */
export function buildMuxFamily({ workers, routes }) {
  const layoutHash = muxLayoutHash();
  const list = Array.isArray(workers) ? workers : [];
  const table = Array.isArray(routes) ? routes : [];
  if (list.length < 1) fail('A mux family needs the mux and at least one worker template.');
  const byId = new Map();
  for (const worker of list) {
    if (!worker || typeof worker.id !== 'string' || !worker.id) fail('A worker needs an id.');
    if (byId.has(worker.id)) fail(`Worker ${worker.id} is already in this family.`);
    if (worker.layoutHash !== layoutHash) {
      fail(`Worker ${worker.id} uses a different state layout. This family does not attach it.`);
    }
    if (worker.kind !== 'move' && worker.kind !== 'challenge' && worker.kind !== 'mux') {
      fail(`Worker ${worker.id} has no route kind.`);
    }
    byId.set(worker.id, { id: worker.id, kind: worker.kind, layoutHash });
  }
  const actions = new Set();
  const routeRows = [];
  for (const route of table) {
    if (!route || typeof route.action !== 'string' || !route.action) fail('A route needs an action.');
    if (actions.has(route.action)) fail(`Action ${route.action} is already routed.`);
    const worker = byId.get(route.workerId);
    if (!worker) fail(`Action ${route.action} has no worker in this family.`);
    actions.add(route.action);
    routeRows.push({ action: route.action, workerId: worker.id, kind: worker.kind });
  }
  return Object.freeze({
    layoutHash,
    stateBytes: MUX_STATE_BYTES,
    workers: Object.freeze(list.map((worker) => byId.get(worker.id))),
    routes: Object.freeze(routeRows),
    sites: 1,
    coins: 1,
  });
}

export function encodeMuxState(fields) {
  const bytes = new Uint8Array(MUX_STATE_BYTES);
  const order = ['version', 'side', 'status', 'piece', 'from', 'to', 'line'];
  let at = 0;
  for (const name of order) {
    const value = fields[name];
    if (!Number.isInteger(value) || value < 0 || value > 255) fail(`Mux field ${name} is one byte.`);
    bytes[at] = value;
    at += 1;
  }
  const squares = fields.squares instanceof Uint8Array ? fields.squares : Uint8Array.from(fields.squares || []);
  if (squares.length !== 64) fail('The mux board is 64 squares.');
  bytes.set(squares, at);
  return bytes;
}

export function decodeMuxState(bytes) {
  const raw = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes || []);
  if (raw.length !== MUX_STATE_BYTES) fail('This mux state is a different length.');
  const squares = raw.slice(7);
  return {
    version: raw[0],
    side: raw[1],
    status: raw[2],
    piece: raw[3],
    from: raw[4],
    to: raw[5],
    line: raw[6],
    squares,
  };
}

/** Routes the current status allows. A closed coin offers none. */
export function allowedRoutes(family, state) {
  const status = state.status;
  return family.routes.filter((route) => {
    if (status === STATUS_CLOSED) return false;
    if (status === STATUS_CHALLENGE) return route.kind === 'challenge' || route.kind === 'mux';
    if (status === STATUS_MOVE) return route.kind === 'move' || route.kind === 'mux';
    return false;
  });
}

/**
 * The next spend of the same mux coin. The page does not sign it.
 * A missing worker is not filled in here.
 */
export function successorPlan({ family, state, action, nextState, covenantId }) {
  const flags = {
    signed: false,
    broadcast: false,
    submit: false,
    sendsKas: false,
    exec_verified: false,
    transactionId: '',
  };
  if (!family || family.layoutHash !== muxLayoutHash()) {
    return closed('This family is not the mux layout.');
  }
  const id = String(covenantId || '');
  if (!/^[0-9a-fA-F]{64}$/.test(id)) return closed('The mux coin needs a covenant id.');
  let decoded;
  try {
    decoded = decodeMuxState(state);
  } catch (error) {
    return closed(error.message);
  }
  const next = nextState instanceof Uint8Array ? nextState : null;
  if (!next || next.length !== MUX_STATE_BYTES) {
    return closed('The next mux state has a different length.');
  }
  const route = family.routes.find((row) => row.action === action);
  if (!route) return closed('That action is not in this family.');
  const open = allowedRoutes(family, decoded);
  if (!open.some((row) => row.action === action)) {
    return closed('That action is not open on this mux coin.');
  }
  return {
    ok: true,
    ...flags,
    covenantId: id.toLowerCase(),
    layoutHash: family.layoutHash,
    action,
    workerId: route.workerId,
    stateHex: hexOf(state instanceof Uint8Array ? state : encodeMuxState(decoded)),
    nextStateHex: hexOf(next),
    sites: 1,
    note: 'One spend of the mux coin. The worker is a template in that spend. The same covenant id stays. This page does not sign and does not broadcast.',
  };
}
