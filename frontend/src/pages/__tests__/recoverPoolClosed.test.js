import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isProductDeployAvailable, PRODUCT_DEPLOY_KINDS } from '../../lib/productDeployAvailability.js';

const recover = readFileSync(fileURLToPath(new URL('../Recover.jsx', import.meta.url)), 'utf8');

const POOL_CLOSED = 'Claim and concede stay closed on this page. Those paths spend both tickets together, and this page will not broadcast that spend. A return sends this ticket alone once the coin has aged.';

function sliceBetween(source, start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + start.length);
  expect(a, start).toBeGreaterThan(-1);
  expect(b, end).toBeGreaterThan(a);
  return source.slice(a, b);
}

describe('conditional pool claim and concede stay closed', () => {
  it('stays off the product list', () => {
    expect(PRODUCT_DEPLOY_KINDS).toHaveLength(15);
    expect(isProductDeployAvailable('conditional_pool')).toBe(false);
    expect(isProductDeployAvailable('two_outcome_pool')).toBe(false);
    expect(isProductDeployAvailable('parimutuel_bid')).toBe(true);
    expect(PRODUCT_DEPLOY_KINDS).toContain('keep');
    expect(PRODUCT_DEPLOY_KINDS).toContain('whitelist');
  });

  it('returns before a two-ticket spend is built or broadcast and keeps the refund branch', () => {
    expect(recover).toContain(POOL_CLOSED);
    const block = sliceBetween(recover, 'const blockReason = useMemo(() => {', 'const run = async');
    const gate = block.indexOf("kind === 'conditional_pool' && (branch === 'claim' || branch === 'concede')");
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(block.indexOf('poolParsed'));
    expect(block).toContain('return CONDITIONAL_POOL_CLAIM_CLOSED');
    expect(block.indexOf("kind === 'parimutuel_bid' && branch === 'settle'")).toBeLessThan(block.indexOf('pariParsed'));

    const runBody = sliceBetween(recover, 'const run = async (mode', 'const actionsDisabled');
    const runGate = runBody.indexOf("if (kind === 'conditional_pool' && (branch === 'claim' || branch === 'concede'))");
    expect(runGate).toBeGreaterThan(-1);
    expect(recover).not.toMatch(/\b(?:buildPoolTransaction|poolSettlementPlan)\b/);
    expect(runGate).toBeLessThan(runBody.indexOf('resolvePrivKey()'));
    expect(runGate).toBeLessThan(runBody.indexOf('signInput('));
    expect(runGate).toBeLessThan(runBody.indexOf('exportSignedTxJson('));
    expect(runGate).toBeLessThan(runBody.indexOf('broadcast(tx'));
    expect(runBody.slice(runGate, runGate + 240)).toContain('throw new Error(CONDITIONAL_POOL_CLAIM_CLOSED)');
    expect(runBody).toContain("kind === 'conditional_pool' && branch !== 'refund'");
    expect(recover).toContain("kind === 'conditional_pool' && branch === 'refund'");

    expect(recover).toContain("{ value: 'claim', label: 'Claim both tickets' }");
    expect(recover).toContain("{ value: 'concede', label: 'Concede this ticket' }");
    expect(recover).toContain("{ value: 'refund', label: 'Return this ticket after it ages' }");
    expect(recover).toContain('data-pool-claim="closed"');
    expect(recover).not.toContain('Load the other ticket');

    const closed = sliceBetween(recover,'data-pool-claim="closed"', '</div>');
    expect(closed).toContain('{CONDITIONAL_POOL_CLAIM_CLOSED}');
    expect(closed).not.toMatch(/on[A-Z]\w*\s*=|<(?:input|textarea|button|form|a)\b|fetch\w*\(|sign\w*\(|broadcast\w*\(/i);
  });
});
