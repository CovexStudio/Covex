import { describe, it, expect } from "vitest";
import { artifactFrom, factsBody, saveMine, readMine, listMine, forgetMine, studioPathOf } from "../myCovenants.js";
import { compileFacts } from "../workbench.js";

function mem() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; }
const CID = "a".repeat(64);
const TX = "b".repeat(64);

describe("my covenants", () => {
  it("keeps a browser compiled script as an artifact the next step uses without the server", () => {
    const a = artifactFrom({ success: true, language: "script", contract_name: "Redeem script", script_hex: "51" });
    expect(a.language).toBe("script");
    const f = compileFacts(factsBody(a));
    expect(f.scriptHex).toBe("51");
    expect(f.size).toBe(1);
    expect(f.address.startsWith("kaspa")).toBe(true);
  });
  it("refuses an artifact with no script", () => {
    expect(artifactFrom({ success: true })).toBe(null);
  });
  it("saves, reads and forgets a deployed covenant", () => {
    const s = mem();
    expect(saveMine({ covenant_id: CID, txid: TX, contract: "Box", source: "x" }, s)).toBe(true);
    expect(readMine(CID, s).contract).toBe("Box");
    expect(listMine(s)).toHaveLength(1);
    expect(studioPathOf(readMine(CID, s))).toBe(`/studio/w/${CID}`);
    forgetMine(CID, s);
    expect(listMine(s)).toHaveLength(0);
  });
});
