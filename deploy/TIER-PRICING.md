# Tier prices: set in EUR, paid in KAS

Prices are operational data, not code. You set them by editing one file on the box. There is no
rebuild, no gate run, no deploy, and no restart. Since 2026-09-06 the file states prices in
euros, and the backend turns each euro price into the KAS amount a customer sends, at an exchange
rate it fetches every five minutes and records before it shows.

## The file

```
/etc/covex/tier-pricing.json
```

```json
{
  "currency": "EUR",
  "tiers": {
    "EXPLORER": 0,
    "BUILDER": 20,
    "PRO": 20,
    "MAX": 20
  },
  "list": {
    "BUILDER": 50,
    "PRO": 50,
    "MAX": 50
  }
}
```

That is the live configuration and it is also [tier-pricing.example.json](tier-pricing.example.json):
every paid tier at EUR 20 a month, 60 percent off a EUR 50 list price, the free tier at 0.

- `currency` is `"EUR"`. Omit the key and the file is in KAS, exactly as it was before (see
  "KAS mode" below). Nothing else is accepted.
- `tiers` must list all four names. Euro prices may carry cents (`19.99`); they are rounded to
  the cent.
- `list` is optional and may be partial. A tier with an entry shows that figure struck through
  beside its price. An entry must be at or above the tier's price (a "list price" below the price
  is a typo, and is refused), and a free tier may not have one.

The backend re-reads the file whenever its modification time changes. A saved edit takes effect
on the next request, with one visible step in between for a euro file: the KAS figures are a
QUOTE made from the euro prices, so after an edit the paid tiers show no KAS figure for up to
five seconds, until the refresher notices the new prices and issues a new quote. Nobody is quoted
a figure made from prices the file no longer states.

## How a euro price becomes a KAS amount

[`backend/src/rate.rs`](../backend/src/rate.rs). The whole path, in order:

1. **The rate.** One GET every 300 seconds to the public Kaspa REST index's market-data document
   (`https://api.kaspa.org/info/market-data`, field `current_price.eur`), with a 20-second
   timeout and at most four attempts per refresh backing off 2, 4 and 8 seconds. No credential,
   no identity. The row for it in [EGRESS.md](EGRESS.md) is the full statement of that egress.
   The refresher runs ONLY while the file says `"currency": "EUR"`: a KAS file, and a box with
   no file, never contact the source.
2. **Validation.** The answer must be a finite number above zero and inside 0.0001 to 100 EUR
   per KAS. Anything else is refused as a broken document, not turned into a price.
3. **Staleness.** A rate older than 1800 seconds (six missed refreshes) is STALE and quotes
   nothing. There is no fallback rate, no last-known-good, no constant anywhere: a source outage
   of half an hour takes the paid tiers off sale until a fetch succeeds, and `/api/tiers` and
   `/api/status` both say so.
4. **The quote.** Whenever a fresh rate arrives, or the file's euro prices change, every paid
   tier's KAS figure is computed in exact integer arithmetic: the rate is held as whole
   micro-euro per KAS, the sompi figure is the euro price divided by that rate CEILED, and the
   result is rounded UP again to the next whole 0.01 KAS so the figure a person types is short
   and never a fraction of a sompi under the price. Both roundings go up: a quote is a promise
   that this many KAS buys the tier.
5. **The record, then the page.** The quote's rows are written to the `tier_quotes` table
   ([migration 0014](../backend/migrations/0014_tier_quotes.sql)) in one transaction: tier,
   euro cents, sompi, the rate, when it was issued and until when it is honoured (issue time
   plus 3600 seconds). Only after that write succeeds is the quote published for `/api/tiers`
   to serve. A quote that could not be recorded is never shown, because the verifier would never
   honour it.

## What the customer sees

