import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { exploreAllowed, explorePagePublished } from "../exploreAllowlist.js";

const TEST_WALLET = "kaspa:qrmft2yka0q9h2ajvf3u9q4mhrtjds89gx86wu5c6uyhwv29uh9wkx3aekhwm";
const row = (over = {}) => ({ tx_id: "a".repeat(64), classification_source: "deploy-record", has_custom_ui: true, creator_addr: TEST_WALLET, ...over });
const page = (over = {}) => ({ revision: 3, html: "", blocks: [{ type: "CoinCover" }], ...over });

describe("Explore allowlist (owner rule)", () => {
  it("keeps a Covex-deployed event with a signed published page, test wallet included", () => {
    expect(exploreAllowed(row(), page())).toBe(true);
    expect(exploreAllowed(row({ has_custom_ui: false, custom_ui_source: "creator" }), page({ blocks: [], html: "<main>x</main>" }))).toBe(true);
  });
  it("blocks a covenant found on chain", () => {
    expect(exploreAllowed(row({ classification_source: "structural" }), page())).toBe(false);
  });
  it("blocks a covenant without a published creator page", () => {
    expect(exploreAllowed(row({ has_custom_ui: false }), page())).toBe(false);
  });
  it("blocks an unsaved or empty page", () => {
    expect(explorePagePublished(page({ revision: 0 }))).toBe(false);
    expect(explorePagePublished(page({ blocks: [], html: "  " }))).toBe(false);
    expect(explorePagePublished({ missing: true })).toBe(false);
    expect(exploreAllowed(row(), null)).toBe(false);
  });
  it("blocks a row whose recorded owner is not the creator", () => {
    expect(exploreAllowed(row({ owner_addr: "kaspa:qother" }), page())).toBe(false);
    expect(exploreAllowed(row({ owner_addr: TEST_WALLET }), page())).toBe(true);
  });
  it("is applied to the grid and to search on Explore", () => {
    const ex = readFileSync(new URL("../../pages/Explorer.jsx", import.meta.url), "utf8");
    expect(ex).toContain("if (!exploreAllowed(item.covenant, studioCatalog?.[bareTx(item.covenant?.tx_id)])) return false;");
    expect(ex).toContain("searchResultGroups(allowedSearchCovenants)");
    expect(ex).toContain("revision: Number(d.revision) || 0,");
  });
});
