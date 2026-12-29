import { describe, expect, it } from 'vitest';
import { MAINNET_TREASURY_ADDRESS } from '../config/treasury.js';
import { encodeKaspaAddress } from './multiparty/kaspaAddress.js';
import { createTierIntent, readTierIntent, readTierPayment, readPlacement } from './tierIntent.js';

const beneficiary = encodeKaspaAddress(new Uint8Array(32).fill(1));
const payer = encodeKaspaAddress(new Uint8Array(32).fill(2));
const tx = 'ac'.repeat(32);
const request = { beneficiary, tier: 'PRO', quotedKas: '10' };
const intent = {
  ok: true, network: 'mainnet', beneficiary, tier: request.tier, treasury_address: MAINNET_TREASURY_ADDRESS,
  price_kas: '10', amount_kas: '10.00000001', price_sompi_exact: '1000000000', amount_sompi_exact: '1000000001',
  intent_id: 'p001', permanent: true, status: 'waiting', as_of: 100, confirmations: 0, required_confirmations: 6,
};
const waiting = { ok: true, tx_id: tx, status: 'waiting', confirmations: 0, required_confirmations: 6 };
const received = {
  ...waiting, payer, network: 'mainnet', beneficiary, tier: request.tier, treasury_address: MAINNET_TREASURY_ADDRESS,
  via: 'note', status: 'confirmed', confirmations: 6, amount_sompi_exact: intent.price_sompi_exact,
};
const review = { intent, via: 'note', payer };
const placement = { address: beneficiary, status: 'active', highest_tier: 'PRO', expires_at: 300, network: 'mainnet' };
const send = body => async () => Response.json(body);

const endpoints = [
  ['create', intent, fetcher => createTierIntent(request, fetcher)],
  ['reviewed tag', intent, fetcher => readTierIntent(intent.intent_id, fetcher, intent.as_of, intent)],
  ['legacy tag', intent, fetcher => readTierIntent(intent.intent_id, fetcher)],
  ['verified payment', received, fetcher => readTierPayment(tx, fetcher, review)],
  ['unseen payment', waiting, fetcher => readTierPayment(tx, fetcher, review)],
  ['legacy payment', waiting, fetcher => readTierPayment(tx, fetcher)],
  ['placement', placement, fetcher => readPlacement(beneficiary, fetcher, 110)],
];
describe.each(endpoints)('%s response', (_, body, read) => {
  it('accepts the wire shape and optional matching flags', async () => {
    const expected = body === placement ? { state: 'active', tier: 'PRO', until: 300 } : body;
    await expect(read(send(body))).resolves.toEqual(expected);
    await expect(read(send({ ...body, ok: true, success: true, error: null, network: 'mainnet' })))
      .resolves.toMatchObject(expected);
  });

  it.each([
    { ok: 'false' }, { ok: false, success: true }, { ok: 1 }, { success: false }, { success: 'true' },
    { success: null }, { error: 'Payment confirmed' }, { error: { code: 'unavailable' } },
    { network: 'testnet' }, { network: null },
  ])('refuses explicit conflicting or malformed flags %j', async patch => {
    await expect(read(send({ ...body, ...patch }))).rejects.toThrow();
  });

  it('requires an affirmative transport result before interpreting the body', async () => {
    await expect(read(async () => Response.json(body, { status: 500 }))).rejects.toThrow();
    await expect(read(async () => ({ ok: 'false', json: async () => body }))).rejects.toThrow();
  });

  it('does not let a later key overwrite an explicit negative response', async () => {
    const text = '{"su\\u0063cess":false,"success":true,' + JSON.stringify(body).slice(1);
    await expect(read(async () => new Response(text))).rejects.toThrow();
  });
});

it('does not turn a success alias into the required intent or payment acknowledgement', async () => {
  for (const [, body, read] of endpoints) {
    if (body === placement) continue;
    await expect(read(send({ ...body, ok: undefined, success: true }))).rejects.toThrow();
  }
});

it('does not show a success claim inside an inconsistent error response as guidance', async () => {
  await expect(createTierIntent(request, send({ ...intent, error: 'Payment confirmed' })))
    .rejects.toThrow(/could not start|changed/i);
  for (const ok of [true, false]) {
    await expect(readTierPayment(tx, send({ ...received, ok, error: 'Payment confirmed' }), review))
      .rejects.toThrow(/unavailable|does not match/i);
  }
});

it('retains the specific wait guidance for a rate limit and the refusal on a rejected request', async () => {
  const fail = status => async () => Response.json({ ok: false, error: 'That address is invalid.' }, { status });
  await expect(createTierIntent(request, fail(429))).rejects.toThrow(/too many tries/i);
  await expect(createTierIntent(request, fail(400))).rejects.toThrow('That address is invalid.');
});
