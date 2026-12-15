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

export function studioConfigIds(id) {
  const raw = String(id || "").trim();
  if (!raw) return [];
  const bare = raw.split(":")[0];
  const zero = `${bare}:0`;
  // Ask for the form the row carries first, then its alias.
  return raw === zero ? [zero, bare] : raw === bare ? [bare, zero] : [raw, bare];
}

// Both forms are asked at the same time (covexbot 2026-11-23 v4, owner t23u: every
// card loads at once), and the answer is chosen in the same order as before: the
// first form with a page, else the first form that answered at all.
export async function readStudioConfigByAlias(id, fetchJson) {
  const keys = studioConfigIds(id);
  const answers = await Promise.all(keys.map((key) => fetchJson(`/terminal-config/${encodeURIComponent(key)}`)));
  const page = answers.find((d) => configHasPage(d));
  if (page) return page;
  return answers.find((d) => d) || null;
}
