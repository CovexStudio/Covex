# Finding an event after its deadline

Explore starts with Active. Choose [Ended](https://covex.studio/explore#events?view=ended) for events past a verified closing score and events already in settlement. Search and saved listings work in either view. Each view retains the placement and ranking order. Fully spent events leave discovery under the same rules as before.

**Awaiting closure** means the chain has reached the score for a closing transaction. An event can still accept entries until its contract changes phase. **Awaiting result**, **Result proposed** and **Awaiting reveal** identify different steps before settlement. **Payout phase** and **Refund phase** describe the event as a whole. Open the event to check its rules, required proof and remaining outputs. A prize can already have been paid while receipt outputs are still outstanding.

## Implementation and verification

The directory reads the existing project snapshot and mainnet status. The reviewed source hashes, state sizes and constructor positions are in [listingSchedule.js](../frontend/src/lib/listingSchedule.js). The initial revisions cover PriceEvent, Raffle, SnakePot and KDPool. A new revision needs its own review. The title, placement expiry and the date of a price observation cannot establish an on-chain closing score.

Active also retains listings without a recognized schedule. When a known schedule cannot be checked, the listing stays discoverable with **Status unavailable**. The filter neither modifies the project nor authorizes settlement.

Run the unit tests from the frontend directory with `npm test -- src/lib/listingSchedule.test.js`. After building the site, run `node scripts/check-ended.mjs` with the Playwright browsers installed. The browser test uses isolated events and checks the boundary, placement, navigation, saved state and search.
