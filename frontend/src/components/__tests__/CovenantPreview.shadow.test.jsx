import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import CovenantPreview from '../CovenantPreview.jsx';

// The preview card used to offer a 'neon' shadow: a box-shadow in the primary colour whose
// alpha followed a glowIntensity setting (low/medium/high). Coloured halos were removed by
// owner decision (2026-09-06). Persisted configs may still carry `shadow: 'neon'`, `showGlow`
// and `glowIntensity`; these tests pin that none of them can bring the halo back, and that
// the primary colour is still honoured where it belongs (the border).

const covenant = { name: 'Test Covenant', tx_id: 'abc123def456', amount_kaspa: 10 };
const PRIMARY = '#49EACB';

function renderWith(config) {
  return renderToStaticMarkup(<CovenantPreview config={config} covenant={covenant} />);
}

// Any box-shadow layer that carries the primary colour (hex with an alpha suffix, as the old
// neon shadow was written) is a coloured halo.
const HALO = /box-shadow:[^;"]*#49EACB/i;

describe('CovenantPreview shadows are neutral', () => {
  it('a persisted neon shadow renders the neutral soft shadow, not a coloured halo', () => {
    const html = renderWith({ shadow: 'neon', primaryColor: PRIMARY });
    expect(html).not.toMatch(HALO);
    expect(html).toContain('0 4px 12px rgba(0,0,0,0.3)');
  });

  it('the retired intensity setting has no effect at any value', () => {
    const low = renderWith({ shadow: 'neon', primaryColor: PRIMARY, glowIntensity: 'low' });
    const high = renderWith({ shadow: 'neon', primaryColor: PRIMARY, glowIntensity: 'high' });
    expect(low).toBe(high);
    expect(high).not.toMatch(HALO);
  });

  it('the retired showGlow flag has no effect either way', () => {
    const on = renderWith({ shadow: 'elevated', primaryColor: PRIMARY, showGlow: true });
    const off = renderWith({ shadow: 'elevated', primaryColor: PRIMARY, showGlow: false });
    expect(on).toBe(off);
    expect(on).toContain('0 8px 32px rgba(0,0,0,0.4)');
  });

  it('the primary colour still paints the border', () => {
    const html = renderWith({ shadow: 'neon', primaryColor: PRIMARY, borderOpacity: '40' });
    expect(html).toMatch(/border[^;"]*#49EACB40/i);
  });
});
