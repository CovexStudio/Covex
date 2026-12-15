// Owner t60u: Explore pages by infinite scroll. Behaviour in a browser is checked by
// the Playwright pass; this pins the markup states and the observer contract.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import AutoLoadSentinel, { STALL_PAGES, StalledRow, stallStep } from "../AutoLoadSentinel.jsx";

const SRC = readFileSync(new URL("../AutoLoadSentinel.jsx", import.meta.url), "utf8");

describe("AutoLoadSentinel (owner t60u)", () => {
  it("observes about 800px ahead and asks again while still near after a page", () => {
    expect(SRC).toContain("const MARGIN = 800;");
    expect(SRC).toContain("rootMargin: `${MARGIN}px 0px`");
    expect(SRC).toMatch(/if \(!canObserve \|\| !hasMore \|\| loading \|\| paused\) return undefined;[\s\S]*near\(ref\.current\)/);
  });
  it("shows a spinner row while loading, never a total", () => {
    const html = renderToStaticMarkup(<AutoLoadSentinel hasMore loading onLoad={() => {}} />);
    expect(html).toContain("aria-busy=\"true\"");
    expect(html).toContain("min-h-16");
    expect(html).not.toMatch(/Load more|total/);
  });
  it("ends quietly", () => {
    expect(renderToStaticMarkup(<AutoLoadSentinel hasMore={false} loading={false} onLoad={() => {}} />)).toBe("");
    expect(renderToStaticMarkup(<AutoLoadSentinel hasMore={false} loading={false} onLoad={() => {}} doneText="End of list" />)).toContain("End of list");
  });
  it("is a focusable Show more link when IntersectionObserver is missing", () => {
    const html = renderToStaticMarkup(<AutoLoadSentinel hasMore loading={false} onLoad={() => {}} />);
    expect(html).toContain("href=\"#more\"");
    expect(html).toContain(">Show more</a>");
    expect(html).toContain("min-h-11");
  });
});

describe("AutoLoadSentinel stall stop", () => {
  it("pauses after three pages in a row that add no visible card", () => {
    let s = { empty: 0, paused: false };
    s = stallStep(s.empty, 1, 1); expect(s).toEqual({ empty: 1, paused: false });
    s = stallStep(s.empty, 1, 1); expect(s).toEqual({ empty: 2, paused: false });
    s = stallStep(s.empty, 1, 2); expect(s).toEqual({ empty: 0, paused: false });
    s = stallStep(s.empty, 2, 2); s = stallStep(s.empty, 2, 2); s = stallStep(s.empty, 2, 2);
    expect(s).toEqual({ empty: 3, paused: true });
    expect(STALL_PAGES).toBe(3);
  });
  it("shows a quiet line and a Keep searching button that resumes", () => {
    const html = renderToStaticMarkup(<StalledRow onResume={() => {}} />);
    expect(html).toContain("No more covenants to show in this view");
    expect(html).toMatch(/<button type="button"[^>]*min-h-11[^>]*data-keep-searching="1">Keep searching<\/button>/);
    expect(SRC).toContain("empty.current = 0; pending.current = false; setPaused(false); fire.current();");
  });
  it("keeps one request at a time and stops observing while paused", () => {
    expect(SRC).toContain("if (loading || pending.current) return;");
    expect(SRC).toContain("if (!canObserve || !hasMore || paused || !ref.current) return undefined;");
  });
});
