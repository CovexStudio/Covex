// Type faces a Studio page may pick, by fixed name. Each is self-hosted (fonts.css), so no page
// reaches a font origin, and a stored string never reaches a style rule.
export const STUDIO_FACES = Object.freeze({
  grotesk: Object.freeze({ font: "'Inter', system-ui, -apple-system, sans-serif", weight: 800, track: '-0.03em' }),
  serif: Object.freeze({ font: "'Instrument Serif', 'Times New Roman', serif", weight: 400, track: '-0.01em' }),
  mono: Object.freeze({ font: "'JetBrains Mono', ui-monospace, monospace", weight: 500, track: '-0.04em' }),
  technical: Object.freeze({ font: "'Chakra Petch', 'Inter', system-ui, sans-serif", weight: 600, track: '0em' }),
});

/** Face custom properties, only for faces the page picked. */
export function studioFaceStyle(props = {}) {
  const head = Object.prototype.hasOwnProperty.call(STUDIO_FACES, props?.headingFace) ? STUDIO_FACES[props.headingFace] : null;
  const body = Object.prototype.hasOwnProperty.call(STUDIO_FACES, props?.bodyFace) ? STUDIO_FACES[props.bodyFace] : null;
  const out = {};
  if (head) Object.assign(out, { '--tok-head-font': head.font, '--tok-head-weight': String(head.weight), '--tok-head-track': head.track });
  if (body) out['--tok-body-font'] = body.font;
  return out;
}
