import { describe, expect, it } from "vitest";
import { stripComments } from "../stripComments.js";
describe("stripComments", () => {
  it("drops line and block comments and keeps the code", () => {
    const src = "pragma silverscript ^0.1.0;\n\n// head\n// more\ncontract A(int x) { // tail\n    /* block\n       two */\n    entry go() { require(x > 0); }\n}\n";
    expect(stripComments(src)).toBe("pragma silverscript ^0.1.0;\n\ncontract A(int x) {\n    entry go() { require(x > 0); }\n}\n");
  });
  it("keeps slashes inside strings", () => {
    expect(stripComments("let u = \"a//b\";\n")).toBe("let u = \"a//b\";\n");
  });
});
