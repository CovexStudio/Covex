import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { STATE_OUTPUT_GOLDEN_ID, TESTED_STATE_REDEEM_HEX } from './genesisCovenant.js';
import { p2shLockHex } from './kaspaScript.js';
import { liveCoinFromReads, readIndexedCoin } from './readLiveCoin.js';
import LiveCoinPanel from '../components/LiveCoinPanel.jsx';
import CovenantSiteRail from '../components/CovenantSiteRail.jsx';
import { WINNER_PAYOUT_SOURCE } from './winnerPayout.js';

const KNOWN_ID = 'c529b877249a830b9c93b1ba0104e994e39c65302085dd2ae85b127b3026f8f8';
const KNOWN_TX = 'b33958b97a87128feb27231dfbf1650b3fdc8aaf5fa794121fa2f443768dde7f';
const KNOWN_LOCK = 'aa206111fe522aedc4012bb32c171fe43e4c78b3b0c69e6395d60a971cf7c04d438c87';
const KNOWN_ADDRESS = 'kaspa:pps3rljj9tkugqftkvkpw8ly8ex83vasc60x89wkp2t3ea7qf4pccvn4c896q';
const BIG = '9007199254740993';
const FIXTURE_ID = 'ab'.repeat(32);
const FIXTURE_TX = 'cd'.repeat(32);

function bytes(hex) {
  return Uint8Array.from(hex.match(/../g).map((byte) => Number.parseInt(byte, 16)));
}

function coinReads(overrides = {}) {
  const redeem = overrides.redeem === undefined ? '51' : overrides.redeem;
  const lock = redeem ? p2shLockHex(bytes(redeem)) : (overrides.lock || '');
  const txid = overrides.txid || FIXTURE_TX;
  const covenantId = overrides.covenantId || FIXTURE_ID;
  const amount = overrides.amount === undefined ? BIG : overrides.amount;
  const index = {
    tx_id: txid,
    covenant_id: txid,
    address: 'kaspa:qqfixture',
    script_hex: lock,
    redeem_script_hex: overrides.reveal === undefined ? redeem : overrides.reveal,
    amount_kaspa: 0.18,
    current_balance_kas: 0,
    funding_state: 'empty',
    outpoint_index: overrides.outpointIndex === undefined ? 0 : overrides.outpointIndex,
    ...(overrides.index || {}),
  };
  const transaction = overrides.transaction || {
    transaction_id: txid,
    version: 1,
    outputs: [{
      index: 0,
      amount,
      script_public_key: lock,
      script_public_key_address: 'kaspa:qqfixture',
      covenant_id: covenantId,
      covenant_authorizing_input: 0,
    }],
  };
  const utxos = Object.prototype.hasOwnProperty.call(overrides, 'utxos')
    ? overrides.utxos
    : [{ txid, index: 0, amountSompi: overrides.utxoAmount === undefined ? amount : overrides.utxoAmount, scriptHex: lock }];
  return liveCoinFromReads({
    askedId: overrides.askedId || covenantId,
    index,
    transaction,
    utxos,
  });
}