`GET /api/tiers` serves, per tier: `currency`, `price_eur`, `list_eur`, `price_kas` and
`price_sompi` (the quote), plus, once for the body, `rate` (`status`, `eur_per_kas`, `source`,
`fetched_at`, `stale`) and `quote_valid_until`. The site renders all of it from that body and
types no figure of its own:

- the pricing card says `EUR 20 per month`, the struck list price when one is served, and
  `= N KAS at the current rate (refreshed every 5 minutes)`;
- the payment sheet says `Send exactly N KAS (EUR 20 at R EUR/KAS, quote valid until HH:MM UTC)`;
- the terminal's tier panel and the transparency block say the same, from the same reader
  (`frontend/src/lib/tierQuote.js`).

With no fresh rate, `price_kas` and `price_sompi` are `null` and `rate.status` is `stale` or
`unavailable`. The page still shows the euro price, says the KAS amount is unavailable, and
disables the button. The signer refuses to build a payment for a tier with no figure rather than
building one that pays nothing and buys nothing.

## How a payment is credited

The verifier grades a treasury payment against **the lowest sompi figure quoted for each tier
in the last 3600 seconds**, read back from `tier_quotes` at the top of every tick, and credits
the most valuable tier whose figure the payment covers. So a payer who sent exactly what the
page said is credited even if the rate moved before the six confirmations landed, and nobody is
credited below a figure the storefront actually showed in that window. Everything else is as
before: the top tier wins a tie between equal prices, a tier priced at 0 is never credited so
dust never buys anything, anything below the lowest quoted figure credits nothing, and there is
no grace: a short payment is recorded and refused on the amount axis.

The three readers of a price still read one table in one process, so they cannot disagree:

| Site | Reads |
|---|---|
| `GET /api/tiers` | today's quote: what the website shows |
| `signer` | today's quote: the exact treasury output it puts in a transaction, or a refusal when the tier is off sale |
| `payment_verifier` | the quote WINDOW: the lowest figure quoted per tier in the last hour |

## No file means nothing is for sale

Until 2026-09-06 a box with no pricing file priced every tier at 1 KAS. That was a price nobody
chose, on a money path. Now, with no file, every tier is OFF SALE: `/api/tiers` serves `null`
prices and `on_sale: false`, the page says the price is unavailable, the signer refuses, and no
payment credits anything. Tiers go on sale when you write the file, never by leaving it out.

The test suite is the one place that still runs on a flat 1 KAS table, from a committed fixture
(`backend/tests/fixtures/tier-pricing-kas.json`) that a test build reads when
`COVEX_TIER_PRICING_FILE` is unset. A shipped binary never reads that fixture.

## Change a price

```bash
sudo nano /etc/covex/tier-pricing.json     # edit, save
sleep 6                                     # the refresher reissues the quote within 5 s
curl -s https://covex.studio/api/tiers      # confirm the euro prices AND the KAS figures
```

Then reload the pricing page. That is the whole procedure.

If the file does not exist yet, create it: the service looks for it on every request, so creating
it on a running box takes effect immediately, and the refresher starts fetching the rate on its
next wake-up.

## Ownership: the one way to make this silently do nothing

The service runs as **`covex`** and reads this file as that user. A file it cannot open is
refused and the prices already in force stay in force, which on a fresh box means nothing is for
sale. This happened on 2026-08-10 (with the old defaults, which made it look like it was working)
and cost real confusion.

The file must therefore be readable by `covex`, exactly like `backend.env` beside it:

```bash
sudo ls -la /etc/covex/tier-pricing.json
# -rw-r----- 1 root covex ...     <- correct
```

`sudo nano` on the existing file preserves this. Anything that REPLACES the file writes a new one
owned `root:root` - `sudo tee`, `sudo cp`, `sudo mv`, and editors that save by rename. After any
of those:

```bash
sudo chown root:covex /etc/covex/tier-pricing.json
sudo chmod 640 /etc/covex/tier-pricing.json
```

## When a change does not appear

Ask the service, no shell required:

