import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { raffleTicketChoice } from '../raffleTicket.js';
import { buyPool, claimPool, encodeState, openPool, payloadFor, poolFromPayload } from '../pool10k.js';

const PAGE = readFileSync(fileURLToPath(new URL('../../pages/Raffle.jsx', import.meta.url)), 'utf8');

describe('draw payload', () => {
  it('carries the draw state and does not append the purchase list', () => {
    const open = openPool();
    expect(payloadFor(open)).toEqual(encodeState(open));
    expect(payloadFor(open).length).toBe(144);
    const owner = new Uint8Array(32);
    owner[0] = 4;
    const next = buyPool(open, owner, 10n);
    expect(next.entries).toHaveLength(1);
    expect(payloadFor(next).length).toBe(144);
    const carried = poolFromPayload(payloadFor(next));
    expect(carried.roster).toBe(false);
    expect(carried.tickets).toBe(10n);
    expect(carried.entries).toEqual([]);
    expect(payloadFor(carried)).toEqual(payloadFor(next));
    const claimed = claimPool(carried);
    expect(claimed.fee).toBe(0n);
    expect(payloadFor(claimed).length).toBe(144);
    expect(payloadFor(claimed).slice(16, 24)).toEqual(new Uint8Array(8));
    const extra = new Uint8Array(192);
    extra.set(payloadFor(next));
    expect(() => poolFromPayload(extra)).toThrow(/draw state/);
    expect(() => buyPool(carried, owner, 1n)).toThrow(/does not list those keys/);
    const parsedOpen = poolFromPayload(payloadFor(open));
    expect(parsedOpen.roster).toBe(true);
    expect(parsedOpen.entries).toEqual([]);
  });
});