describe('read the live coin', () => {
  it('does not treat a reorg or an accepted pending output as confirmed context', () => {
    expect(coinReads({index:{reorged:true}}).live).toBe(false);
    const utxo = {txid:FIXTURE_TX, index:0, amountSompi:BIG};
    for (const extra of [{pending:true},{reorged:true},{is_accepted:false},{covenantId:'ef'.repeat(32)}]) {
      expect(coinReads({utxos:[{...utxo,...extra}]}).live).toBe(false);
    }
  });
  it('keeps an amount above 2^53 as a string when both reads agree', () => {
    const coin = coinReads();
    expect(coin.live).toBe(true);
    expect(coin.covenantId).toBe(FIXTURE_ID);
    expect(coin.covenantId).not.toBe(FIXTURE_TX);
    expect(coin.covenantId).not.toBe(STATE_OUTPUT_GOLDEN_ID);
    expect(coin.amountSompi).toBe(BIG);
    expect(typeof coin.amountSompi).toBe('string');
    expect(coin.utxo).toEqual({ txid: FIXTURE_TX, index: 0, amountSompi: BIG, scriptHex: coin.utxo.scriptHex });
    expect(coin.revealedScript).toBe('51');
    expect(coin.transactionId).toBe('');
    expect(coin.sendsKas).toBe(false);
    expect(coin.submit).toBe(false);
    expect(coin.broadcast).toBe(false);
    expect(coin.signable).toBe(false);
    expect(coin.transaction).toBeUndefined();
    expect(coin.amountSompi).not.toBe('0.18');
    expect(coin.reason).toContain('does not send KAS');
    expect(coin.reason).toContain('not a spend');
  });

  it('refuses a number that is not a safe integer, a mismatch, and a missing second read', () => {
    const unsafe = coinReads({ amount: Number.MAX_SAFE_INTEGER + 2 });
    expect(unsafe.live).toBe(false);
    expect(unsafe.amountSompi).toBe('');
    expect(unsafe.transactionId).toBe('');
    const second = coinReads({ utxoAmount: Number.MAX_SAFE_INTEGER + 2 });
    expect(second.live).toBe(false);
    expect(second.reason).toContain('not a decimal string');
    expect(second.transactionId).toBe('');
    const mismatch = coinReads({ utxoAmount: '1' });
    expect(mismatch.live).toBe(false);
    expect(mismatch.reason).toContain('same amount');
    const once = coinReads({ utxos: undefined });
    expect(once.live).toBe(false);
    expect(once.reason).toContain('One read is not a live coin');
    const missing = coinReads({ utxos: [] });
    expect(missing.live).toBe(false);
    expect(missing.reason).toContain('not unspent');
    expect(missing.amountSompi).toBe('');
  });

  it('does not treat the known output as a live coin or as the local fixture', () => {
    expect(p2shLockHex(bytes(TESTED_STATE_REDEEM_HEX))).toBe(KNOWN_LOCK);
    const index = {
      tx_id: KNOWN_TX,
      covenant_id: KNOWN_TX,
      address: KNOWN_ADDRESS,
      script_hex: KNOWN_LOCK,
      amount_kaspa: 0.18,
      amount_kaspa_at_deploy: 0.18,
      current_balance_kas: 0,
      funding_state: 'empty',
      interactive: false,
    };
    const transaction = {
      transaction_id: KNOWN_TX,
      version: 1,
      outputs: [{
        index: 0,
        amount: 18000000,
        script_public_key: KNOWN_LOCK,
        script_public_key_address: KNOWN_ADDRESS,
        covenant_id: KNOWN_ID,
        covenant_authorizing_input: 0,
      }],
    };
    const coin = liveCoinFromReads({ askedId: KNOWN_ID, index, transaction, utxos: [] });
    expect(coin.live).toBe(false);
    expect(coin.covenantId).toBe('');
    expect(coin.seenCovenantId).toBe(KNOWN_ID);
    expect(coin.seenCovenantId).not.toBe(STATE_OUTPUT_GOLDEN_ID);
    expect(coin.amountSompi).toBe('');
    expect(coin.revealedScript).toBe('');
    expect(coin.transactionId).toBe('');
    expect(coin.sendsKas).toBe(false);
    expect(coin.reason).toContain('not unspent');
    expect(coin.reason).toContain('did not reveal');
    expect(coin.reason).not.toContain('0.18');
    const byTx = liveCoinFromReads({ askedId: KNOWN_TX, index, transaction, utxos: [] });
    expect(byTx.live).toBe(false);
    expect(byTx.covenantId).toBe('');
    expect(byTx.seenCovenantId).toBe(KNOWN_ID);
    expect(byTx.transactionId).toBe('');
    const swapped = liveCoinFromReads({
      askedId: KNOWN_ID,
      index: { ...index, tx_id: KNOWN_TX },
      transaction: {
        transaction_id: '11'.repeat(32),
        outputs: [{
          index: 0,
          amount: 900,
          script_public_key: KNOWN_LOCK,
          script_public_key_address: KNOWN_ADDRESS,
          covenant_id: STATE_OUTPUT_GOLDEN_ID,
        }],
      },
      utxos: [],
    });
    expect(swapped.live).toBe(false);
    expect(swapped.covenantId).toBe('');
    expect(swapped.seenCovenantId).toBe('');
    expect(swapped.reason).not.toContain(STATE_OUTPUT_GOLDEN_ID);
  });

  it('asks the index, then the transaction, then the address, and still does not spend', async () => {
    const calls = [];
    const redeem = TESTED_STATE_REDEEM_HEX;
    const lock = KNOWN_LOCK;
    const index = {
      tx_id: FIXTURE_TX,
      covenant_id: FIXTURE_TX,
      address: 'kaspa:qqfixture',
      script_hex: lock,
      redeem_script_hex: redeem,
      amount_kaspa: 0.18,
      current_balance_kas: 0,
      funding_state: 'empty',
    };
    const coin = await readIndexedCoin({
      covenantId: FIXTURE_ID,
      fetchIndex: async (id) => {
        calls.push(['index', id]);
        return { covenant: index };
      },
      fetchTx: async (id) => {
        calls.push(['tx', id]);
        return {
          transaction_id: FIXTURE_TX,
          outputs: [{
            index: 0,
            amount: BIG,
            script_public_key: lock,
            script_public_key_address: 'kaspa:qqfixture',
            covenant_id: FIXTURE_ID,
          }],
        };
      },
      fetchUtxos: async (address) => {
        calls.push(['utxos', address]);
        return [{ txid: FIXTURE_TX, index: 0, amountSompi: BIG, scriptHex: lock }];
      },
    });
    expect(calls).toEqual([
      ['index', FIXTURE_ID],
      ['tx', FIXTURE_TX],
      ['utxos', 'kaspa:qqfixture'],
    ]);
    expect(coin.live).toBe(true);
    expect(coin.covenantId).toBe(FIXTURE_ID);
    expect(coin.amountSompi).toBe(BIG);
    expect(coin.revealedScript).toBe(redeem);
    expect(coin.transactionId).toBe('');
    expect(coin.sendsKas).toBe(false);
    const spent = await readIndexedCoin({
      covenantId: KNOWN_ID,
      fetchIndex: async () => ({
        covenant: {
          tx_id: KNOWN_TX,
          covenant_id: KNOWN_TX,
          address: KNOWN_ADDRESS,
          script_hex: KNOWN_LOCK,
          amount_kaspa: 0.18,
          current_balance_kas: 0,
          funding_state: 'empty',
        },
      }),
      fetchTx: async (id) => {
        expect(id).toBe(KNOWN_TX);
        return {
          transaction_id: KNOWN_TX,
          outputs: [{
            index: 0,
            amount: 18000000,
            script_public_key: KNOWN_LOCK,
            script_public_key_address: KNOWN_ADDRESS,
            covenant_id: KNOWN_ID,
          }],
        };
      },
      fetchUtxos: async (address) => {
        expect(address).toBe(KNOWN_ADDRESS);
        return [];
      },
    });
    expect(spent.live).toBe(false);
    expect(spent.transactionId).toBe('');
    expect(spent.seenCovenantId).toBe(KNOWN_ID);
    expect(spent.amountSompi).toBe('');
  });

  it('shows the read on the state script and does not open a send', () => {
    const html = renderToStaticMarkup(createElement(LiveCoinPanel, { readCoin: () => {} }));
    expect(html).toContain('data-testid="live-coin"');
    expect(html).toContain('Read this coin');
    expect(html).toContain('does not send KAS');
    expect(html).toContain('data-sends-kas="0"');
    expect(html).toContain('data-transaction-id=""');
    expect(html).not.toContain('Spend');
    expect(html).not.toContain('Sign and submit');
    const panel = readFileSync(new URL('../components/LiveCoinPanel.jsx', import.meta.url), 'utf8');
    expect(panel).not.toContain('broadcastTransaction');
    expect(panel).not.toContain('openBuildStage');
    expect(panel).not.toMatch(/transactionId\s*=\s*['"][0-9a-f]/);
    expect(panel).toContain("result.transactionId === ''");
    expect(panel).toContain('result.broadcast === false');
    const shown = renderToStaticMarkup(createElement(CovenantSiteRail, {
      source: '#[covenant]\nfunction transfer() {}',
      artifact: { script_hex: TESTED_STATE_REDEEM_HEX },
    }));
    expect(shown).toContain('data-testid="live-coin"');
    expect(shown).toContain('data-testid="state-funding"');
    const tooLarge = renderToStaticMarkup(createElement(CovenantSiteRail, {
      source: '#[covenant]\nfunction transfer() {}',
      artifact: { script_hex: 'ab'.repeat(710) },
    }));
    expect(tooLarge).not.toContain('data-testid="live-coin"');
    expect(tooLarge).not.toContain('data-testid="state-funding"');
    const winner = renderToStaticMarkup(createElement(CovenantSiteRail, {
      source: WINNER_PAYOUT_SOURCE,
      artifact: { script_hex: '51' },
    }));
    expect(winner).not.toContain('data-testid="live-coin"');
  });
});
