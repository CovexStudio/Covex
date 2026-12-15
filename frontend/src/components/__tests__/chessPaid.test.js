import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('chess game page: a paid game shows Paid, not Send payout (covexbot 2026-11-30)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'ChessGamePage.jsx'), 'utf8');
  it('reads the spent game coin and names the payout transaction', () => {
    expect(src).toContain("const coinPaid = status >= 1 && status <= 3 && row?.current_coin?.unspent === false;");
    expect(src).toMatch(/\{coinPaid \? \([\s\S]*Paid<\/p>[\s\S]*\) : status <= 3 \? \(/);
    expect(src).toContain('export function findSpendingTx(txs, coin)');
  });
  it('finds the transaction that spent the coin', async () => {
    const { findSpendingTx } = await import('../ChessGamePage.jsx');
    const coin = { tx_id: 'E1A5', index: 0 };
    const txs = [
      { transaction_id: 'aa', inputs: [{ previous_outpoint_hash: 'ff', previous_outpoint_index: '0' }] },
      { transaction_id: 'bb', inputs: [{ previous_outpoint_hash: 'e1a5', previous_outpoint_index: '0' }] },
    ];
    expect(findSpendingTx(txs, coin)).toBe('bb');
    expect(findSpendingTx(txs, { tx_id: 'e1a5', index: 1 })).toBe('');
    expect(findSpendingTx(null, coin)).toBe('');
  });
});
