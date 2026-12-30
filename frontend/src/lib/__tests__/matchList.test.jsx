import { blake2b } from '@noble/hashes/blake2b';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { schnorr } from '@noble/curves/secp256k1';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MatchList, MatchListBody } from '../matchList.jsx';

const BANNED = /\b(bet|wager|odds|jackpot|gamble|casino|lottery|pot|stake|gate)\b|[\u2013\u2014]/i;
const A = 'ab'.repeat(32);
const B = 'cd'.repeat(32);

describe('Match list tool', () => {
  it('shows a zero fee, the 3 cent line, and the safety net', () => {
    const html = renderToStaticMarkup(
      <MatchListBody shape="price_line" feeBps="0" keepBps="2500" thresholdE8="3000000" />,
    );
    expect(html).toContain('data-event-shape="price_line"');
    expect(html).toContain('data-creator-fee="0%"');
    expect(html).toContain('$0.03');
    expect(html).toContain('keeps 25%');
    expect(html).toContain('data-event-fact="Safety net"');
    expect(html).toContain('The side that is wrong keeps 25% of its amount.');
    expect(html).not.toMatch(BANNED);
  });

  it('lists waiting and live coins of one script', () => {
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="chess"
        feeBps="200"
        live={{
          templateHash: 'aa'.repeat(32),
          matches: [
            { covenantId: A, templateHash: 'aa'.repeat(32), status: 'waiting', deposit: 100000000 },
            { covenantId: B, templateHash: 'aa'.repeat(32), status: 'active', deposit: 100000000 },
          ],
        }}
      />,
    );
    expect(html).toContain('data-creator-fee="2%"');
    expect(html).toContain('data-match-group="waiting"');
    expect(html).toContain('data-match-group="live"');
    expect(html).toContain(`data-match-id="${A}"`);
    expect(html).toContain(`data-match-id="${B}"`);
    expect(html).toContain('1 KAS');
    expect(html).toContain('Another coin of the same script');
    expect(html).not.toMatch(BANNED);
  });

  it('states the guess close in block score, not a clock widget', () => {
    const html = renderToStaticMarkup(
      <MatchListBody shape="price_guess" feeBps="200" attestDaa="1000000" />,
    );
    expect(html).toContain('136000');
    expect(html).toContain('864000');
    expect(html).toContain('nearest cent');
    expect(html).not.toMatch(BANNED);
  });

  it('says it is reading the game index while the chess list is still out', () => {
    const html = renderToStaticMarkup(
      <MatchList shape="chess" feeBps="200" templateHash={'ab'.repeat(32)} />,
    );
    expect(html).toContain('Reading the game index.');
    expect(html).not.toContain('None indexed on this page yet.');
    expect(html).not.toMatch(BANNED);
  });

  it('shows the supplied coin status and an empty receipt list', () => {
    const html = renderToStaticMarkup(
      <MatchList
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          state: { phase: 0, totalH: 0, totalB: 0, nH: 0, nB: 0, coinSompi: 200000000 },
          receipts: [],
        }}
      />,
    );
    expect(html).toContain('data-event-fact="Status"');
    expect(html).toContain('This coin is open.');
    expect(html).toContain('Another deposit can be added.');
    expect(html).toContain('No receipts were given.');
    expect(html).toContain('$0.03');
    expect(html).not.toContain('None indexed on this page yet.');
    expect(html).not.toMatch(BANNED);
  });

  it('shows a supplied tic tac toe coin without an empty index', () => {
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="tictactoe"
        feeBps="200"
        live={{
          state: {
            phase: 0,
            amount: 100,
            feeBps: 0,
            joinDeadline: 1000000,
            playDeadline: 2000000,
            turn: 1,
            moves: 0,
            winner: 0,
            cells: [0, 0, 0, 0, 0, 0, 0, 0, 0],
            coinSompi: 100000000,
          },
        }}
      />,
    );
    expect(html).toContain('This coin is waiting.');
    expect(html).toContain('creator fee of 0%');
    expect(html).toContain('joins by matching that amount');
    expect(html).toContain('data-creator-fee="2%"');
    expect(html).not.toContain('None indexed on this page yet.');
    expect(html).not.toMatch(BANNED);
  });

  it('shows the pay quote for a supplied receipt', () => {
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          state: {
            phase: 3,
            propSide: 0,
            totalH: 60000,
            totalB: 40000,
          },
          receipt: { side: 0, amount: 6000 },
        }}
      />,
    );
    expect(html).toContain('data-event-fact="Pay"');
    expect(html).toContain('89.2 KAS');
    expect(html).toContain('matches the result');
    expect(html).not.toMatch(BANNED);
  });

  it('shows the nearest cent and a closer guess', () => {
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="price_guess"
        feeBps="200"
        live={{
          state: {
            priceE8: 2499999,
            settled: 3,
            bestSet: 1,
            bestDistance: 2,
          },
          receipt: { cents: 4 },
        }}
      />,
    );
    expect(html).toContain('2499999 e8 rounds to 2 cents.');
    expect(html).toContain('replaces the recorded guess');
    expect(html).not.toMatch(BANNED);
  });

  it('shows the next tic tac toe board for a cell', () => {
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="tictactoe"
        feeBps="200"
        live={{
          state: {
            phase: 1,
            amount: 100,
            feeBps: 200,
            joinDeadline: 1,
            playDeadline: 2,
            turn: 1,
            moves: 0,
            winner: 0,
            cells: [0, 0, 0, 0, 0, 0, 0, 0, 0],
            coinSompi: 200000000,
          },
          move: { cell: 4 },
        }}
      />,
    );
    expect(html).toContain('X plays cell 4.');
    expect(html).toContain('O is to move.');
    expect(html).toContain('....X....');
    expect(html).not.toMatch(BANNED);
  });

  it('shows the live coin a second person would write', () => {
    const opener = '11'.repeat(32);
    const joiner = '22'.repeat(32);
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="tictactoe"
        feeBps="200"
        live={{
          state: {
            phase: 0,
            amount: 100,
            feeBps: 0,
            joinDeadline: 1000000,
            playDeadline: 2000000,
            turn: 1,
            moves: 0,
            winner: 0,
            cells: [0, 0, 0, 0, 0, 0, 0, 0, 0],
            coinSompi: 100000000,
            xPk: opener,
          },
          join: { joiner },
        }}
      />,
    );
    expect(html).toContain('joins by matching 1 KAS');
    expect(html).toContain('holds 2 KAS');
    expect(html).toContain('......... and X is to move');
    expect(html).toContain('creator fee of 0%');
    expect(html).not.toContain(opener);
    expect(html).not.toContain(joiner);
    expect(html).not.toMatch(BANNED);
  });

  it('shows what a finished tic tac toe coin pays', () => {
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="tictactoe"
        feeBps="200"
        live={{
          state: {
            phase: 2,
            amount: 100,
            feeBps: 0,
            joinDeadline: 1,
            playDeadline: 2,
            turn: 1,
            moves: 5,
            winner: 1,
            cells: [1, 1, 1, 0, 0, 0, 0, 0, 0],
            coinSompi: 200000000,
          },
        }}
      />,
    );
    expect(html).toContain('X is paid 2 KAS');
    expect(html).toContain('No fee stays in the coin');
    expect(html).toContain('creator fee of 0%');
    expect(html).not.toMatch(BANNED);
  });

  it('shows a refund once the block score is reached', () => {
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="tictactoe"
        feeBps="200"
        live={{
          state: {
            phase: 0,
            amount: 100,
            feeBps: 200,
            joinDeadline: 1000000,
            playDeadline: 2000000,
            turn: 1,
            moves: 0,
            winner: 0,
            cells: [0, 0, 0, 0, 0, 0, 0, 0, 0],
            coinSompi: 100000000,
          },
          refund: { daa: 1000000 },
        }}
      />,
    );
    expect(html).toContain('A refund returns 1 KAS to the opener.');
    expect(html).not.toMatch(BANNED);
  });

  it('shows a resign on a live tic tac toe coin', () => {
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="tictactoe"
        feeBps="200"
        live={{
          resign: true,
          state: {
            phase: 1,
            amount: 100,
            feeBps: 200,
            joinDeadline: 1,
            playDeadline: 2000000,
            turn: 1,
            moves: 1,
            winner: 0,
            cells: [0, 0, 0, 0, 1, 0, 0, 0, 0],
            coinSompi: 200000000,
          },
        }}
      />,
    );
    expect(html).toContain('X resigns.');
    expect(html).toContain('O won.');
    expect(html).toContain('....X....');
    expect(html).toContain('The coin stays 2 KAS.');
    expect(html).not.toMatch(BANNED);
  });

  it('shows a timeout once the play score is reached', () => {
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="tictactoe"
        feeBps="200"
        live={{
          timeout: { daa: 2000000 },
          state: {
            phase: 1,
            amount: 100,
            feeBps: 200,
            joinDeadline: 1,
            playDeadline: 2000000,
            turn: 1,
            moves: 1,
            winner: 0,
            cells: [0, 0, 0, 0, 1, 0, 0, 0, 0],
            coinSompi: 200000000,
          },
        }}
      />,
    );
    expect(html).toContain('O won because X did not move.');
    expect(html).toContain('The coin stays 2 KAS.');
    expect(html).not.toContain('X resigns.');
    expect(html).not.toMatch(BANNED);
  });

  it('shows a cancel on a waiting tic tac toe coin', () => {
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="tictactoe"
        feeBps="200"
        live={{
          cancel: true,
          state: {
            phase: 0,
            amount: 100,
            feeBps: 200,
            joinDeadline: 1000000,
            playDeadline: 2000000,
            turn: 1,
            moves: 0,
            winner: 0,
            cells: [0, 0, 0, 0, 0, 0, 0, 0, 0],
            coinSompi: 100000000,
          },
        }}
      />,
    );
    expect(html).toContain('The opener cancels.');
    expect(html).toContain('returns 1 KAS to the opener.');
    expect(html).not.toMatch(BANNED);
  });

  it('shows the KAS left in a tic tac toe fee coin', () => {
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="tictactoe"
        feeBps="200"
        live={{
          state: {
            phase: 3,
            amount: 100,
            feeBps: 200,
            joinDeadline: 1,
            playDeadline: 2,
            turn: 1,
            moves: 5,
            winner: 1,
            cells: [1, 1, 1, 0, 0, 0, 0, 0, 0],
            coinSompi: 4000000,
          },
        }}
      />,
    );
    expect(html).toContain('0.0004 KAS');
    expect(html).toContain('0.0396 KAS');
    expect(html).not.toContain('at any time');
    expect(html).not.toMatch(BANNED);
  });

  it('shows two deposit outputs when wallet coins are supplied', () => {
    const owner = '11'.repeat(32);
    const template = 'aa'.repeat(32);
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          walletSompi: 150000000,
          state: {
            side: 0,
            amountUnits: 100,
            coinSompi: 200000000,
            totalH: 0,
            totalB: 0,
            nH: 0,
            nB: 0,
            receiptTemplate: template,
            owner,
          },
        }}
      />,
    );
    expect(html).toContain('Output 0 is the next coin of 3 KAS.');
    expect(html).toContain('Output 1 is the 0.5 KAS receipt.');
    expect(html).toContain('There is no remainder.');
    expect(html).not.toContain(owner);
    expect(html).not.toContain(template);
    expect(html).not.toMatch(BANNED);
  });

  it('names supplied coins without showing their ids', () => {
    const stateId = 'aa'.repeat(32);
    const walletId = '22'.repeat(32);
    const owner = '11'.repeat(32);
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          stateOutpoint: { txid: stateId, index: 1, valueSompi: 200000000 },
          walletOutpoints: [{ txid: walletId, index: 3, valueSompi: 150000000 }],
          state: {
            side: 0,
            amountUnits: 100,
            coinSompi: 200000000,
            totalH: 0,
            totalB: 0,
            nH: 0,
            nB: 0,
            receiptTemplate: 'aa'.repeat(32),
            owner,
          },
        }}
      />,
    );
    expect(html).toContain('Input 0 is the state coin.');
    expect(html).toContain('It is the one input of this covenant.');
    expect(html).toContain('1 wallet coin follows.');
    expect(html).toContain('next coin of 3 KAS');
    expect(html).not.toContain(stateId);
    expect(html).not.toContain(walletId);
    expect(html).not.toContain(owner);
    expect(html).not.toMatch(BANNED);
  });

  it('shows the KAS left in a nearest cent fee coin', () => {
    const owner = '11'.repeat(32);
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="price_guess"
        feeBps="200"
        attestDaa="1000000"
        live={{
          state: {
            phase: 3,
            pool: 400,
            feeBps: 200,
            coinSompi: 8000000,
            owner,
          },
        }}
      />,
    );
    expect(html).toContain('0.0008 KAS');
    expect(html).toContain('0.0792 KAS');
    expect(html).not.toContain('at any time');
    expect(html).not.toContain(owner);
    expect(html).not.toMatch(BANNED);
    const open = renderToStaticMarkup(
      <MatchListBody shape="price_guess" feeBps="200" attestDaa="1000000" />,
    );
    expect(open).toContain('after the pay entry');
    expect(open).not.toContain('at any time');
    expect(open).not.toMatch(BANNED);
  });

  it('shows the nearest cent pay entry once the block score is reached', () => {
    const owner = '11'.repeat(32);
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="price_guess"
        feeBps="200"
        live={{
          daa: 1865000,
          state: {
            phase: 2,
            pool: 400,
            feeBps: 200,
            bestSet: 1,
            coinSompi: 400000000,
            finalizeDaa: 1865000,
            owner,
          },
        }}
      />,
    );
    expect(html).toContain('The recorded guess is paid 3.92 KAS.');
    expect(html).toContain('The next coin holds 0.08 KAS.');
    expect(html).not.toContain('at any time');
    expect(html).not.toContain(owner);
    expect(html).not.toMatch(BANNED);
    const early = renderToStaticMarkup(
      <MatchListBody
        shape="price_guess"
        feeBps="200"
        live={{
          daa: 1864999,
          state: {
            phase: 2,
            pool: 400,
            feeBps: 200,
            bestSet: 1,
            coinSompi: 400000000,
            finalizeDaa: 1865000,
          },
        }}
      />,
    );
    expect(early).toContain('This pay waits until block score 1865000.');
    expect(early).not.toContain('The recorded guess is paid');
    expect(early).not.toMatch(BANNED);
  });

  it('shows the 0.5 KAS a nearest cent receipt returns', () => {
    const owner = '11'.repeat(32);
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="price_guess"
        feeBps="200"
        live={{
          release: { owner },
          receipt: { cents: 3, amount: 100, coinSompi: 50000000, owner },
          state: {
            phase: 3,
            pool: 400,
            feeBps: 200,
            coinSompi: 8000000,
          },
        }}
      />,
    );
    expect(html).toContain('The receipt returns 0.5 KAS.');
    expect(html).toContain('The fee coin stays 0.08 KAS.');
    expect(html).not.toContain('at any time');
    expect(html).not.toContain(owner);
    expect(html).not.toMatch(BANNED);
  });

  it('shows the close score and the attested cent', () => {
    const owner = '11'.repeat(32);
    const seal = renderToStaticMarkup(
      <MatchListBody
        shape="price_guess"
        feeBps="200"
        live={{
          daa: 1000000,
          state: {
            phase: 0,
            feeBps: 200,
            coinSompi: 400000000,
            closeDaa: 1000000,
            owner,
          },
        }}
      />,
    );
    expect(seal).toContain('Entries stop at block score 1000000.');
    expect(seal).toContain('The coin stays 4 KAS.');
    expect(seal).not.toContain(owner);
    expect(seal).not.toMatch(BANNED);
    const attest = renderToStaticMarkup(
      <MatchListBody
        shape="price_guess"
        feeBps="200"
        attestDaa="1864000"
        live={{
          daa: 1864000,
          state: {
            phase: 1,
            feeBps: 200,
            coinSompi: 400000000,
            priceE8: 2499999,
            owner,
          },
        }}
      />,
    );
    expect(attest).toContain('The attested price is 2 cents.');
    expect(attest).toContain('The coin stays 4 KAS.');
    expect(attest).not.toContain(owner);
    expect(attest).not.toMatch(BANNED);
  });

  it('shows the price line close and the side a price records', () => {
    const owner = '11'.repeat(32);
    const close = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          daa: 1000000,
          state: {
            phase: 0,
            totalH: 0,
            totalB: 0,
            nH: 0,
            nB: 0,
            coinSompi: 200000000,
            closeDaa: 1000000,
            owner,
          },
        }}
      />,
    );
    expect(close).toContain('Entries stop at block score 1000000.');
    expect(close).toContain('from 1.95 KAS to 2 KAS');
    expect(close).toContain('up to 99.9% while the event is open');
    expect(close).not.toContain(owner);
    expect(close).not.toMatch(BANNED);
    const proposal = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          state: {
            phase: 1,
            totalH: 0,
            totalB: 0,
            nH: 0,
            nB: 0,
            coinSompi: 200000000,
            priceE8: 2999999,
            roundTs: 1700000000,
            owner,
          },
        }}
      />,
    );
    expect(proposal).toContain('below $0.03');
    expect(proposal).toContain('the lower side is recorded');
    expect(proposal).not.toContain(owner);
    expect(proposal).not.toMatch(BANNED);
  });

  it('shows when a price line becomes final and when a refund opens', () => {
    const owner = '11'.repeat(32);
    const finalHtml = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          daa: 1865000,
          state: {
            phase: 2,
            totalH: 0,
            totalB: 0,
            nH: 0,
            nB: 0,
            coinSompi: 200000000,
            finalizeDaa: 1865000,
            propSide: 0,
            owner,
          },
        }}
      />,
    );
    expect(finalHtml).toContain('The higher side becomes final at block score 1865000.');
    expect(finalHtml).toContain('from 1.95 KAS to 2 KAS');
    expect(finalHtml).not.toContain(owner);
    expect(finalHtml).not.toMatch(BANNED);
    const refundHtml = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          daa: 1999999,
          state: {
            phase: 0,
            totalH: 0,
            totalB: 0,
            coinSompi: 200000000,
            refundDaa: 2000000,
            owner,
          },
        }}
      />,
    );
    expect(refundHtml).toContain('A refund waits until block score 2000000.');
    expect(refundHtml).not.toContain('A refund opens');
    expect(refundHtml).not.toContain(owner);
    expect(refundHtml).not.toMatch(BANNED);
  });

  it('shows the coin a price line receipt pay leaves', () => {
    const owner = '11'.repeat(32);
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          state: {
            phase: 3,
            propSide: 0,
            totalH: 60000,
            totalB: 40000,
            keepBps: 2500,
            feeBps: 200,
            coinSompi: 100000000000,
            nH: 1,
            nB: 0,
            claimed: 0,
            owner,
          },
          receipt: { side: 0, amount: 6000, coinSompi: 50000000 },
        }}
      />,
    );
    expect(html).toContain('data-event-fact="Pay coin"');
    expect(html).toContain('The next coin holds 910.8 KAS and keeps at least the 8 KAS fee.');
    expect(html).toContain('The receipt owner output is at least 89.65 KAS.');
    expect(html).not.toContain(owner);
    const shortHtml = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        live={{
          state: {
            phase: 3,
            propSide: 0,
            totalH: 60000,
            totalB: 40000,
            coinSompi: 100000000,
            nH: 1,
            nB: 0,
            claimed: 0,
          },
          receipt: { side: 0, amount: 6000, coinSompi: 50000000 },
        }}
      />,
    );
    expect(shortHtml).toContain('The coin does not cover this pay.');
    expect(shortHtml).not.toContain('The next coin holds');
    expect(shortHtml).not.toContain('matches the result');
    expect(html + shortHtml).not.toMatch(BANNED);
  });

  it('shows when a supplied receipt can move', () => {
    const owner = '11'.repeat(32);
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          state: { phase: 1, owner },
          receipt: { side: 1, amount: 100, coinSompi: 50000000 },
        }}
      />,
    );
    expect(html).toContain('data-event-fact="Receipt move"');
    expect(html).toContain('This receipt waits until the result is final or a refund is open.');
    expect(html).not.toContain('creates no covenant output');
    expect(html).not.toContain(owner);
    const guessHtml = renderToStaticMarkup(
      <MatchListBody
        shape="price_guess"
        feeBps="200"
        live={{
          state: { phase: 2 },
          receipt: { cents: 3, amount: 100, coinSompi: 50000000 },
        }}
      />,
    );
    expect(guessHtml).toContain('This receipt is the second input and creates no covenant output.');
    expect(html + guessHtml).not.toMatch(BANNED);
  });

  it('names the two coins a tic tac toe join would spend', () => {
    const stateId = 'ab'.repeat(32);
    const joinerId = 'cd'.repeat(32);
    const opener = '11'.repeat(32);
    const joiner = '22'.repeat(32);
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="tictactoe"
        feeBps="200"
        live={{
          state: {
            phase: 0,
            amount: 100,
            feeBps: 200,
            joinDeadline: 1000000,
            playDeadline: 2000000,
            turn: 1,
            moves: 0,
            winner: 0,
            cells: [0, 0, 0, 0, 0, 0, 0, 0, 0],
            coinSompi: 100000000,
            xPk: opener,
          },
          joiner,
          stateOutpoint: { txid: stateId, index: 0, valueSompi: 100000000 },
          joinerOutpoint: { txid: joinerId, index: 1, valueSompi: 100000000 },
        }}
      />,
    );
    expect(html).toContain('data-event-fact="Join coins"');
    expect(html).toContain('Input 0 is the waiting coin of 1 KAS. Input 1 matches that amount. No other input is accepted. Output 0 is the live coin of 2 KAS.');
    expect(html).not.toContain(stateId);
    expect(html).not.toContain(joinerId);
    expect(html).not.toContain(opener);
    expect(html).not.toContain(joiner);
    expect(html).not.toMatch(BANNED);
  });

  it('names the state coin and the receipt coin', () => {
    const stateId = 'ab'.repeat(32);
    const receiptId = 'cd'.repeat(32);
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          state: {
            phase: 3,
            propSide: 0,
            totalH: 60000,
            totalB: 40000,
            keepBps: 2500,
            feeBps: 200,
            coinSompi: 100000000000,
            nH: 1,
            nB: 0,
            claimed: 0,
          },
          receipt: { side: 0, amount: 6000, coinSompi: 50000000 },
          stateOutpoint: { txid: stateId, index: 0, valueSompi: 100000000000 },
          receiptOutpoint: { txid: receiptId, index: 1, valueSompi: 50000000 },
        }}
      />,
    );
    expect(html).toContain('data-event-fact="Receipt coins"');
    expect(html).toContain('Input 0 is the state coin of 1000 KAS. Input 1 is the receipt coin of 0.5 KAS. It is two inputs of this covenant. A plain input beside them is allowed. Output 0 is the next coin of 910.8 KAS.');
    expect(html).not.toContain(stateId);
    expect(html).not.toContain(receiptId);
    expect(html).not.toMatch(BANNED);
  });

  it('names the one coin a tic tac toe cancel spends', () => {
    const stateId = 'ab'.repeat(32);
    const opener = '11'.repeat(32);
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="tictactoe"
        feeBps="200"
        live={{
          cancel: true,
          state: {
            phase: 0,
            amount: 100,
            feeBps: 200,
            joinDeadline: 1000000,
            playDeadline: 2000000,
            turn: 1,
            moves: 0,
            winner: 0,
            cells: [0, 0, 0, 0, 0, 0, 0, 0, 0],
            coinSompi: 100000000,
            xPk: opener,
          },
          stateOutpoint: { txid: stateId, index: 0, valueSompi: 100000000 },
        }}
      />,
    );
    expect(html).toContain('data-event-fact="State coin"');
    expect(html).toContain('Input 0 is the waiting coin of 1 KAS. No other input is accepted. The opener output stays from 0.95 KAS to 1 KAS.');
    expect(html).not.toContain(stateId);
    expect(html).not.toContain(opener);
    expect(html).not.toMatch(BANNED);
  });

