// ideCraft.js (design stream). Small pure helpers the workspace chrome reads.

const LANG = [
  [/\.sil$/i, 'SilverScript'],
  [/\.html?$/i, 'HTML'], [/\.css$/i, 'CSS'], [/\.m?js$/i, 'JavaScript'], [/\.json$/i, 'JSON'],
  [/\.svg$/i, 'SVG'], [/\.txt$/i, 'Text'], [/\.csv$/i, 'CSV'], [/\.glsl$/i, 'GLSL'], [/\.md$/i, 'Markdown'],
];
/** The language name shown in the editor bar and status bar. */
export function langOf(path = '') {
  const hit = LANG.find(([re]) => re.test(path));
  return hit ? hit[1] : 'Plain text';
}

const GROUPS = [
  { id: 'covenant', label: 'Covenant', re: /\.sil$/i },
  { id: 'pages', label: 'Pages', re: /\.html?$/i },
  { id: 'styles', label: 'Styles', re: /\.css$/i },
  { id: 'scripts', label: 'Scripts', re: /\.(m?js|glsl)$/i },
  { id: 'data', label: 'Data', re: /\.(json|txt|csv|md)$/i },
  { id: 'images', label: 'Images', re: /\.(png|jpe?g|webp|gif|svg|avif)$/i },
  { id: 'media', label: 'Video and sound', re: /\.(mp4|webm|mp3|ogg|wav)$/i },
  { id: 'fonts', label: 'Fonts', re: /\.(woff2?|ttf|otf)$/i },
];
/** Files grouped by what they are, in a fixed order; empty groups are left out. */
export function fileGroups(paths = []) {
  const out = GROUPS.map((g) => ({ id: g.id, label: g.label, paths: [] }));
  const other = { id: 'other', label: 'Other', paths: [] };
  for (const p of paths) {
    const i = GROUPS.findIndex((g) => g.re.test(p));
    (i >= 0 ? out[i] : other).paths.push(p);
  }
  return [...out, other].filter((g) => g.paths.length);
}

// The compiled record a site reads from Covex.registry.project(), in the same shape a published
// event carries, made from this compile. A site therefore renders the same before deploy as after.
export function compiledShape(f) {
  const off = f.stateOffset * 2, end = (f.stateOffset + f.stateLen) * 2;
  return {
    contract_name: f.contract, script_hex: f.scriptHex, address: f.address,
    code_prefix_hex: f.scriptHex.slice(0, off), code_suffix_hex: f.scriptHex.slice(end),
    state_offset: f.stateOffset, state_len: f.stateLen, state_fields: f.fields, entries: f.entryAbi,
  };
}
