import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
vi.mock('../WalletContext', () => ({ useWallet: () => ({}) }));
import { ChessGameView } from '../ChessGamePage.jsx';
import { findSpendingTx } from '../../lib/chessGameReads.js';

describe('finished chess games', () => {
  function render(unspent, error = '') {
    const row = {
      current_coin: { tx_id:'11'.repeat(32), index:0, unspent },
      state:{ member:'router', fields:{ status:1, turn:0, ply:2 } },
    };
    return renderToStaticMarkup(createElement(MemoryRouter, null,
      createElement(ChessGameView, { hash:'01'.repeat(32), gtx:'02'.repeat(32), data:{ row, error } })));
  }

  it('only offers payout for a currently unspent game coin and never infers receipt from absence', () => {
    expect(render(true)).toContain('data-action="payout"');
    for (const output of [render(false), render(null), render(undefined), render(true, 'offline')]) {
      expect(output).toContain('Payout unverified');
      expect(output).not.toContain('data-action="payout"');
      expect(output).not.toContain('>Paid<');
    }
  });

  it('matches an exact historical outpoint and skips missing or competing records', () => {
    const coin = { tx_id: 'E1A5', index: 0 };
    const txs = [
      { transaction_id: 'aa', inputs: [{ previous_outpoint_hash: 'ff', previous_outpoint_index: '0' }] },
      { transaction_id: 'bb', inputs: [{ previous_outpoint_hash: 'e1a5', previous_outpoint_index: '0' }] },
    ];
    expect(findSpendingTx(txs, coin)).toBe('bb');
    expect(findSpendingTx(txs, { tx_id: 'e1a5', index: 1 })).toBe('');
    expect(findSpendingTx(null, coin)).toBe('');
    expect(findSpendingTx([...txs, { ...txs[1], transaction_id: 'cc' }], coin)).toBe('');
    expect(findSpendingTx([{ transaction_id:'bb', inputs:[{ previous_outpoint_hash:'e1a5' }] }], coin)).toBe('');
  });
});
