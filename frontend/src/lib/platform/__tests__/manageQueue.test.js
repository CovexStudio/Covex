// R4: /studio/manage queue, dates and list state.
import { describe, it, expect } from "vitest";
import { makeQueue, utcDate, listState } from "../manageHelpers.js";

describe("manage queue", () => {
  it("runs at most the limit at once", async () => {
    const q = makeQueue(2, { sleep: async () => {} });
    let now = 0; let peak = 0;
    const job = () => q(async () => { now += 1; peak = Math.max(peak, now); await new Promise((r) => setTimeout(r, 5)); now -= 1; return 1; });
    const out = await Promise.all(Array.from({ length: 7 }, job));
    expect(out).toHaveLength(7);
    expect(peak).toBe(2);
  });
  it("tries a 429 again and gives up on other errors", async () => {
    const q = makeQueue(1, { sleep: async () => {} });
    let n = 0;
    const v = await q(async () => { n += 1; if (n < 3) { const e = new Error("busy"); e.status = 429; throw e; } return "ok"; });
    expect(v).toBe("ok"); expect(n).toBe(3);
    let m = 0;
    await expect(q(async () => { m += 1; const e = new Error("gone"); e.status = 404; throw e; })).rejects.toThrow("gone");
    expect(m).toBe(1);
  });
});

describe("manage labels", () => {
  it("prints the publish date in UTC", () => {
    expect(utcDate(1796774571)).toMatch(/^\d{1,2} [A-Z][a-z]{2} 2026, \d{2}:\d{2} UTC$/);
    expect(utcDate(0)).toBe("");
  });
  it("names the list state", () => {
    expect(listState({ hidden: false, listed_now: true })).toBe("Listed");
    expect(listState({ hidden: true, listed_now: true })).toBe("Listed");
    expect(listState({ hidden: false, listed_now: false })).toBe("Not on the list yet");
    expect(listState({ hidden: false, listed_now: false, creator_hidden_now: true })).toBe("Off Explore, taken off by you");
    expect(listState({ listed_now: true }, false)).toBe("Not on Explore, no coin holds KAS");
    expect(listState({ listed_now: true }, true)).toBe("Listed");
    expect(listState({ listed_now: true }, null)).toBe("Listed");
  });
});
