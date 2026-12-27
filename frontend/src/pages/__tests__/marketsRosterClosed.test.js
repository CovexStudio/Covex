import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const markets = read('../Markets.jsx');
const recover = read('../Recover.jsx');
const locks = read('../../lib/deployLocks.js');

const REASON = 'This kind is recovery-only. New locks, joins and settlement broadcasts are disabled. Locked holders keep the CSV refund path.';

function sliceBetween(source, start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + start.length);
  expect(a, start).toBeGreaterThan(-1);
  expect(b, end).toBeGreaterThan(a);
  return source.slice(a, b);
}

function expectReturnBefore(body, needle) {
  expect(body).toMatch(/if \(!MARKET_ACTIONS_OFFERED\) \{\s+set(?:Err|Msg)\(PARIMUTUEL_RECOVERY_ONLY_REASON\);\s+return;\s+\}/);
  const ret = body.indexOf('return;');
  const at = body.indexOf(needle);
  expect(ret, 'return').toBeGreaterThan(-1);
  expect(at, needle).toBeGreaterThan(-1);
  expect(ret).toBeLessThan(at);
}

describe('market page funding stays closed', () => {
  it('uses the same recovery sentence as the Build roster gate', () => {
    expect(markets).toContain(REASON);
    expect(recover).toContain(REASON);
    expect(locks).toContain(`parimutuel_bid: '${REASON}'`);
    expect(markets).toContain('const MARKET_ACTIONS_OFFERED = false;');
  });

  it('create, join, freeze, lock, and settle return before a wallet window or a post', () => {
    const createBody = sliceBetween(markets, 'const create = async () => {', 'return (\n    <div className="max-w-3xl');
    expect(createBody.indexOf('setErr(PARIMUTUEL_RECOVERY_ONLY_REASON)')).toBeLessThan(createBody.indexOf('return;'));
    expectReturnBefore(createBody, 'prepareWalletWindow');
    expectReturnBefore(createBody, "fetch(apiUrl('/markets')");

    const joinBody = sliceBetween(markets, 'const join = useCallback', 'const lockBid = useCallback');
    expectReturnBefore(joinBody, 'prepareWalletWindow');
    expectReturnBefore(joinBody, 'fetch(apiUrl(`/markets/${id}/join`)');

    const lockBidBody = sliceBetween(markets, 'const lockBid = useCallback', 'const takeSide = useCallback');
    expectReturnBefore(lockBidBody, 'prepareWalletWindow');
    expectReturnBefore(lockBidBody, 'lockMarketTicket');

    const takeBody = sliceBetween(markets, 'const takeSide = useCallback', 'const applyStudioAction');
    expectReturnBefore(takeBody, 'prepareWalletWindow');
    expectReturnBefore(takeBody, 'await join(');
    expectReturnBefore(takeBody, 'await lockBid(');

    const studioBody = sliceBetween(markets, 'const applyStudioAction = useCallback', 'const onAction = (event) => {');
    expectReturnBefore(studioBody, 'join(s, amt)');
    expect(studioBody).toContain("action === 'claim'");
    expect(studioBody).toContain("action === 'refund'");

    const freezeBody = sliceBetween(markets, 'const freezeRoster = async () => {', 'const settle = async () => {');
    expectReturnBefore(freezeBody, 'prepareWalletWindow');
    expectReturnBefore(freezeBody, 'fetch(apiUrl(`/markets/${id}/freeze`)');

    const settleBody = sliceBetween(markets, 'const settle = async () => {', 'if (!m || m.ok === false)');
    expectReturnBefore(settleBody, 'fetch(apiUrl(`/markets/${id}/settle`)');

    const ticketBody = sliceBetween(markets, 'async function lockMarketTicket', 'export default function Markets');
    const thrown = ticketBody.indexOf('throw new Error(PARIMUTUEL_RECOVERY_ONLY_REASON)');
    expect(thrown).toBeGreaterThan(-1);
    expect(thrown).toBeLessThan(ticketBody.indexOf('!prepareWalletWindow()'));
    expect(ticketBody).toContain('if (!MARKET_ACTIONS_OFFERED) throw new Error(PARIMUTUEL_RECOVERY_ONLY_REASON)');
    for (const needle of ["prepareFunding(apiUrl('/covenant/p2sh/prepare-deploy')", 'requestDeploySignature(', 'submitPreparedDeploy(']) {
      expect(thrown, needle).toBeLessThan(ticketBody.indexOf(needle));
    }

    const bidLock = sliceBetween(markets, 'const lock = async () => {', 'function BidRefund');
    expectReturnBefore(bidLock, '!prepareWalletWindow()');
    expectReturnBefore(bidLock, 'lockMarketTicket');

    const bidRefund = markets.slice(markets.indexOf('function BidRefund'));
    expect(bidRefund).toContain("apiUrl('/covenant/p2sh/prepare-spend')");
    expect(bidRefund).not.toContain('PARIMUTUEL_RECOVERY_ONLY_REASON');
    expect(markets).toContain('canOfferMarketRefund(m, b, address, xonly)');
    expect(markets).toContain('Return after the delay');
  });

  it('does not offer an enabled create, join, or settle control from an API funding flag', () => {
    expect(markets).toContain('data-market-funding="closed"');
    expect(markets).toContain("MARKET_ACTIONS_OFFERED && m.state === 'joining' && fundingEnabled && eventAllowsBuy");
    expect(markets).not.toContain('Verify booking and open market');
    expect(markets).not.toContain('covex:open-wallet-drawer');
  });

  it('shows the server recovery sentence on the closed panels while funding flags stay enabled', () => {
    expect(markets).toContain('function rosterDisclosure(reason)');
    expect(markets).toContain("source: reason === PARIMUTUEL_RECOVERY_ONLY_REASON ? 'server' : 'local'");
    expect(markets).toContain('const ROSTER_FLAG_NOTE = \'This response reports new funding as enabled. New tickets and new markets stay closed on this page.\';');
    expect(markets.split('data-roster-disclosure={disclosure.source}').length - 1).toBe(2);
    expect(markets.split('data-roster-flags={capability.fundingEnabled ? \'enabled\' : \'closed\'}').length - 1).toBe(2);
    expect(markets.split('{disclosure.text}').length - 1).toBe(2);
    expect(markets.split('{ROSTER_FLAG_NOTE}').length - 1).toBe(2);
    expect(markets).toContain('const MARKET_ACTIONS_OFFERED = false;');
    expect(markets).toContain("if (!MARKET_ACTIONS_OFFERED && projected === 'Open for tickets') return 'New tickets stay closed';");
    expect(markets.split('{rosterStatusLabel(m)}').length - 1).toBe(4);
  });

  it('does not say a relayer or an automatic settlement pays the roster', () => {
    expect(markets).toContain('Settlement is not offered from this page. The covenant does not bind every settlement input to a funded roster ticket. Locked buyers keep the refund path.');
    expect(markets).toContain('The attestor has published a reveal. Locked buyers keep the refund path.');
    expect(markets).toContain('The script keeps two percent for the founder.');
    expect(markets).not.toContain('pays that share to the founder key when the roster settles');
    expect(markets).not.toContain('Settlement runs automatically');
    expect(markets).not.toContain('A relayer may broadcast');
    expect(markets).not.toContain('winning tickets share the remainder');
  });
});

