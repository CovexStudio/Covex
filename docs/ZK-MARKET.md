# ZK Market - architecture and data flow (owner directive 2026-08-13)

ZK Market is an open, non-custodial marketplace for zero-knowledge proofs. A player who
owes a proof (to settle a covenant outcome) chooses between two paths at the moment the
proof is due:

1. **Prove myself (free)** - the client-side proving flow, in the browser.
2. **Send to ZK Market (5 KAS)** - a fixed 5 KAS marketplace fee, locked together with a
   prover bounty inside an escrow covenant. Independent provers compete to generate the
   proof; the first valid proof pays the prover the bounty and unblocks the winner's claim.

Everything stays non-custodial: Covex holds no key, escrows are P2SH covenants, and the
proof itself is the witness the winner claims with.

## Ground truth this design is built on (verified 2026-08-13, HEAD 7c91e7b)

These are the platform facts the feature must respect. Every one was verified against the
running code and the live deployment; none is speculation.

- **On-chain proof verification is gated.** The one redeem kind whose script checks a
  Groth16 proof in consensus is `zk_game_settle` (KIP-16 `OpZkPrecompile`, raw byte 0xa6).
  In the deployed backend it sits behind `KASPA_ZK_PRECOMPILE_ENABLED` AND the
  `zk_ceremony_mainnet_gate`, and prepare-deploy REFUSES it on mainnet. Until the owner
  clears that gate, no mainnet escrow can pay out on a proof by consensus alone.
- **The compile pipeline does not enforce.** `/api/compile` output is declared-logic
  metadata; `OpZkVerify` in DSL source is decorative to the backend parser. An escrow that
  "accepts only a valid proof" cannot be produced by the SilverScript compiler today; it
  must be a deploy-path redeem kind.
- **The client-side prover was removed 2026-08-12.** The circom registry, prover sets and
  in-browser snarkjs flow were deleted (VERIFIED_FULL_ZK is empty everywhere). "Prove
  myself (free)" therefore requires restoring a prover path; the owner's ZK Market
  directive implicitly reverses the 2026-08-12 removal for the circuits ZK Market serves.
- **Game arenas are not in the launch build.** Two-party game surfaces live on a deferred
  branch; `chess_v1` exists as a circuit id and compiler fixtures, not as a live arena.
  The post-game buttons therefore mount on the surfaces that exist: the covenant page
  (`/covenant/:id`) for covenants whose declared resolution is proof-conditioned, and the
  Build page after compiling a proof-declared covenant. When arenas return from the
  deferred branch, the same `ZkMarketHandoff` component drops into their end-of-game
  screen unchanged.
- **Backend deploys are tag-gated.** The box builds main only at `gate-pass/<sha12>` tags
  pushed by the owner's `ops/land.ps1`. New `/api/zkmarket/*` routes reach production on
  the owner's next landing, not from a session push. The frontend ships independently and
  must degrade honestly while the backend routes 404.

## Economics

- Job cost to the player: `bounty + 5 KAS fee`, both locked in the escrow at creation.
- The 5 KAS fee routes per deploy-time config: `fee_to = treasury | pot` (default
  treasury, the same address payment_verifier watches; never a Covex signing key, only a
  payout destination).
- The prover receives the bounty on the first valid proof, and the winner is paid IN THE
  SAME TRANSACTION. This is the core mechanic (owner directive 2026-08-13): the winner
  never signs, never returns, never claims. See "Atomic settlement" below.
- Timeout: if no valid proof arrives by `deadline_daa`, the whole lock (bounty + fee)
  refunds to the player via a relative-timelock branch. No partial burns, no stranded
  funds, no fee kept for a service not rendered.

## Atomic settlement: the winner is paid automatically

The winner does not claim. A valid proof settles everything in ONE transaction that the
prover builds and signs:

```
inputs                                  outputs (pinned by KIP-10 introspection)
  [0] the ORIGIN covenant  ------------>  [0] winner payout    -> winner_spk   (bound at job creation)
  [1] the ZKMarketEscrow   ------------>  [1] prover bounty    -> prover_spk   (bound inside the proof)
                                          [2] marketplace fee  -> fee_to
```

