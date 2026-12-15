import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ctorParams, ctorArg } from "../../lib/platform/workbench.js";

const pub = readFileSync(join(process.cwd(), "src/pages/StudioPublish.jsx"), "utf8");
const ide = readFileSync(join(process.cwd(), "src/pages/studio-ide/StudioIDE.jsx"), "utf8");

describe("more contracts in one event", () => {
  it("the classic form adds a contract from source in both modes", () => {
    expect((pub.match(/<AddContract onAdd=\{addContract\}/g) || []).length).toBe(2);
    expect(pub).toContain("addContract = async");
  });
  it("reads constructor values from source", () => {
    const p = ctorParams("contract KasparovGame(byte[32] a, int b, pubkey k) { }");
    expect(p.contract).toBe("KasparovGame");
    expect(p.params.map((x) => x.name)).toEqual(["a", "b", "k"]);
    expect(ctorArg(p.params[1], "3").value).toBe(3);
    expect(() => ctorArg(p.params[0], "ab")).toThrow(/32 bytes/);
  });
  it("never renders a type object as a React child", () => {
    expect(ide).not.toMatch(/\{f\.type\}/);
    expect(ide).toContain("fixed_bytes");
    expect(ide).toContain("typeText(f.type)");
  });
  it("the Deploy panel always shows the section that adds contracts", () => {
    expect(ide).toContain("More contracts in this event");
    expect(ide).not.toMatch(/\{others\.length \|\| extra\.length \? \(\s*<div className="ide-stack" data-testid="ide-add-contracts"/);
  });
});
