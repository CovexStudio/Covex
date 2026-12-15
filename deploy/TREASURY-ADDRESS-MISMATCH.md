# RUNBOOK: the treasury address gate fired

You are here because one of these went red:

| what fired | where | what it compared |
| --- | --- | --- |
| `FATAL: TREASURY ADDRESS DISAGREEMENT` and the service refused to start | the box, at boot | the treasury the payment verifier was about to monitor (`COVENANT_TREASURY_ADDRESS`, or the built-in default) against the address this build displays to customers |
| `FAIL: TREASURY ADDRESS DISAGREEMENT` | CI, `scripts/check-treasury-address-agreement.sh` | `frontend/src/config/mainnet-treasury.address` against `backend/src/mainnet_treasury.address` |
| `backend_treasury_equals_the_address_the_storefront_displays` failed | `cargo test --release` | the same two committed files |
| `src/config/__tests__/treasury.test.js` failed | `npm test` | the same two committed files |
| `CANNOT VERIFY: ...` from any of the above | anywhere | nothing, and that is why it failed: it could not find one of the two sides, so it refused to report success |

## RESOLUTION (2026-08-06): the treasury is a new, dedicated wallet

The owner decision this runbook was written to wait for has been made. **Neither address involved in
the incident is the treasury any more.**

| | address | status |
| --- | --- | --- |
| the treasury, from 2026-08-06 | `kaspa:qpclk9jdt007p7u502tf665p4whqswj9vaglu7t7g9t28n9qyqt65m9kmzlvx` | **authoritative.** Both committed address files hold it. |
| what the site displayed during the incident | `kaspa:qr6vs4wy4m3za6mzchj05x3902qrtklkyn8s0u8g2gv6mrctzdzx7pnhqxka2` | retired as the treasury. **Still holds 745.52 KAS, and that is NOT resolved - see below.** |
| what the verifier monitored during the incident | `kaspa:qrc3hfvy38dw9228za3y78hfffqfqmrnc7gc54exadmyl6d2hwrcz6e3spgde` | **permanently disqualified.** |

Why a third address rather than either of the two:

- The address the verifier had been monitoring turned out to be a **testing wallet whose seed
  phrase sits in a plaintext file**. Anyone who has ever had read access to that file can spend
  from it. A wallet in that state cannot hold customer money under any circumstances. It is
  disqualified permanently, not merely "not chosen": do not reinstate it as the treasury, do not
  set `COVENANT_TREASURY_ADDRESS` to it, and do not send it funds.
- The displayed address was not promoted either. The treasury is now a wallet **generated for this
  purpose alone**. Its mnemonic was generated and backed up by the owner, and it was confirmed to
  be a valid 24-word phrase deriving exactly the address above at `m/44'/111111'/0'/0/0`, distinct
  from every other known wallet, and empty and unused (0 KAS, 0 transactions) at the moment of the
  switch. Starting from a fresh, purpose-generated, never-shared key is what makes the custody
  story clean from here on.

The mnemonic is not in this repository, has never been in it, and must never be put in it. Only the
address, which is public, appears here.

This change followed the "If a different address is authoritative" procedure below: both committed
address files moved together in one commit. **The repository half is done; the box half is not.**
A backend built from this commit will refuse to boot while `COVENANT_TREASURY_ADDRESS` in the
service environment is still pinned to an older address - that is the boot assertion working, not a
regression. Update the override and deploy both sides in the same maintenance window, then confirm
with the startup log and one small real payment.

### STILL OPEN: the 745.52 KAS at the old storefront address

**Switching the treasury does not recover, move, or credit that money. Nothing in this change should
be read as having closed that question.**

The address the site displayed during the incident received **745.52 KAS across 58 transactions**.
Those are real inbound customer payments. Changing the treasury only decides where *future* payments
are sent and watched. All of this remains open and is owner work:

1. **Custody of that address.** Whether the owner can sign for it, and from which backup. Recognising
   the string is not control; only a signature or a spend proves it.
2. **The 58 payers.** They paid an address the verifier never watched, so no tier was ever credited
   for any of those payments. Who they are, what they are owed, and how they are made whole is a
   decision this repository cannot answer. The transaction list of that address is the evidence.
3. **The balance itself.** Whether it is swept to the new treasury, and how, is a separate operation
   with its own risks. It has not been done.

Do not treat any of the three as settled by pointing at this commit.

## What this actually means

Covex has exactly two facts about one address:

1. **What the site shows a paying customer.** The pricing page, the tier payment QR in the terminal
   and the treasury page all render it.
