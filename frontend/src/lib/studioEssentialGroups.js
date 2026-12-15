// The phone editor's tool list, grouped. These are the Studio tools and nothing
// else (studioTools.jsx). Kept out of the component file so that file exports
// only the component.

import { STUDIO_TOOL_ROWS } from './studioTools.jsx';

const ORDER = ['Layout', 'Text', 'Media', 'Lock'];

export const STUDIO_ESSENTIAL_GROUPS = Object.freeze(ORDER.map((title) => Object.freeze({
  title,
  tools: Object.freeze(STUDIO_TOOL_ROWS.filter((row) => row.category === title).map((row) => Object.freeze([row.id, row.name]))),
})));