describe('raffle ticket amounts', () => {
  it('buys one ticket at 10 KAS and ten tickets at 100 KAS', () => {
    expect(raffleTicketChoice('10')).toMatchObject({ tickets: 1, whole: true, room: 1000 });
    expect(raffleTicketChoice('100')).toMatchObject({ tickets: 10, whole: true });
  });

  it('refuses a partial ticket and a payment past the seats that are left', () => {
    expect(raffleTicketChoice('15').whole).toBe(false);
    expect(raffleTicketChoice('9').whole).toBe(false);
    expect(raffleTicketChoice('30', 998).whole).toBe(false);
    expect(raffleTicketChoice('20', 998)).toMatchObject({ tickets: 2, whole: true, room: 2 });
  });

  it('refuses a ticket payment until the open-pool seed is locked', () => {
    const closed = 'This draw stays closed until the 2 KAS open-pool seed is locked at this address. This page will not take KAS before that coin is here.';
    const start = PAGE.indexOf('async function putIn()');
    const end = PAGE.indexOf('async function submitSpend');
    const body = PAGE.slice(start, end);
    expect(PAGE).toContain('data-draw-payment="closed"');
    expect(PAGE).toContain('data-engine-spend="accepted"');
    expect(PAGE).toContain('data-previous-seed="unmoved"');
    const seedParagraph = PAGE.slice(PAGE.indexOf('data-previous-seed="unmoved"') - 160, PAGE.indexOf('data-previous-seed="unmoved"'));
    expect(seedParagraph).toContain('break-words');
    const drawNotes = PAGE.slice(PAGE.indexOf('How the draw works'), PAGE.indexOf('{DRAW_ADDRESS}'));
    expect(drawNotes).toContain('break-words');
    expect(PAGE).not.toContain('data-continuation-replay="rejected"');
    expect(PAGE).not.toContain('leaves an extra value on the stack');
    expect(PAGE).not.toContain('This funded script cannot');
    expect(PAGE).toContain('After DAA score 580,000,000 a return of the newest purchase is specified. The engine accepts that return on this script. No purchase is locked here yet, so there is nothing to return.');
    expect(PAGE).toContain('The creator share is the fee recorded in the covenant. The engine accepts that payment on this script. No ticket is locked here yet, so there is no share to take. This page will not take KAS.');
    expect(PAGE).toContain('At 1,000 tickets the committed secret names one ticket. The engine accepts the 9,800 KAS prize on this script. No ticket is locked here yet, so the prize has not been paid. This page will not take KAS.');
    expect(PAGE).toContain('The earlier 2 KAS stays on kaspa:pqryyu38nkqnhg8lv9nc9dm3lcx46hyg9n853hgyevw6qna50w4axd09y5vc2. That coin uses the previous script. This page does not spend it and does not move it.');
    expect(PAGE).toContain('The consensus engine accepts a ten-ticket purchase, the creator fee, the 9,800 KAS prize, and a return of the newest purchase on this script. Each spend leaves one value on the stack. A purchase spends the covenant coin and exactly one payment coin. This address holds no KAS yet, and no mainnet payment has been accepted. A purchase, the creator fee, and the newest return require the transaction payload to be the next draw state. The prize requires the payload to be the draw state being spent. The merkle root inside that state is the purchase list. The engine rejects a different payload on those spends, including one that appends the purchase list. A purchase has one output, or two when the change pays the ticket owner. The engine rejects a change that pays another key. The creator fee, the prize, and the newest return have two outputs, or three when the fee payer receives change.');
    expect(PAGE).toContain('data-draw-roster="root"');
    expect(PAGE).toContain('The draw state commits the purchase list as its merkle root. This page does not list the ticket keys, so the prize and the return stay closed.');
    expect(PAGE).not.toContain('and its purchase list');
    expect(PAGE).not.toContain('The creator can take that share at any time, and nothing else.');
    expect(PAGE).not.toContain('That ticket is paid the prize.');
    expect(PAGE).toContain(closed);
    const plan = readFileSync(fileURLToPath(new URL('../poolBuy.js', import.meta.url)), 'utf8');
    const ticketPlan = plan.slice(plan.indexOf('export function planTicketBuy'), plan.indexOf('export function planCovenantSpend'));
    expect(ticketPlan).toContain('sigOpCount: 1');
    expect(ticketPlan).not.toContain('sigOpCount: 0');
    expect(ticketPlan).toContain('const selected = [chosen]');
    expect(ticketPlan).toContain('exactly one payment coin');
    const drawFn = PAGE.slice(PAGE.indexOf('async function openDraw'), PAGE.indexOf('async function returnNewest'));
    expect(drawFn).toContain('payload: payloadFor(draw.pool)');
    expect(drawFn).not.toContain('Uint8Array(0)');
    const spendPlan = plan.slice(plan.indexOf('export function planCovenantSpend'));
    expect(spendPlan).toContain('sigOpCount: 1');
    expect(spendPlan).not.toContain('sigOpCount: 0');
    expect(body.indexOf('return;')).toBeGreaterThan(-1);
    expect(body.indexOf('return;')).toBeLessThan(body.indexOf('broadcastTransaction'));
    expect(body.indexOf('planTicketBuy')).toBeGreaterThan(body.indexOf('return;'));
    expect(PAGE).toMatch(/>\s*Closed\s*</);
    expect(PAGE).toContain('disabled');
    expect(PAGE).toContain('Take the creator share');
    expect(PAGE).toContain('Open the draw');
    expect(PAGE).toContain('Return the newest purchase');
    expect(PAGE).toContain('The prize stays closed on this page. This page will not move the draw coin.');
    expect(PAGE).not.toContain('This stays closed until 1,000 tickets are in.');
    expect(PAGE.split('data-draw-spend="closed"').length - 1).toBe(3);
    for (const name of ['async function takeShare()', 'async function openDraw()', 'async function returnNewest()']) {
      const start = PAGE.indexOf(name);
      const next = PAGE.indexOf('async function', start + name.length);
      const fn = PAGE.slice(start, next === -1 ? undefined : next);
      const closedAt = fn.indexOf('setStatus(DRAW_SPEND_CLOSED)');
      const returnAt = fn.indexOf('return;');
      const spendAt = fn.indexOf('submitSpend');
      expect(closedAt).toBeGreaterThan(-1);
      expect(returnAt).toBeGreaterThan(closedAt);
      expect(spendAt).toBeGreaterThan(returnAt);
    }
  });
});