Both inputs carry the same proof-gated branch, so the transaction is valid only if the
Groth16 proof verifies. Each script pins ITS OWN output by script-pubkey and amount with
`OpTxOutputSpk` / `OpTxOutputAmount`, so the prover cannot redirect the winner's money to
themselves: changing output 0 makes the origin covenant's script fail and the whole
transaction is rejected by consensus. The prover pays the network fee and is paid the
bounty, so the incentive to broadcast is theirs.

What each party experiences:
- **Winner**: finishes the game, pays bounty + fee once, and later the funds simply arrive
  in the wallet they already hold. No second signature, no claim button, no deadline to
  watch (beyond the refund timeout, which pays them back if nobody proves).
- **Prover**: submits a proof, signs one transaction, receives the bounty in the same block.

`winner_spk` is bound at job creation from the origin covenant's own outcome data, so the
destination is fixed before any prover sees the job. The UI states this plainly rather than
offering a claim button that does nothing.

## On-chain layer

### ZKMarketEscrow (redeem kind `zk_market_escrow`)

A new RedeemSpec kind in `backend/src/covenant_builder.rs`, composed entirely from
already-proven script pieces (the binary_oracle_select / *_refundable patterns):

```
IF
  <KIP-16 Groth16 verify: vk_hash for job.circuit_id, public inputs bound to
   job.public_inputs || blake2b(prover_payout_spk)>   ; proof path
  <introspection pins the WHOLE settlement: OpTxOutputSpk/Amount assert
   output 0 = winner payout to winner_spk, output 1 = bounty to the prover's
   own address, output 2 = the fee to fee_to>
ELSE
  <deadline_daa OpCheckSequenceVerify> <player_refund_pubkey> OpCheckSig  ; refund path
ENDIF
```

The origin covenant's own proof branch pins output 0 the same way, which is what makes the
winner's payout automatic AND unredirectable: two scripts, one transaction, each guarding
its own output.

Two properties are load-bearing and both are testable against the real script engine:

1. **Open prover set.** The prover's payout address is bound INSIDE the public inputs of
   the proof (last public input = blake2b256 of the prover's payout script pubkey), so
   any prover can claim without being named at deploy, and a valid proof cannot be
   front-run to a different payout address: replacing the output changes the bound hash
   and the proof no longer verifies.
2. **Fee routing by introspection.** KIP-10 `OpTxOutputAmount`/`OpTxOutputSpk` pin output
   0 = bounty to prover, output 1 = 5 KAS to `fee_to`. No signature from anyone else.

GATING (non-negotiable): `zk_market_escrow` inherits BOTH `zk_game_settle` gates
(`KASPA_ZK_PRECOMPILE_ENABLED`, ceremony gate) and is refused on mainnet until the owner
clears it, exactly like every other gated kind. Until then the market runs end to end on
testnet-12, and the mainnet UI states that plainly (the same honest-gating pattern the
deploy tiles used).

### ProverRegistry (optional, phase 2)

A `prover_stake` covenant: a prover locks a stake to a singlesig + rcsv cooldown; the
backend indexes stake size/age as a reputation signal on the prover directory. No
slashing in v1 (slashing needs an arbiter, which reintroduces trust; reputation is
display-only and labeled as such).

### Generators

`frontend/src/lib/zkmarket/escrowSource.js` renders the SilverScript declared-logic
source for a job (Terminal style: `Covenant ZkMarketJob_<id> { ... }` with the
`;; ── Resolution: ZK Proof (<circuit>)` directive and `;; Verifier:` line), used for
display/compile in the Terminal; the ENFORCED artifact is always the redeem kind above,
and every surface labels which is which.

## Backend

New module `backend/src/zkmarket.rs`, routes merged in `main.rs` under `/zkmarket/*`
(served as `/api/zkmarket/*`):

- `POST /zkmarket/jobs` - create a job record from a deployed escrow (deploy first via
  the existing non-custodial p2sh prepare/submit path with kind `zk_market_escrow`; the
  backend verifies the deploy tx on-node before the job row exists, so a job cannot be
  faked without locking funds). Body: `{ network, deploy_tx_id, circuit_id,
  public_inputs_hex[], bounty_sompi, fee_to, deadline_daa, origin_covenant_id }`.
- `GET /zkmarket/jobs?state=open|proved|refunded|all&network=...&limit&offset` - live feed.
- `GET /zkmarket/jobs/:id` - detail incl. escrow state re-read from the node.
- `POST /zkmarket/jobs/:id/proof` - submit `{ proof_hex, public_inputs_hex[],
  prover_payout_addr }`; backend verifies the Groth16 proof against the job's vk
  (ark-groth16, the same verifier crate the settle kind uses) BEFORE serving it to the
  UI, stores it, and marks the job provable. Submission is permissionless.
- `GET /zkmarket/jobs/:id/settlement-plan?prover_addr=...` - assembles the ATOMIC
  settlement: both inputs (origin covenant + escrow) and all three pinned outputs
  (winner, prover, fee), through the existing prepare-spend machinery so the prover's
  wallet signs it non-custodially (the same signCovenantSpend flow /claim uses). One
  signature settles the whole job.
- `GET /zkmarket/provers` - the directory (phase 2: stakes; v1: addresses + solved count).

Storage: two tables (`zkmarket_jobs`, `zkmarket_proofs`) with sqlx migrations + tests
following the house `#[sqlx::test]` pattern. Indexing: the crawler already indexes the
escrow deploys as covenants; `zkmarket.rs` decorates them (category 'ZK Market') so they
render in the Explorer with the classification chip, and the job feed is the market's own
view. Rate limiting: both POST routes join the per-IP throttle path set.

## Frontend

- Nav: `Explore | Build | ZK Market | Pricing | Learn` (desktop + mobile drawer), same
  NL / NL_MOBILE classes, active underline and spacing as the existing links.
- `/zk-market` - the market page: live open-jobs feed (poll + WS like the explorer), job
  cards (circuit, bounty, fee, deadline countdown, origin covenant link, honest
  enforcement chip), filters (open / proved / mine), and the prover dashboard tab
  (jobs I can prove, jobs I proved, one-click claim via wallet).
- `/zk-market/job/:id` - job detail: full public inputs, vk hash, escrow address +
  live balance, proof submission panel (upload/paste proof or run the prover in-browser
  when the circuit has a restored prover), claim panel for the winner.
- `ZkMarketHandoff` component - the two buttons ("Prove Myself (Free)" /
  "Send to ZK Market (5 KAS)") + the job-creation modal (auto-populated from the
  covenant's public state). Mounted on the covenant page's proof-due panel and the
  Build page's compile-output panel; drops into arena end screens when arenas return.
- Mobile-first: single-column feeds, 44px targets, progress states for deploy -> open ->
  proof submitted -> claimable -> settled/refunded.
- Honesty: every job card carries the enforcement chip for its network reality
  (testnet-12: on-chain proof settlement; mainnet: "gated until the launch checklist
  clears on-chain proof settlement", with the deploy button disabled exactly like the
  old gated tiles).

## Rollout order

1. Frontend + generators + nav ship immediately (degrade honestly while `/api/zkmarket/*`
   404s: the page renders the explainer + "market opens with the next backend landing").
2. Backend module + migrations + tests land on main; production picks them up at the
   owner's next gate-pass landing.
3. `zk_market_escrow` redeem kind + script-engine tests; testnet-12 end-to-end.
4. Owner decisions that unlock mainnet: restore the prover/circuit registry for the
   circuits ZK Market serves (reverses 2026-08-12), run the KIP-16 ceremony gate
   checklist, clear the kind for mainnet.

## Gauntlet exit criteria

A non-technical player can, on mobile: finish a proof-owing covenant, tap "Send to
ZK Market (5 KAS)", sign one wallet popup, and then do NOTHING: when a prover proves the
job, the winnings arrive in their wallet automatically, in the prover's own settlement
transaction. A prover can discover the job, submit a valid proof, sign one transaction,
and receive the bounty in the same block.
On mainnet, every step of that journey that is consensus-gated says so in plain words
instead of offering a dead button.
