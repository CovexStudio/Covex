// covexbot 2026-11-23 v4: Explore first glance, terms notice, Build refused line,
// coin movers under designed pages, Studio Tools without the repeated block list.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { buildProgressState } from "../components/BuildProgress.jsx";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("Build progress shows a refused compile", () => {
  const source = "pragma silverscript ^0.1.0;\ncontract X() { entry a() { require(false); } }";
  it("reads the editor error as refused while the source is unchanged", () => {
    const s = buildProgressState({ source, compiled: { result: null, error: "line 2: bad", compiledFor: source } });
    expect(s.line).toBe("The compile failed. The line and reason are under the editor.");
    expect(s.attention).toBe(true);
  });
  it("goes back to the written line once the source changes", () => {
    const s = buildProgressState({ source: source + " ", compiled: { result: null, error: "line 2: bad", compiledFor: source } });
    expect(s.line).toBe("Source entered. Compile it.");
  });
  it("the editor hands the error to the page", () => {
    expect(read("../components/SilverTerminal.jsx")).toContain("error: state.loading ? null : (state.error || null),");
  });
});

describe("Explore first glance", () => {
  const ex = read("../pages/Explorer.jsx");
  it("has no totals in the hero and puts four covers in a row at desktop", () => {
    expect(ex).not.toContain("<HeroStats");
    const hero = ex.slice(ex.indexOf("covex-first-screen relative"), ex.indexOf("id=\"explorer-results\""));
    expect(hero.length).toBeGreaterThan(500);
    expect(hero).not.toContain("Locked now");
    expect(hero).not.toContain("Funded locks");
    expect(ex).toContain("xl:grid-cols-4 explorer-live-sites");
    expect(ex).toContain("covex-hook-title");
  });
  it("the Kaspa mark eats only fiat, drawn as vectors (owner t38u)", () => {
    const eater = read("../components/KaspaDagEater.jsx");
    expect(eater).not.toContain("TX_EVERY");
    expect(eater).not.toContain("kaspa-tx-lit");
    expect(eater).not.toContain('src="/kaspa-disc.png"');
    expect(eater).not.toContain('src="/kaspa-k.png"');
    expect(eater).toContain("radialGradient");
    expect(eater).toContain('viewBox="0 0 259 258"');
    for (const g of ["'$'", "'€'", "'£'", "'¥'"]) expect(eater).toContain("glyph: " + g);
  });
  it("the DAG drift is off for reduced motion and touch", () => {
    const dag = read("../components/DagBackground.jsx");
    expect(dag).toContain("(prefers-reduced-motion: reduce)");
    expect(dag).toContain("(hover: hover) and (pointer: fine)");
    expect(dag).toContain("--dag-px");
  });
});

describe("Terms notice is one quiet line", () => {
  it("has no slab background and keeps the terms copy", () => {
    const app = read("../App.jsx");
    const at = app.indexOf("function WelcomeNotice(");
    const notice = app.slice(at, app.indexOf("function ShellOrWelcome(", at));
    expect(notice).not.toContain("bg-[#0c0e14]");
    expect(notice).not.toContain("rounded-xl border");
    expect(notice).toContain("welcome-notice-dismiss");
    expect(notice).toContain("Risk Disclosure");
    const css = read("../index.css");
    expect(css).toContain("background: transparent !important;");
  });
});

describe("Who can move these coins on designed pages", () => {
  it("sits under the designed site, still outside any fold", () => {
    const page = read("../pages/CovenantInteractive.jsx");
    expect(page).toContain("{covenant && !hasCustomSurface ? (");
    const surfaceAt = page.indexOf("{fullBleedCreatorSurface}");
    const belowAt = page.indexOf("data-coin-movers-below=\"1\"");
    expect(belowAt).toBeGreaterThan(surfaceAt);
    expect(belowAt).toBeLessThan(page.indexOf("id={hasCustomSurface ? \x27covenant-details-panel\x27"));
  });
});

describe("Studio Tools are not listed twice", () => {
  it("the block list hides rows the Tools chips already place until a search", () => {
    const studio = read("../pages/CovenantStudio.jsx");
    expect(studio).toContain("(!t && toolLabels.has(text.trim()))");
    expect(studio).toContain("STUDIO_TOOL_ROWS");
  });
});

describe("Explore cards load together and fresh (owner t23u)", () => {
  const ex = read("../pages/Explorer.jsx");
  it("waits for every card read, then renders the grid at once", () => {
    expect(ex).toContain("const cardsAnswered = !loading && !!studioCatalog.settled && placementReady && !templatesLoading && !exploreEvents.loading && !creatorEvents.loading;");
    expect(ex).toContain("|| (!showSpentHistory && !error && !noRows && !cardsShown);");
    expect(ex).toContain("const CARDS_READY_CAP_MS = 8000;");
    expect(ex).not.toContain("prefersReduced={prefersReduced}");
  });
  it("reads Studio pages in one parallel wave with no storage", () => {
    expect(ex).toContain("await Promise.all(need.map(async (id) => {");
    expect(ex).not.toContain("sessionStorage");
    expect(read("../lib/studioConfigAlias.js")).toContain("await Promise.all(keys.map(");
  });
  it("API reads skip the browser cache and the service worker", () => {
    expect(read("../lib/edgeReadPace.js")).toContain("const init = { cache: 'no-store', ...(rawInit || {}) };");
    expect(read("../lib/kaspaPublicApi.js")).toContain("cache: 'no-store'");
    const sw = read("../../public/sw.js");
    expect(sw).toContain("if (url.pathname.startsWith('/api/')) return;");
  });
});
