import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { configHasPage, readStudioConfigByAlias, studioConfigIds } from "../studioConfigAlias.js";

const TX = "2b20f536627a7554be076f6bc81705fdfa8e61a4d0e5c708577be6a3e4b5ed22";
const EMPTY = { success: true, config: {}, ui_html: "", revision: 0, content_digest: "" };
const PAGE = { success: true, config: { name: "Keepsake", surface: "puck", puck_data: { content: [{ type: "Heading" }] } }, ui_html: "", revision: 2 };
const EXPLORER = readFileSync(fileURLToPath(new URL("../../pages/Explorer.jsx", import.meta.url)), "utf8");

describe("Explore reads a Studio page under either covenant id form", () => {
  it("lists both forms, the given one first", () => {
    expect(studioConfigIds(TX)).toEqual([TX, `${TX}:0`]);
    expect(studioConfigIds(`${TX}:0`)).toEqual([`${TX}:0`, TX]);
    expect(studioConfigIds("")).toEqual([]);
  });

  it("treats an empty revision 0 read as no page", () => {
    expect(configHasPage(EMPTY)).toBe(false);
    expect(configHasPage(null)).toBe(false);
    expect(configHasPage(PAGE)).toBe(true);
  });

  it("finds a page published under <tx>:0 when the bare id reads empty", async () => {
    const asked = [];
    const d = await readStudioConfigByAlias(TX, async (path) => {
      asked.push(path);
      return path.endsWith(encodeURIComponent(`${TX}:0`)) ? PAGE : EMPTY;
    });
    expect(d.config.name).toBe("Keepsake");
    expect(asked).toEqual([`/terminal-config/${TX}`, `/terminal-config/${encodeURIComponent(`${TX}:0`)}`]);
  });

  // covexbot 2026-11-23 v4 (owner t23u): both forms are asked at once so every
  // card answers in one wave; the first form with a page still wins.
  it("asks both forms at once and keeps the first form that has the page", async () => {
    const asked = [];
    const d = await readStudioConfigByAlias(TX, async (path) => { asked.push(path); return PAGE; });
    expect(d).toBe(PAGE);
    expect(asked).toHaveLength(2);
  });

  it("keeps a failed read distinct from an empty one", async () => {
    expect(await readStudioConfigByAlias(TX, async () => null)).toBeNull();
    expect(await readStudioConfigByAlias(TX, async (p) => (p.includes("%3A0") ? null : EMPTY))).toEqual(EMPTY);
  });

  it("is what the Explore catalog uses, with a fresh session cache key", () => {
    expect(EXPLORER).toContain("readStudioConfigByAlias(id,");
    expect(EXPLORER).not.toContain("cvx.studioCatalog.v4");
  });
});
