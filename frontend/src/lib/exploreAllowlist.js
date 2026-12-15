// Explore allowlist (owner rule, covexbot 2026-11-23 v4).
//
// Explore lists only events that went through the normal public Covex flow,
// whoever made them, the test wallet included:
//   1. the covenant was deployed by a Covex deploy writer
//      (classification_source === "deploy-record", see builtOnCovex), and
//   2. it has a signed TERMINAL publish: the list marks the published creator
//      page (has_custom_ui, or custom_ui_source "creator" on a detail row),
//      and the Studio page read on this visit has a saved revision with real
//      content (ui_html, or Puck blocks).
// The page write itself is signature-checked by the backend against the
// covenant owner. A detail row that carries owner_addr must also match
// creator_addr. The full generated_uis owner check runs in GET /covenants.

import { builtOnCovex } from "./covenantOrigin.js";

export function explorePagePublished(rec) {
  if (!rec || typeof rec !== "object" || rec.missing || rec.absent) return false;
  if (!(Number(rec.revision) > 0)) return false;
  const html = String(rec.html || "").trim();
  const blocks = Array.isArray(rec.blocks) ? rec.blocks : [];
  return html.length > 0 || blocks.length > 0;
}

export function exploreOwnerMatches(row) {
  const owner = String(row?.owner_addr || "").trim();
  if (!owner) return true;
  return owner === String(row?.creator_addr || "").trim();
}

export function exploreAllowed(row, rec) {
  if (!row || typeof row !== "object") return false;
  if (!builtOnCovex(row)) return false;
  if (!(row.has_custom_ui === true || row.custom_ui_source === "creator")) return false;
  if (!exploreOwnerMatches(row)) return false;
  return explorePagePublished(rec);
}
