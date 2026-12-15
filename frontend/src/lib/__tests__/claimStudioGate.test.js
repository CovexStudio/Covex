// R4-G2 / t29u: /claim opens Studio only for a funded covenant or one the wallet created.
import { describe, expect, it } from "vitest";
import { claimStudioAllowed } from "../claimStudioGate.js";

const tx = "ab".repeat(32);
const answer = (covenant) => async () => ({ ok: true, json: async () => ({ covenant }) });

describe("claim Open in Studio gate", () => {
  it("refuses a paste with no funding id", async () => {
    expect((await claimStudioAllowed("", "", answer(null))).ok).toBe(false);
  });
  it("refuses a covenant that is not indexed, not funded and not the wallet\x27s", async () => {
    expect((await claimStudioAllowed(tx, "", answer(null))).ok).toBe(false);
    expect((await claimStudioAllowed(tx, "kaspa:me", answer({ funding_state: "spent", creator_address: "kaspa:other" }))).ok).toBe(false);
  });
  it("allows a funded covenant, or one the connected wallet created", async () => {
    expect((await claimStudioAllowed(tx, "", answer({ funding_state: "funded" }))).ok).toBe(true);
    expect((await claimStudioAllowed(tx, "kaspa:me", answer({ funding_state: "spent", creator_address: "kaspa:me" }))).ok).toBe(true);
  });
  it("stays closed when the read fails", async () => {
    expect((await claimStudioAllowed(tx, "", async () => { throw new Error("x"); })).ok).toBe(false);
  });
});
