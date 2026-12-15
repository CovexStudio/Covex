import { describe, expect, it } from 'vitest';
import { redeemChannel } from '../composer/redeem';
import { memberInputToXonly } from '../multiparty/kaspaAddress';
import { verifiedChessJoinTarget, verifiedChessSeat } from './fundingGuard';

const HOST = 'kaspa:qpumuen7l8wthtz45p3ftn58pvrs9xlumvkuu2xet8egzkcklqtes4ypce9sf';
const JOINER = 'kaspa:qr0lr4ml9fn3chekrqmjdkergxl93l4wrk3dankcgvjq776s9wn9jkdskewva';
const TABLE_ID = 'a'.repeat(64);
const DEPLOY = 'b'.repeat(64);
const ADDRESS = 'kaspa:ppdasck4wy4wtn7p8fht0g4hjyzf57yzqrahvqdvg8707sjevhtvxpwqv8e5a';
const HOST_KEY = memberInputToXonly(HOST, 'mainnet');
const JOINER_KEY = memberInputToXonly(JOINER, 'mainnet');

function tableRow() {
  const redeemHex = Array.from(redeemChannel({ p1: HOST_KEY, p2: JOINER_KEY, lock_daa: 864000 }),
    (byte) => byte.toString(16).padStart(2, '0')).join('');
  return {
    hostTx: TABLE_ID,
    status: 'matched',
    host: HOST,
    owner: HOST,
    joiner: JOINER,
    white: HOST,
    black: JOINER,
    hostXonly: HOST_KEY,
    joinerXonly: JOINER_KEY,
    stakeKas: 1,
    hostP2sh: ADDRESS,
    redeemHex,
    redeemKind: 'channel',
    lockDaa: 864000,
    deployTx: DEPLOY,
    joinerFunded: false,
  };
}

function seekingRow() {
  return {
    ...tableRow(),
    status: 'seeking',
    joiner: null,
    joinerXonly: null,
    white: null,
    black: null,
    joinerFunded: false,
  };
}

function indexed(row) {
  return {
    tx_id: `${DEPLOY}:0`,
    network: 'mainnet',
    classification_source: 'deploy-record',
    finality: 'final',
    interactive: true,
    spendable: true,
    redeem_kind: 'channel',
    address: ADDRESS,
    p2sh_address: ADDRESS,
    redeem_script_hex: row.redeemHex,
    amount_kaspa_at_deploy: 1,
    funding_state: 'funded',
    current_balance_kas: 1,
  };
}

function evidence(row, covenant = indexed(row), last = row) {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, options });
    const data = url.startsWith('/api/covenants/')
      ? { covenant }
      : { chess: calls.length === 3 ? last : row };
    return { ok: true, json: async () => data };
  };
  return { fetcher, calls };
}