2. **What the payment verifier monitors.** `backend/src/payment_verifier.rs` polls the UTXOs of one
   address and credits a tier only from payments that land there, matched to the payer address.

If those two are not the same address, customers pay and nothing credits them. There is no error
anywhere: the site works, the service is healthy, the payment leaves the customer's wallet and
confirms on chain, and it lands somewhere the backend never looks.

That is not hypothetical. It is what this repository shipped until 2026-08-05. Observed that day:

- the address the site displayed held **745.52 KAS across 58 transactions**;
- the address the live service reported monitoring at startup held **0 KAS, 0 transactions**;
- `app.payments` had **one** row.

The gate exists so that state can never be reached quietly again. It fails closed, on purpose: an
outage is recoverable, and a money path that silently disagrees with its own storefront is not.

## What you must NOT do

- **Do not edit whichever file is easier to change.** Making the two strings equal makes the gate
  green. It does not make the money reachable. If you point the site at the address the backend
  happened to be watching, you have redirected customer payments to a wallet on the strength of a
  guess about who holds the key.
- **Do not set `COVENANT_TREASURY_ADDRESS` to whatever silences the message.** On mainnet the
  override must agree with the displayed address. There is deliberately no acknowledgement flag,
  no `--force`, and no allowance for "just for now". Testnet is unaffected and unrestricted.
- **Do not treat this as a code review comment.** No amount of reading the diff tells you which
  address the owner can spend from.

## The decision this actually needs

**Which address is authoritative is an owner decision about funds.** It cannot be delegated to
whoever is fixing the build, because it turns on facts that are not in the repository:

1. **Which address can the owner actually sign for?** An address nobody holds the seed for is not a
   treasury; it is a hole. Confirm control by producing a signature or a spend from the wallet that
   holds it, not by recognising the string.
2. **Where is the money now?** Check both addresses on a Kaspa explorer before deciding. Funds that
   have already arrived at an address only move if someone can sign for it.
3. **Do already-paid customers get credited?** Payments made to an address the verifier never
   watched were never credited to a tier. Deciding whether and how to credit them retroactively is
   a separate owner decision; the tx list of the receiving address is the evidence.

Nothing in this repository can answer any of those three. Escalate and wait.

## After the owner decides

### If the address the site already displays is authoritative

Nothing in the repository changes. The box is what is wrong.

1. Correct `COVENANT_TREASURY_ADDRESS` in the service environment (the `covex-backend` systemd
   drop-in) so it equals the displayed address, or remove the override entirely and let the
   built-in value stand.
2. Restart the service. It now boots; before, it refused.
3. Read the startup log and confirm both lines agree:
   `Treasury: kaspa:...` and `Payment Verifier v2 started -- monitoring treasury: kaspa:...`.
4. Send one small real payment and confirm it appears in `app.payments`. A green boot proves the
   two strings match; only a payment proves the verifier can see money.

### If a different address is authoritative

This is a repository change, and both committed files move together in ONE commit:

1. `frontend/src/config/mainnet-treasury.address`
2. `backend/src/mainnet_treasury.address`

They are one line each and must stay byte-identical. Nothing else holds the address: the frontend
embeds its file at build time (`frontend/src/config/treasury.js`), and the backend embeds its file
at compile time (`dev_wallets::TREASURY_ADDRESS_MAINNET`). Then:

3. Let CI run. `scripts/check-treasury-address-agreement.sh` must pass; if it does not, the two
   files are not equal and the change is half-done.
4. Deploy the frontend AND ship a backend binary built from that commit
   (`deploy/ship-backend.sh`). Until both are deployed, one side is still on the old address. The
   backend built from the new commit will refuse to boot against an environment override still
   pinned to the old address, which is the gate doing its job: update the override in the same
   maintenance window.
5. Confirm with the startup log and a small real payment, as above.

## Why the gate is shaped this way

- Two committed address files rather than one shared file: the two build contexts are physically
  disjoint. The frontend is deployed by uploading `frontend/` alone, and the backend image copies
  `backend/` alone, so no single file is visible to both builds. Each side therefore embeds a file
  it can actually see, and CI is what makes the two files one fact.
- Neither side holds the address as a literal any more, so there is exactly one place per side to
  change and exactly one seam to check.
- `scripts/check-treasury-address-agreement.selftest.sh` feeds the gate broken trees (address file
  deleted, renamed, emptied, replaced by a placeholder, constant pasted back as a literal, boot
  assertion unwired or no longer exiting) and demands each one goes red, because a check that greps
  for a string it cannot find and reports success is how this failure survives.
