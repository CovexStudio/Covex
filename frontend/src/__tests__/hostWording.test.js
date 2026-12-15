import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

const HOST = [
  'App.jsx',
  'pages/Explorer.jsx',
  'pages/Chess.jsx',
  'pages/TicTacToe.jsx',
  'components/DagPowCue.jsx',
  'components/IntentPaths.jsx',
  'components/RouteMeta.jsx',
  'components/ChessHall.jsx',
  'components/TicTacToeHall.jsx',
  'lib/exploreCardFace.js',
  'pages/Markets.jsx',
  'pages/Pools.jsx',
].map(read).join('\n');

const BANNED = /\b(bet|wager|odds|jackpot|gamble|casino|lottery)\b|winner takes|ticket hall|take a seat|sit and lock|sit the second seat|open a prediction/i;

describe('Covex-owned host chrome wording', () => {
  it('does not use banned gambling or seat-hall copy', () => {
    expect(HOST).not.toMatch(BANNED);
  });

  it('does not name a market data vendor', () => {
    expect(HOST).not.toMatch(/coingecko|coinmarketcap|binance/i);
  });
});