describe('in-browser parimutuel settlement stays closed', () => {
  it('returns the recovery sentence before a roster settlement is built or broadcast', () => {
    const block = sliceBetween(recover, 'const blockReason = useMemo(() => {', 'const run = async');
    const gate = block.indexOf("kind === 'parimutuel_bid' && branch === 'settle'");
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(block.indexOf('pariParsed'));
    expect(block).toContain('return PARIMUTUEL_RECOVERY_ONLY_REASON');

    const runBody = sliceBetween(recover, 'const run = async (mode', 'const actionsDisabled');
    const runGate = runBody.indexOf("if (kind === 'parimutuel_bid' && branch === 'settle')");
    expect(runGate).toBeGreaterThan(-1);
    expect(recover).not.toMatch(/\b(?:buildParimutuelTransaction|parimutuelSettlementPlan)\b/);
    expect(runGate).toBeLessThan(runBody.indexOf('resolvePrivKey()'));
    expect(runGate).toBeLessThan(runBody.indexOf('signInput('));
    expect(runGate).toBeLessThan(runBody.indexOf('exportSignedTxJson('));
    expect(runGate).toBeLessThan(runBody.indexOf('broadcast(tx'));
    expect(runBody.slice(runGate, runGate + 180)).toContain('throw new Error(PARIMUTUEL_RECOVERY_ONLY_REASON)');

    expect(recover).toContain("{ value: 'settle', label: 'Pay out every ticket' }");
    expect(recover).toContain("{ value: 'refund', label: 'Return this ticket after it ages' }");
    expect(recover).toContain('data-pari-settle="closed"');
    const closed = sliceBetween(recover,'data-pari-settle="closed"', '</div>');
    expect(closed).toContain('{PARIMUTUEL_RECOVERY_ONLY_REASON}');
    expect(closed).not.toMatch(/on[A-Z]\w*\s*=|<(?:input|textarea|button|form|a)\b|fetch\w*\(|sign\w*\(|broadcast\w*\(/i);
  });
});
