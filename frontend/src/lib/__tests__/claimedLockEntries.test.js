import { beforeEach, describe, expect, it } from "vitest";
import { canvasLockRows } from "../studioCanvas.js";
import { claimScriptId } from "../claimSite.js";
import { BUILD_COMPILE_KEY } from "../studioEntries.js";

function store() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() };
}

// L1-G1: a lock claimed with no entries takes them from the Build compile of the same redeem.
describe("claimed lock entries", () => {
  const redeem = "20" + "11".repeat(32) + "ac";
  const funding = "7b".repeat(32);
  beforeEach(() => {
    globalThis.localStorage = store();
    globalThis.sessionStorage = store();
    localStorage.setItem("covex.claimSite." + funding, JSON.stringify({ schema: "covex.claim-site.v1", tx: funding, idKind: "lock", origin: "claim", name: "", redeemHex: redeem, address: "", locks: [], entries: [], savedAt: Date.now() }));
  });

  it("uses the compile entries when the redeem matches", () => {
    sessionStorage.setItem(BUILD_COMPILE_KEY, JSON.stringify({ source: "contract Pay(pubkey owner) {\n entry withdraw(sig s) { require(checkSig(s, owner)); }\n}", redeemHex: redeem, entries: [{ name: "withdraw", args: [{ name: "s", type: "sig" }] }], savedAt: Date.now() }));
    const [row] = canvasLockRows([funding]);
    expect(row.entries.map((e) => e.name)).toEqual(["withdraw"]);
    expect(row.script_hash).toBe(claimScriptId(redeem));
  });

  it("does not borrow entries from a different redeem", () => {
    sessionStorage.setItem(BUILD_COMPILE_KEY, JSON.stringify({ source: "", redeemHex: "51", entries: [{ name: "other", args: [] }], savedAt: Date.now() }));
    const [row] = canvasLockRows([funding]);
    expect(row.entries).toEqual([]);
  });
});