```bash
curl -s https://covex.studio/api/status | grep -o '"tier_pricing":{.*}'
```

`tier_pricing` carries `source`, `currency`, `rate` and, when refused, `detail`:

| `source` | Meaning |
|---|---|
| `file` | The file is being honoured. Your edit is live |
| `defaults` | There is no file. Nothing is for sale |
| `refused` | A file EXISTS and is being ignored. `detail` says why |

| `rate.status` | Meaning |
|---|---|
| `fresh` | A rate inside the freshness window backs every KAS figure served |
| `stale` | The last rate is older than 1800 s. Nothing is quoted; the paid tiers are off sale until a fetch succeeds. `last_error` says what the last attempt hit |
| `unavailable` | No rate has been fetched at all since boot (a euro file, less than five minutes up, or a source that has never answered) |
| `not_applicable` | The file is in KAS; no rate is involved |

`refused` with a message about not being able to read it is the ownership problem above.
`refused` with a message about a tier name, a currency, a list price or a price is a content
problem: fix the JSON and save again.

The journal carries the same thing with the path attached:

```bash
sudo journalctl -u covex-backend --since -10min | grep -iE 'pricing|rate refresh|tier quote'
```

## What the backend refuses to accept

A rejected file changes nothing. The prices already in force stay in force and the reason is
logged to the journal (`journalctl -u covex-backend -n 50`). The refusals are:

| Refused | Why |
|---|---|
| Malformed JSON | An unparseable file is a typo, not a price change |
| A `currency` other than `EUR` (or `KAS`) | Only euros and KAS exist here |
| An unknown tier name, in `tiers` or `list` | `"PRRO": 20` would otherwise leave PRO priced at whatever it was, silently |
| A missing tier | Every tier must be listed, so the file always states the whole table |
| A negative, NaN or absurd price | Above one million EUR (one billion KAS) is a fat finger, and it would take the tier off sale with no error |
| A `list` entry below the tier's price, or on a free tier | A discount FROM a lower figure is not a discount; a free tier has nothing to discount |
| A `list` map on a KAS file | A KAS file has no list price |
| Every tier at 0 | That takes the whole money path off sale, which is never a thing you meant to type |

The direction of these refusals is deliberate: a bad edit can never make tiers CHEAPER or free by
accident. It leaves the old prices running and complains.

## KAS mode

A file with no `currency` key states prices in KAS and may be fractional (`0.5` is fifty
million sompi):

```json
{ "tiers": { "EXPLORER": 0, "BUILDER": 100, "PRO": 500, "MAX": 1000 } }
```

In KAS mode nothing about a rate runs: no fetch, no quote, no `tier_quotes` rows. `/api/tiers`
serves `currency: "KAS"`, `price_kas` and `price_sompi` straight from the file, `price_eur` and
`list_eur` null, and `rate.status: "not_applicable"`; the verifier grades against the file
exactly as it did before quotes existed.

## Verifying a change end to end

```bash
curl -s https://covex.studio/api/tiers
```

`price_eur` is what the file says. `price_kas` and `price_sompi` are the figures the site quotes
and the amount the signer will send, made at `rate.eur_per_kas` and honoured by the verifier
until `quote_valid_until` (and, for the lowest figure of the window, an hour past whenever it
was shown). If `price_sompi` is null, read `rate.status`: nothing is for sale until it is
`fresh`.

## For developers

- `COVEX_TIER_PRICING_FILE` points the backend at any file; the test suite falls back to the
  committed KAS fixture when it is unset.
- `COVEX_RATE_SOURCE_BASE` points the refresher at a fixture server. It exists ONLY for tests;
  production never sets it, and [.env.example](../.env.example) says so.
- The quote arithmetic is pinned by property tests in `rate.rs` that were watched go red with
  the ceiling flipped to a floor; the quote window is pinned by database-backed tests in
  `payment_verifier.rs` that seed `tier_quotes` and grade real payments against it.
