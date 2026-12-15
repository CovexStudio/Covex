import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The sheets sit in a portal outside .cs-site, so they need their own button look.
const css = readFileSync(join(__dirname, "..", "projectSite.css"), "utf8");

describe("sheet buttons", () => {
  it("style the primary and ghost buttons of a sheet", () => {
    expect(css).toMatch(/\.ps-sheet-actions \.cs-btn \{[^}]*background: #49eacb/);
    expect(css).toMatch(/\.ps-sheet-actions \.cs-btn\.cs-btn-ghost \{[^}]*background: transparent/);
  });
});
