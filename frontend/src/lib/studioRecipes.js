// Studio has no recipes. A recipe was a finished page placed on the canvas, and
// a finished page is a template. A new Studio page starts with no content
// blocks, and the tools in studioTools.jsx are the only way to add one.
//
// The exports stay so older callers get an empty list or a plain refusal
// instead of a missing import. No recipe id builds a page.

export const STUDIO_RECIPES = Object.freeze([]);
export const RECIPE_GROUPS = Object.freeze([]);

export const NO_RECIPE_REASON = 'Studio has no recipes. A new page starts empty. Place tools from the tool list.';

/** There is no recipe to suggest for any lock. */
export function suggestedRecipeId() {
  return '';
}

/** Refuses every id. A page is built from tools, one block at a time. */
export function buildStudioRecipe() {
  throw new Error(NO_RECIPE_REASON);
}
