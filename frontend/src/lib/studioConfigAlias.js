import { exploreMainnet, explorePageKey } from './explorePageKey.js';
// A Studio page is saved under the exact outpoint id the creator published from
// (<tx>:0 for current Studio), while older pages sit under the bare tx id. The
// config read does not alias the two, so Explore asks for both before it calls a
// page absent. Without this a freshly published page read back empty and the card
// fell back to the script type name, which Explore hides as a generic title.

export function configHasPage(d) {
  if (!d || typeof d !== "object") return false;
  if (Number(d.revision) > 0) return true;
  const cfg = d.config && typeof d.config === "object" ? d.config : {};
  if (String(d.ui_html || "").trim()) return true;
  return Object.keys(cfg).length > 0;
}

// A legacy record can prove a bare storage key for a particular output.
// Conflicting records leave only the fully qualified spellings eligible.
export function studioConfigAliases(rows) {
  const aliases = new Map();
  for (const row of rows || []) {
    if (!exploreMainnet(row?.network) || row?.outpoint_index === undefined) continue;
    const point = explorePageKey(row.tx_id, row.outpoint_index);
    if (!point || point.explicit) continue;
    const prior = aliases.get(point.hash);
    aliases.set(point.hash, prior === undefined || prior === point.key ? point.key : null);
  }
  return aliases;
}

export function studioConfigIds(id, aliases) {
  const raw = String(id || "").trim();
  if (!raw) return [];
  // The zero spelling is the only implicit alias. A page at another
  // output must never inherit HTML or revision data from that alias.
  const point = explorePageKey(raw);
  if (raw.includes(":") && !point) return [];
  if (point && point.key !== point.hash) {
    return aliases?.get(point.hash) === point.key ? [point.key, point.hash] : [point.key];
  }
  const bare = point?.hash || raw;
  const zero = `${bare}:0`;
  // Ask for the form the row carries first, then its alias.
  if (aliases?.has(bare) && aliases.get(bare) !== bare) return [zero];
  return point?.explicit ? [zero, bare] : [bare, zero];
}

// Both forms are asked at the same time ( 2026-11-23 v4, every
// card loads at once), and the answer is chosen in the same order as before: the
// first form with a page, else the first form that answered at all.
export async function readStudioConfigByAlias(id, fetchJson, aliases) {
  const keys = studioConfigIds(id, aliases);
  const answers = await Promise.all(keys.map((key) => fetchJson(`/terminal-config/${encodeURIComponent(key)}`)));
  const page = answers.find((d) => configHasPage(d));
  if (page) return page;
  return answers.find((d) => d) || null;
}
