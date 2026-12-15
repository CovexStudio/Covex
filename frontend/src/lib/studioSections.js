// Studio sections. The list is empty. A section was a group of finished blocks,
// which is a template. The tools in studioTools.jsx add one block at a time.

export function sectionFitsLock(section, allowedRecipeId) {
  const ids = section?.recipeIds;
  if (!Array.isArray(ids) || ids.length === 0) return true;
  return ids.includes(String(allowedRecipeId || ''));
}

export const STUDIO_SECTIONS = Object.freeze([]);

export function buildStudioSection(id) {
  throw new Error(`Studio has no sections (${String(id || '')}). Place tools from the tool list.`);
}

export function appendStudioSection(data, id) {
  return buildStudioSection(id) && data;
}