it('names the live coin a finished tic tac toe pays', () => {
    const stateId = 'ee'.repeat(32);
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="tictactoe"
        feeBps="200"
        live={{
          state: {
            phase: 2,
            amount: 100,
            feeBps: 200,
            joinDeadline: 1,
            playDeadline: 2,
            turn: 1,
            moves: 5,
            winner: 1,
            cells: [1, 1, 1, 2, 2, 0, 0, 0, 0],
            coinSompi: 200000000,
          },
          stateOutpoint: { txid: stateId, index: 0, valueSompi: 200000000 },
        }}
      />,
    );
    expect(html).toContain('data-event-fact="Claim coins"');
    expect(html).toContain('It is the one input of this covenant.');
    expect(html).toContain('A plain input beside it is allowed.');
    expect(html).toContain('Output 0 is the fee coin of 0.04 KAS. The winner output stays from 1.91 KAS to 1.96 KAS.');
    expect(html).not.toContain(stateId);
    expect(html).not.toMatch(BANNED);
  });

  it('names a nearest cent seal, attestation, and pay coin', () => {
    const stateId = 'ee'.repeat(32);
    const seal = renderToStaticMarkup(
      <MatchListBody
        shape="price_guess"
        feeBps="200"
        live={{
          daa: 1000000,
          state: {
            phase: 0,
            pool: 400,
            feeBps: 200,
            coinSompi: 400000000,
            closeDaa: 1000000,
          },
          stateOutpoint: { txid: stateId, index: 2, valueSompi: 400000000 },
        }}
      />,
    );
    expect(seal).toContain('data-event-fact="Seal coins"');
    expect(seal).toContain('Input 0 is the state coin of 4 KAS. It is the one input of this covenant. A plain input beside it is allowed. Output 0 stays 4 KAS.');
    expect(seal).not.toContain('data-event-fact="Attest coins"');
    const attest = renderToStaticMarkup(
      <MatchListBody
        shape="price_guess"
        feeBps="200"
        attestDaa="1864000"
        live={{
          daa: 1864000,
          state: {
            phase: 1,
            pool: 400,
            feeBps: 200,
            coinSompi: 400000000,
            priceE8: 2499999,
          },
          stateOutpoint: { txid: stateId, index: 2, valueSompi: 400000000 },
        }}
      />,
    );
    expect(attest).toContain('data-event-fact="Attest coins"');
    expect(attest).toContain('It is the one input of this covenant. A plain input beside it is allowed.');
    expect(attest).toContain('Output 0 stays 4 KAS.');
    const pay = renderToStaticMarkup(
      <MatchListBody
        shape="price_guess"
        feeBps="200"
        live={{
          daa: 1865000,
          state: {
            phase: 2,
            pool: 400,
            feeBps: 200,
            bestSet: 1,
            coinSompi: 400000000,
            finalizeDaa: 1865000,
          },
          stateOutpoint: { txid: stateId, index: 2, valueSompi: 400000000 },
        }}
      />,
    );
    expect(pay).toContain('data-event-fact="Finalize coins"');
    expect(pay).toContain('It is the one input of this covenant. A plain input beside it is allowed.');
    expect(pay).toContain('The recorded guess output stays from 3.87 KAS to 3.92 KAS.');
    expect(seal + attest + pay).not.toContain(stateId);
    expect(seal + attest + pay).not.toMatch(BANNED);
  });

  it('names the state coin a price line clock entry keeps', () => {
    const stateId = 'ee'.repeat(32);
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          daa: 1000000,
          state: {
            phase: 0,
            totalH: 0,
            totalB: 0,
            coinSompi: 200000000,
            closeDaa: 1000000,
          },
          stateOutpoint: { txid: stateId, index: 1, valueSompi: 200000000 },
        }}
      />,
    );
    expect(html).toContain('data-event-fact="Clock coins"');
    expect(html).toContain('The next coin stays from 1.95 KAS to 2 KAS.');
    expect(html).toContain('It is the one input of this covenant.');
    expect(html).toContain('A plain input beside it is allowed.');
    expect(html).not.toContain('A deposit needs wallet coins.');
    expect(html).not.toMatch(/only one|exactly one/);
    expect(html).toContain('up to 99.9% while the event is open');
    expect(html).not.toContain(stateId);
    expect(html).not.toMatch(BANNED);
  });

  it('names the coin an owner claim keeps', () => {
    const stateId = 'ee'.repeat(32);
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          state: {
            phase: 0,
            totalH: 0,
            totalB: 0,
            coinSompi: 200000000,
          },
          stateOutpoint: { txid: stateId, index: 4, valueSompi: 200000000 },
        }}
      />,
    );
    expect(html).toContain('data-event-fact="Owner claim"');
    expect(html).toContain('up to 99.9% while the event is open');
    expect(html).toContain('data-event-fact="Owner coins"');
    expect(html).toContain('at least 0.02 KAS and below 2 KAS');
    expect(html).toContain('at most 1.98 KAS');
    expect(html).not.toContain(stateId);
    expect(html).not.toMatch(BANNED);
  });

  it('shows a matching round signature and hides the signature bytes', () => {
    const secret = hexToBytes('77'.repeat(32));
    const pk = bytesToHex(schnorr.getPublicKey(secret));
    const message = 'example:v2:KAS-USD:3000000:1:1700000000:1';
    const sig = bytesToHex(schnorr.sign(blake2b(new TextEncoder().encode(message), { dkLen: 32 }), secret, new Uint8Array(32)));
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          state: {
            phase: 1,
            totalH: 0,
            totalB: 0,
            coinSompi: 200000000,
            priceE8: 3000000,
            roundTs: 1700000000,
            priceText: '3000000',
            confText: '1',
            tsText: '1700000000',
            roundText: '1',
            resolveTs: 1700000000,
            resolveWindow: 600,
            roundSig: sig,
            publicKey: pk, signedMessage: message,
          },
        }}
      />,
    );
    expect(html).toContain('data-event-fact="Proposal"');
    expect(html).toContain('The round signature matches.');
    expect(html).toContain('at or above $0.03');
    expect(html).not.toContain(sig);
    expect(html).not.toContain(pk);
    expect(html).not.toContain('77'.repeat(32));
    expect(html).not.toMatch(BANNED);
    const refused = renderToStaticMarkup(
      <MatchListBody
        shape="price_guess"
        feeBps="200"
        attestDaa="1864000"
        live={{
          daa: 1864000,
          state: {
            phase: 1,
            coinSompi: 400000000,
            priceE8: 2500000,
            priceText: '2500000',
            confText: '1',
            tsText: '1700000000',
            roundText: '1',
            resolveTs: 1700000000,
            resolveWindow: 600,
            roundSig: `${sig}01`,
            publicKey: pk, signedMessage: message,
          },
        }}
      />,
    );
    expect(refused).toContain('data-event-fact="Attest"');
    expect(refused).toContain('The round signature does not match.');
    expect(refused).not.toContain(sig);
    expect(refused).not.toContain(pk);
    expect(refused).not.toMatch(BANNED);
  });

  it('lists supplied higher or lower coins and leaves unknown rows out', () => {
    const dropped = '12'.repeat(32);
    const ended = '34'.repeat(32);
    const foreign = '56'.repeat(32);
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          templateHash: 'aa'.repeat(32),
          matches: [
            { covenantId: A, templateHash: 'aa'.repeat(32), status: 'waiting', deposit: 200000000 },
            { covenantId: A, templateHash: 'aa'.repeat(32), status: 'live', deposit: 200000000 },
            { covenantId: B, templateHash: 'aa'.repeat(32), status: 'active', deposit: 100000000 },
            { covenantId: dropped, templateHash: 'aa'.repeat(32), status: 'open', deposit: 100000000 },
            { covenantId: ended, templateHash: 'aa'.repeat(32), status: 'ended', deposit: 100000000 },
            { covenantId: foreign, templateHash: 'ff'.repeat(32), status: 'waiting', deposit: 100000000 },
          ],
        }}
      />,
    );
    expect(html).toContain('data-match-group="waiting"');
    expect(html).toContain('data-match-group="live"');
    expect(html).toContain(`data-match-id="${A}"`);
    expect(html).toContain(`data-match-id="${B}"`);
    expect(html.match(new RegExp(`data-match-id="${A}"`, 'g'))).toHaveLength(1);
    expect(html).toContain('2 KAS');
    expect(html).toContain('1 KAS');
    expect(html).toContain('abababab...abab, 2 KAS');
    expect(html).toContain('cdcdcdcd...cdcd, 1 KAS');
    expect(html).toContain('Each row is one coin of this script.');
    expect(html).toContain('This page does not send KAS.');
    expect(html).not.toContain('A join must match the amount on that coin.');
    expect(html).not.toContain(`data-match-id="${dropped}"`);
    expect(html).not.toContain(`data-match-id="${ended}"`);
    expect(html).not.toContain(`data-match-id="${foreign}"`);
    expect(html).not.toContain(dropped);
    expect(html).not.toContain(ended);
    expect(html).not.toContain(foreign);
    expect(html).not.toMatch(BANNED);
  });

  it('lists a supplied nearest cent index and does not invent one', () => {
    const listed = renderToStaticMarkup(
      <MatchList
        shape="price_guess"
        feeBps="200"
        attestDaa="1864000"
        live={{
          matches: [
            { covenantId: A, status: 'waiting', deposit: 400000000 },
          ],
        }}
      />,
    );
    expect(listed).toContain('data-match-group="waiting"');
    expect(listed).toContain(`data-match-id="${A}"`);
    expect(listed).toContain('4 KAS');
    expect(listed).toContain('Each row is one coin of this script.');
    expect(listed).toContain('None indexed on this page yet.');
    expect(listed).not.toContain('A join must match the amount');
    expect(listed).not.toMatch(BANNED);
    const empty = renderToStaticMarkup(
      <MatchListBody shape="price_guess" feeBps="200" attestDaa="1864000" live={{ matches: [] }} />,
    );
    expect(empty).toContain('None indexed on this page yet.');
    expect(empty).not.toContain('data-match-id=');
    const absent = renderToStaticMarkup(
      <MatchList
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          state: { phase: 0, totalH: 0, totalB: 0, nH: 0, nB: 0, coinSompi: 200000000 },
          receipts: [],
        }}
      />,
    );
    expect(absent).not.toContain('None indexed on this page yet.');
    expect(absent).not.toContain('data-match-group');
    expect(absent).toContain('This coin is open.');
    expect(absent).not.toMatch(BANNED);
  });

  it('draws the cover for the shape and draws none when the shape is unset', () => {
    const marks = {
      price_line: ['needle', 'A moving mark on a higher and lower line', 'cvx-cover-sway'],
      price_guess: ['digits', 'Nearest cent, the last digit still moving', 'cvx-cover-digit-roll'],
      chess: ['board', 'A chess board with one piece moving', 'cvx-cover-step'],
      tictactoe: ['marks', 'A tic tac toe grid filling in', 'cvx-cover-cell'],
      matched: ['pair', 'Two coins, one waiting for a matching amount', 'cvx-cover-pulse'],
    };
    for (const shape of Object.keys(marks)) {
      const html = renderToStaticMarkup(<MatchListBody shape={shape} feeBps="200" />);
      expect(html).toContain('data-cover-art="' + marks[shape][0] + '"');
      expect(html).toContain('class="cvx-cover"');
      expect(html).toContain(marks[shape][1]);
      expect(html).toContain(marks[shape][2]);
      expect(html).not.toMatch(BANNED);
    }
    const bare = renderToStaticMarkup(<MatchListBody shape="" feeBps="200" />);
    expect(bare).toContain('data-event-shape="unset"');
    expect(bare).not.toContain('data-cover-art');
    expect(bare).not.toContain('<svg');
    expect(bare).not.toContain('class="cvx-cover"');
    expect(bare).not.toMatch(BANNED);
  });

  it('reads one coin and leaves a different coin off the page', () => {
    const html = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          covenantId: A,
          state: {
            covenantId: A,
            phase: 0,
            totalH: 0,
            totalB: 0,
            nH: 0,
            nB: 0,
            coinSompi: 200000000,
          },
          receipts: [],
        }}
      />,
    );
    expect(html).toContain('data-event-fact="Coin read"');
    expect(html).toContain('The state is for this coin.');
    expect(html).toContain('No receipts were given.');
    expect(html).toContain('This coin is open.');
    expect(html).not.toContain(A);
    expect(html).not.toMatch(BANNED);
    const foreign = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          covenantId: A,
          state: {
            covenantId: B,
            phase: 3,
            totalH: 100,
            totalB: 0,
            nH: 1,
            nB: 0,
            coinSompi: 100000000,
          },
          receipts: [],
        }}
      />,
    );
    expect(foreign).toContain('The supplied state is a different coin.');
    expect(foreign).not.toContain('This coin is final.');
    expect(foreign).not.toContain(A);
    expect(foreign).not.toContain(B);
    const bad = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        live={{ covenantId: 'zz', state: { phase: 0, totalH: 0, totalB: 0, nH: 0, nB: 0, coinSompi: 200000000 } }}
      />,
    );
    expect(bad).not.toContain('data-event-fact="Coin read"');
    expect(bad).toContain('This coin is open.');
    const chess = renderToStaticMarkup(
      <MatchListBody shape="chess" feeBps="200" live={{ covenantId: A, state: { phase: 1 } }} />,
    );
    expect(chess).not.toContain('data-event-fact="Coin read"');
    expect(chess).not.toContain(A);
  });

  it('does not pay from a receipt for a different coin', () => {
    const payState = {
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 2500,
      feeBps: 200,
      coinSompi: 100000000000,
      nH: 1,
      nB: 0,
      claimed: 0,
    };
    const receipt = { side: 0, amount: 6000, coinSompi: 50000000 };
    const foreign = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{ covenantId: A, state: payState, receipt: { ...receipt, covenantId: B } }}
      />,
    );
    expect(foreign).toContain('The supplied receipt is a different coin.');
    expect(foreign).not.toContain('910.8 KAS');
    expect(foreign).not.toContain(A);
    expect(foreign).not.toContain(B);
    const same = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{ covenantId: A, state: payState, receipt: { ...receipt, covenantId: A } }}
      />,
    );
    expect(same).toContain('data-event-fact="Pay coin"');
    expect(same).toContain('910.8 KAS');
    expect(same).toContain('The receipt is for this coin.');
    expect(same).not.toContain(A);
    expect(foreign + same).not.toMatch(BANNED);
  });

  it('does not clock from a state coin for a different coin', () => {
    const txid = 'aa'.repeat(32);
    const receiptId = 'ee'.repeat(32);
    const state = {
      phase: 0,
      totalH: 0,
      totalB: 0,
      coinSompi: 200000000,
      closeDaa: 1000000,
    };
    const foreign = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          covenantId: A,
          daa: 1000000,
          state,
          stateOutpoint: { txid, index: 1, valueSompi: 200000000, covenantId: B },
        }}
      />,
    );
    expect(foreign).not.toContain('data-event-fact="Clock coins"');
    expect(foreign).toContain('The supplied state coin is a different coin.');
    expect(foreign).toContain('Entries stop at block score 1000000.');
    expect(foreign).not.toContain(A);
    expect(foreign).not.toContain(B);
    expect(foreign).not.toContain(txid);
    const same = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          covenantId: A,
          daa: 1000000,
          state,
          stateOutpoint: { txid, index: 1, valueSompi: 200000000, covenantId: A },
        }}
      />,
    );
    expect(same).toContain('data-event-fact="Clock coins"');
    expect(same).toContain('Input 0 is the state coin of 2 KAS.');
    expect(same).toContain('The state coin is for this coin.');
    expect(same).not.toContain(A);
    expect(same).not.toContain(txid);
    const payState = {
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 2500,
      feeBps: 200,
      side: 0,
      amountUnits: 6000,
      coinSompi: 100000000000,
      nH: 1,
      nB: 0,
      claimed: 0,
    };
    const foreignReceipt = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        keepBps="2500"
        thresholdE8="3000000"
        live={{
          covenantId: A,
          state: payState,
          receiptSompi: 50000000,
          stateOutpoint: { txid, index: 0, valueSompi: 100000000000, covenantId: A },
          receiptOutpoint: { txid: receiptId, index: 1, valueSompi: 50000000, covenantId: B },
        }}
      />,
    );
    expect(foreignReceipt).toContain('The receipt coin is not on this page. This page does not send KAS.');
    expect(foreignReceipt).not.toContain('Input 1 is the receipt coin of 0.5 KAS');
    expect(foreignReceipt).toContain('The supplied receipt coin is a different coin.');
    expect(foreignReceipt).toContain('The state coin is for this coin.');
    expect(foreignReceipt).not.toContain(A);
    expect(foreignReceipt).not.toContain(B);
    expect(foreignReceipt).not.toContain(txid);
    expect(foreignReceipt).not.toContain(receiptId);
    expect(foreign + same + foreignReceipt).not.toMatch(BANNED);
  });

  it('leaves a supplied coin line in place when the page field is blank', () => {
    const coin = {
      phase: 0,
      totalH: 0,
      totalB: 0,
      nH: 0,
      nB: 0,
      coinSompi: 100000000,
      keepBps: 0,
      thresholdE8: 4000000,
      feeBps: 200,
    };
    const blank = renderToStaticMarkup(
      <MatchListBody shape="price_line" feeBps="200" live={{ covenantId: A, state: coin }} />,
    );
    expect(blank).toContain('KAS at $0.04 or higher, or KAS below $0.04.');
    expect(blank).toContain('The side that is wrong keeps 0% of its amount.');
    expect(blank).toContain('data-creator-fee="2%"');
    expect(blank).not.toContain('$0.03');
    expect(blank).not.toContain(A);

    const written = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="0"
        keepBps="2500"
        thresholdE8="3000000"
        live={{ covenantId: A, state: coin }}
      />,
    );
    expect(written).toContain('data-creator-fee="0%"');
    expect(written).toContain('KAS at $0.03 or higher, or KAS below $0.03.');
    expect(written).toContain('The side that is wrong keeps 25% of its amount.');
    expect(written).not.toContain('$0.04');
    expect(written).not.toContain(A);

    const payState = {
      phase: 3,
      propSide: 0,
      totalH: 60000,
      totalB: 40000,
      keepBps: 2500,
      feeBps: 200,
      thresholdE8: 4000000,
      coinSompi: 100000000000,
      nH: 1,
      nB: 0,
      claimed: 0,
    };
    const pay = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps="200"
        live={{
          covenantId: A,
          state: payState,
          receipt: { side: 0, amount: 6000, coinSompi: 50000000 },
        }}
      />,
    );
    expect(pay).toContain('910.8 KAS');
    expect(pay).toContain('KAS at $0.04 or higher, or KAS below $0.04.');
    expect(pay).toContain('The side that is wrong keeps 25% of its amount.');
    expect(pay).not.toContain(A);

    const guess = renderToStaticMarkup(
      <MatchListBody
        shape="price_guess"
        feeBps="200"
        live={{ covenantId: A, state: { attestDaa: 1864000, phase: 0, pool: 400, feeBps: 200, coinSompi: 400000000 } }}
      />,
    );
    expect(guess).toContain('block score 1000000');
    expect(guess).toContain('attestation 1864000');
    expect(guess).not.toContain(A);

    const guessWritten = renderToStaticMarkup(
      <MatchListBody
        shape="price_guess"
        feeBps="200"
        attestDaa="2864000"
        live={{ covenantId: A, state: { attestDaa: 1864000, phase: 0, pool: 400, feeBps: 200, coinSompi: 400000000 } }}
      />,
    );
    expect(guessWritten).toContain('block score 2000000');
    expect(guessWritten).toContain('attestation 2864000');
    expect(guessWritten).not.toContain('1864000');
    expect(guessWritten).not.toContain(A);

    const chess = renderToStaticMarkup(
      <MatchListBody shape="chess" feeBps="200" live={{ covenantId: A, state: { phase: 1, keepBps: 0 } }} />,
    );
    expect(chess).not.toContain('data-event-fact="Coin read"');
    expect(chess).toContain('data-event-shape="chess"');
    expect(chess).not.toContain(A);
    expect(blank + written + pay + guess + guessWritten + chess).not.toMatch(BANNED);
  });

  it('uses a written percent when no bps value is written', () => {
    const percent = renderToStaticMarkup(
      <MatchListBody shape="price_line" fee_percent={0} keepBps="2500" thresholdE8="3000000" />,
    );
    expect(percent).toContain('data-creator-fee="0%"');
    expect(percent).toContain('0% is written on this page.');
    expect(percent).not.toContain('2% is written on this page.');

    const omitted = renderToStaticMarkup(<MatchListBody shape="price_line" />);
    expect(omitted).toContain('data-creator-fee="2%"');
    expect(omitted).toContain('2% is written on this page.');

    const bps = renderToStaticMarkup(
      <MatchListBody shape="price_line" feeBps="200" fee_percent={0} />,
    );
    expect(bps).toContain('data-creator-fee="2%"');
    expect(bps).toContain('2% is written on this page.');
    expect(bps).not.toContain('0% is written on this page.');

    const spaces = renderToStaticMarkup(<MatchListBody shape="price_line" fee_percent="  " />);
    expect(spaces).toContain('data-creator-fee="2%"');

    const cleared = renderToStaticMarkup(
      <MatchListBody
        shape="price_line"
        feeBps=""
        live={{
          state: {
            phase: 0,
            totalH: 0,
            totalB: 0,
            nH: 0,
            nB: 0,
            coinSompi: 100000000,
            feeBps: 200,
            keepBps: 0,
            thresholdE8: 4000000,
          },
        }}
      />,
    );
    expect(cleared).not.toContain('is written on this page');
    expect(cleared).not.toContain('data-creator-fee=');
    expect(cleared).toContain('KAS at $0.04 or higher, or KAS below $0.04.');
    expect(cleared).toContain('The side that is wrong keeps 0% of its amount.');

    expect(percent + omitted + bps + spaces + cleared).not.toMatch(BANNED);
  });
});
