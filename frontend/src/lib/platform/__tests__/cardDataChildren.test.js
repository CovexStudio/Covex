import { describe, it, expect } from 'vitest';
import { cardFrameKey, fillCardTokens, cardData, cardTokenValues } from '../cardFrame.js';

// The card figure counts the event's child coins (raffle ticket stubs, entry deposits).
const row = (extra = {}) => ({
  project: { id: 'a'.repeat(64), record: { name: 'New Year Raffle' } },
  instances: [{ contract: 'Raffle', txid: 'b'.repeat(64), index: 0, value: 250000000, unspent: true }],
  counts: { open: 0, live: 0, done: 0 },
  ...extra,
});

describe('cardData counts child coins', () => {
  it('uses row.sompi when it includes child coins', () => {
    const d = cardData(row({ sompi: 350000000, child_coins: 2 }));
    expect(d.locked).toBe('3.5 KAS');
    expect(cardTokenValues(d).pot).toBe('3.5 KAS');
    expect(d.coins).toBe(3);
    expect(d.assets[0].amount).toBe('350000000');
  });
  it('falls back to the followed coins without row.sompi', () => {
    const d = cardData(row());
    expect(d.locked).toBe('2.5 KAS');
    expect(d.coins).toBe(1);
  });
  it('never shows less than the followed coins', () => {
    expect(cardData(row({ sompi: 100000000 })).locked).toBe('2.5 KAS');
  });
});

it('withholds old holdings, phase counts and state from stale cards', () => {
  for (const patch of [
    { coinsUnread:true, sompi:500000000, child_coins:2 },
    { snapshot:{problem:'unavailable'} },
    { sompi:9007199254740992 },
    { instances:[{value:'500000000', unspent:true, unspent_from:'last_good'}] },
  ]) {
    const d = cardData(row(patch));
    expect(d.event.name).toBe('New Year Raffle');
    expect(d.stale).toBe(true);
    expect(d.instances).toEqual([]);
    expect(d.assets[0]).toMatchObject({amount:null,text:'Unavailable'});
    expect(cardTokenValues(d)).toMatchObject({locked:'Unavailable',pot:'Unavailable',coins:'-',open:'-',live:'-',done:'-'});
  }
});

it('never rounds a precise decimal amount while filling card data', () => {
  const d = cardData(row({sompi:'9007199254740993'}));
  expect(d.assets[0].amount).toBe('9007199254740993');
  expect(d.locked).toBe('90071992.54740993 KAS');
});

it('removes stale or failed creator observations from card text', () => {
  for (const state of [{stale:true},{ok:false}]) {
    const data = {feed:{...state,fields:{price:'12'}}};
    expect(fillCardTokens('{{data.feed.price}}', {data})).toBe('');
  }
});

it('replaces static values of equal length without restarting a live script on every poll', () => {
  const first = cardData(row({sompi:300000000}));
  const next = cardData(row({sompi:400000000}));
  const stale = cardData(row({coinsUnread:true}));
  expect(cardFrameKey('{{locked}}',first)).not.toBe(cardFrameKey('{{locked}}',next));
  expect(cardFrameKey('script',first)).toBe(cardFrameKey('script',next));
  expect(cardFrameKey('script',next)).not.toBe(cardFrameKey('script',stale));
});
