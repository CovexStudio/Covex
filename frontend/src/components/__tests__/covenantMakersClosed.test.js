import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { preparedKindClosed } from '../../lib/deployLocks.js';

const PAGE = readFileSync(fileURLToPath(new URL('../CovenantMakers.jsx', import.meta.url)), 'utf8');

function sliceBetween(source, start, end) {
  const at = source.indexOf(start);
  const next = source.indexOf(end, at + start.length);
  expect(at).toBeGreaterThan(-1);
  expect(next).toBeGreaterThan(at);
  return source.slice(at, next);
}

describe('studio make-a-lock funding', () => {
  it('closes Pay list and Refreshing lock before a wallet call or a deploy post', () => {
    expect(preparedKindClosed('whitelist')).toBe('Pay list stays closed on mainnet until this lock is prepared and output binding is enabled.');
    expect(preparedKindClosed('keep')).toBe('Refreshing lock stays closed on mainnet until this lock is prepared and output binding is enabled.');
    expect(PAGE).toContain("refresh: 'keep'");
    expect(PAGE).toContain("paylist: 'whitelist'");
    const create = sliceBetween(PAGE, 'async function createLock()', 'async function actOnThis()');
    const closedAt = create.indexOf('makerFundClosed(maker)');
    const returnAt = create.indexOf('return;');
    expect(closedAt).toBeGreaterThan(-1);
    expect(returnAt).toBeGreaterThan(closedAt);
    expect(create.indexOf('walletReady()')).toBeGreaterThan(returnAt);
    expect(create.indexOf('prepare-deploy')).toBeGreaterThan(returnAt);
    expect(create.indexOf('submit-deploy')).toBeGreaterThan(returnAt);
    const spend = sliceBetween(PAGE, 'async function actOnThis()', 'async function run(');
    const spendClosed = spend.indexOf('preparedKindClosed(kind)');
    const spendReturn = spend.indexOf('return;');
    expect(spendClosed).toBeGreaterThan(-1);
    expect(spendReturn).toBeGreaterThan(spendClosed);
    expect(spend.indexOf('walletReady()')).toBeGreaterThan(spendReturn);
    expect(spend.indexOf('prepare-spend')).toBeGreaterThan(spendReturn);
    expect(PAGE).toContain('data-maker-fund={fundClosed ? \'closed\' : undefined}');
    expect(PAGE).toContain('data-maker-spend={spendClosed ? \'closed\' : undefined}');
    expect(PAGE).toContain('disabled={!!busy || !!fundClosed}');
    expect(PAGE).toContain('disabled={!!busy || !!fundClosed || !seal.ready}');
    expect(PAGE).toContain("if (id === 'predict') return outcomeFundClosed('binary_oracle_select')");
    expect(create.indexOf('seal.read()')).toBeLessThan(create.indexOf('walletReady()'));
    expect(create).not.toContain('setSecret(');
    expect(PAGE).toContain('Create this lock');
  });
});
