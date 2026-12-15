import { describe, expect, it } from 'vitest';
import { exploreCardLive, raffleFilledFromLive, raffleSeatPlan } from '../exploreCardLive.js';

const luckyKit = {
  theme: {
    raffle_kit: {
      seedSompi: 200000000,
      slots: [null, { owner: 'aa' }, null],
    },
  },
};

describe('exploreCardLive', () => {
  it('reads Lucky seats from the kit and prefers live TVL when the kit is behind', () => {
    const plan = raffleSeatPlan({ redeem_kind: 'raffle_lucky' }, luckyKit, 'Lucky Kaspian');
    expect(plan.tickets).toBe(3);
    expect(plan.ticketKas).toBe(1);
    expect(raffleFilledFromLive(plan, 4)).toBe(2);
    const live = exploreCardLive({
      covenant: { redeem_kind: 'raffle_lucky' },
      catalog: luckyKit,
      liveKas: 4,
      name: 'Lucky Kaspian',
    });
    expect(live.meter).toEqual({ filled: 2, total: 3, pct: 67 });
    expect(live.facts[0]).toEqual({ label: 'Open', value: '1' });
    expect(live.facts[1]).toEqual({ label: 'A place', value: '1 KAS' });
  });

  it('names Raffle King as ten seats of 10 KAS when the kit is missing', () => {
    const live = exploreCardLive({
      covenant: { redeem_kind: 'raffle_ten' },
      catalog: {},
      liveKas: 12,
      name: 'Raffle King',
    });
    expect(live.meter).toEqual({ filled: 1, total: 10, pct: 10 });
    expect(live.facts.map((row) => row.value)).toEqual(['9', '10 KAS']);
  });

  it('does not invent a 10000 seat board', () => {
    const live = exploreCardLive({
      covenant: { redeem_kind: 'silverscript' },
      name: '10,000 KAS draw',
      liveKas: 2,
    });
    expect(live.meter).toBeNull();
  });

  it('shows a deadman heir wait from tip DAA', () => {
    const live = exploreCardLive({
      covenant: { redeem_kind: 'deadman:572000000' },
      name: "Deadman's Switch",
      liveKas: 1,
      tipDaa: 571136000,
    });
    expect(live.meter).toBeNull();
    expect(live.facts[0].label).toBe('Heir');
    expect(live.facts[0].value).toMatch(/^in /);
  });

  it('says the heir can take it when the wait is over', () => {
    const live = exploreCardLive({
      covenant: { redeem_kind: 'deadman:100' },
      name: "Deadman's Switch",
      liveKas: 1,
      tipDaa: 100,
    });
    expect(live.facts[0]).toEqual({ label: 'Heir', value: 'can take it' });
  });

  it('does not repeat YES, NO, refund on a path card', () => {
    const live = exploreCardLive({
      covenant: { redeem_kind: 'binary_oracle_select' },
      name: 'The Year Gate',
      liveKas: 5,
    });
    expect(live.facts).toEqual([]);
  });

  it('names YES, NO, refund on a conditional outcome and the refund delay', () => {
    const live = exploreCardLive({
      covenant: { redeem_kind: 'binary_oracle_select:864000' },
      name: 'The Night Reveal',
      liveKas: 1,
    });
    expect(live.facts[0]).toEqual({ label: 'Return after', value: '1 day' });
  });

  it('keeps a hashlock honest', () => {
    const live = exploreCardLive({
      covenant: { redeem_kind: 'hashlock' },
      name: 'Courier Seal',
      liveKas: 1,
    });
    expect(live.facts[0]).toEqual({ label: 'Opens with', value: 'Secret and key' });
  });

  it('puts a signed feed price first when a quote is present', () => {
    const live = exploreCardLive({
      covenant: { redeem_kind: 'binary_oracle_select:864000' },
      name: 'The Night Reveal',
      liveKas: 1,
      quote: { symbol: 'BTC-USD', price: 90123.4 },
    });
    expect(live.facts[0]).toEqual({ label: 'BTC', value: '$90,123' });
    expect(live.facts[1].label).toBe('Return after');
  });

  it('fills a studio page from its spend blocks when the redeem kind is opaque', () => {
    const live = exploreCardLive({
      covenant: { redeem_kind: 'silverscript' },
      catalog: { blocks: [{ type: 'OpcodeActionBar' }] },
      name: 'The Public Lock',
      liveKas: 1,
    });
    expect(live.facts[0]).toEqual({ label: 'On this page', value: 'Open to spend' });
  });
});