describe('legacy chess channel funding guard', () => {
  it('returns the indexed channel address after verifying both seat keys and fresh state', async () => {
    const row = tableRow();
    const { fetcher, calls } = evidence(row);
    await expect(verifiedChessJoinTarget({ row, connectedAddress: JOINER, routeId: TABLE_ID, fetcher }))
      .resolves.toEqual({ address: ADDRESS, stakeSompi: 100_000_000 });
    expect(calls.map(({ url }) => url)).toEqual([
      `/api/chess-table/${TABLE_ID}`,
      `/api/covenants/${DEPLOY}`,
      `/api/chess-table/${TABLE_ID}`,
    ]);
    expect(calls.every(({ options }) => options.cache === 'no-store')).toBe(true);
  });

  it('refuses an altered public payment address', async () => {
    const row = { ...tableRow(), hostP2sh: 'kaspa:attacker' };
    const { fetcher } = evidence(row);
    await expect(verifiedChessJoinTarget({ row, connectedAddress: JOINER, routeId: TABLE_ID, fetcher }))
      .rejects.toThrow(/indexed address or redeem script differs/);
  });

  it('refuses altered redeem bytes, stake amount, and joining seat', async () => {
    const original = tableRow();
    const cases = [
      { row: { ...original, redeemHex: '00' }, covenant: indexed(original), reason: /redeem script does not match/ },
      { row: { ...original, stakeKas: 2 }, covenant: indexed(original), reason: /host amount is missing or has a different amount/ },
      { row: { ...original, joiner: HOST }, covenant: indexed(original), reason: /not the joining seat/ },
      { row: { ...original, joinerXonly: HOST_KEY }, covenant: indexed(original), reason: /keys do not match/ },
    ];
    for (const { row, covenant, reason } of cases) {
      const { fetcher } = evidence(row, covenant);
      await expect(verifiedChessJoinTarget({ row, connectedAddress: JOINER, routeId: TABLE_ID, fetcher }))
        .rejects.toThrow(reason);
    }
  });

  it('refuses a table that changes during indexed verification', async () => {
    const row = tableRow();
    const { fetcher } = evidence(row, indexed(row), { ...row, hostP2sh: 'kaspa:attacker' });
    await expect(verifiedChessJoinTarget({ row, connectedAddress: JOINER, routeId: TABLE_ID, fetcher }))
      .rejects.toThrow(/changed during verification/);
  });

  it('requires a final, live deploy and exactly one host stake', async () => {
    const row = tableRow();
    for (const covenant of [
      { ...indexed(row), tx_id: `${'c'.repeat(64)}:0` },
      { ...indexed(row), finality: 'confirming' },
      { ...indexed(row), funding_state: 'unverified' },
      { ...indexed(row), current_balance_kas: 2 },
    ]) {
      const { fetcher } = evidence(row, covenant);
      await expect(verifiedChessJoinTarget({ row, connectedAddress: JOINER, routeId: TABLE_ID, fetcher }))
        .rejects.toThrow(/Chess deposit refused/);
    }
  });

  it('binds the route to the displayed table ID', async () => {
    const row = tableRow();
    const { fetcher } = evidence(row);
    await expect(verifiedChessJoinTarget({ row, connectedAddress: JOINER, routeId: 'c'.repeat(64), fetcher }))
      .rejects.toThrow(/displayed table ID changed/);
  });
});

describe('chess seat check before a second seat is published', () => {
  it('accepts an open seat only when both keys rebuild the indexed redeem', async () => {
    const row = seekingRow();
    const { fetcher, calls } = evidence(row);
    await expect(verifiedChessSeat({ row, connectedAddress: JOINER, routeId: TABLE_ID, fetcher }))
      .resolves.toMatchObject({ address: ADDRESS, stakeSompi: 100_000_000, joinerKey: JOINER_KEY, redeemHex: row.redeemHex });
    expect(calls.map(({ url }) => url)).toEqual([
      `/api/chess-table/${TABLE_ID}`,
      `/api/covenants/${DEPLOY}`,
      `/api/chess-table/${TABLE_ID}`,
    ]);
  });

  it('refuses a public open seat that names no deploy', async () => {
    const local = seekingRow();
    const published = { ...local, deployTx: null, hostP2sh: null, redeemHex: null, lockDaa: null };
    const fetcher = async () => ({ ok: true, json: async () => ({ chess: published }) });
    await expect(verifiedChessSeat({ row: local, connectedAddress: JOINER, routeId: TABLE_ID, fetcher }))
      .rejects.toThrow(/changed before verification/);
  });

  it('refuses an open seat with no deploy before any request', async () => {
    const row = { ...seekingRow(), deployTx: null };
    const { fetcher, calls } = evidence(row);
    await expect(verifiedChessSeat({ row, connectedAddress: JOINER, routeId: TABLE_ID, fetcher }))
      .rejects.toThrow(/host deploy transaction is invalid/);
    expect(calls).toEqual([]);
  });

  it('refuses a recorded seat, the host wallet, and a table that is not seeking', async () => {
    const open = seekingRow();
    const cases = [
      { row: { ...open, joiner: JOINER }, who: JOINER, reason: /already recorded/ },
      { row: open, who: HOST, reason: /not a second seat/ },
      { row: { ...open, status: 'live' }, who: JOINER, reason: /not an open seat/ },
      { row: { ...open, redeemHex: '00' }, who: JOINER, reason: /redeem script does not match/ },
    ];
    for (const { row, who, reason } of cases) {
      const { fetcher, calls } = evidence(row);
      await expect(verifiedChessSeat({ row, connectedAddress: who, routeId: TABLE_ID, fetcher }))
        .rejects.toThrow(reason);
      expect(calls).toEqual([]);
    }
  });
});
