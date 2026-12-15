import { describe, it, expect } from "vitest";
import { massSafeLeave, kip9StorageMass, vaultTakeBody, VAULT_NET_FEE_SOMPI } from "../GamePlay.jsx";
// grokbot3 (owner 13:08): the 99.9% withdraw is capped so the node never refuses it at check.
describe("creator vault withdraw cap", () => {
  it("matches the backend on the live dead switch vault (0.10188 KAS -> leave 2743643)", () => {
    expect(massSafeLeave([10188000], 10188)).toBe(2743643);
    expect(massSafeLeave([40200000], 40200)).toBe(2236787);
  });
  it("keeps the asked leave on a large vault and passes the mass limit", () => {
    const ins = [5e9, 3e9];
    expect(massSafeLeave(ins, 8e6)).toBe(8e6);
    const l = massSafeLeave([60000000], 60000);
    expect(kip9StorageMass([60000000], [l, 60000000 - VAULT_NET_FEE_SOMPI - l])).toBeLessThanOrEqual(450000);
  });
  it("refuses a vault too small to split and sends a safe leave in the body", () => {
    expect(massSafeLeave([4000000], 4000)).toBe(null);
    const b = vaultTakeBody({ vault_hash_hex: "aa" }, [{ tx_id: "t", index: 0, value_sompi: 10188000 }], { takeSompi: 10188000 - 10188 });
    expect(b.leave_sompi).toBe(2743643);
  });
});
