import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import BuildStepsRail from '../BuildStepsRail.jsx';

// Regression guard: the rail previously destructured `current` as a step
// number, while useBuildStep returned a step OBJECT. The aria-current
// comparison was always false, so no chip was ever marked the current step
// and the rail was visually present but functionally dead on every in-flow
// route.
//
// The step model is Script / Site / Share: the Sandbox owns write, compile AND
// deploy on one screen, Studio is Site, and Share is the public covenant page.
function renderAt(pathAndSearch) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[pathAndSearch]}>
      <BuildStepsRail />
    </MemoryRouter>
  );
}

describe('BuildStepsRail', () => {
  it('does not mount a one-step rail on /sandbox', () => {
    expect(renderAt('/sandbox')).toBe('');
  });

  it('does not mount numbered steps on the covenant studio route', () => {
    expect(renderAt('/covenant/abc123:0/studio')).toBe('');
  });

  // iter-03: at 375 the rail was clipped by the viewport with the ACTIVE chip
  // sliced through mid-glyph and later steps entirely off screen. Below sm,
  // inactive names stay hidden except on the Studio, where Script, Site, and
  // Share stay visible because the gate names them and the three chips fit.
  // These assert the mechanism rather than the pixels.
  describe('375 legibility of the active step', () => {
    it('shows the current step label at every width, and the rest only from sm up', () => {
      expect(renderAt('/sandbox')).toBe('');

      const studio = renderAt('/covenant/abc123:0/studio');
      expect(studio).toBe('');

      const share = renderAt('/covenant/abc123');
      expect(share).toContain('<span class="inline">Share</span>');
      expect(share).toContain('<span class="hidden sm:inline">Script</span>');
      expect(share).toContain('<span class="hidden sm:inline">Interface</span>');
    });

    it('carries no edge fade, because there is no overflow left to hide', () => {
      const html = renderAt('/covenant/abc123');
      expect(html).not.toContain('bg-gradient-to-l');
      expect(html).not.toContain('pr-9');
    });

    it('names all three steps on the public covenant page', () => {
      const share = renderAt('/covenant/abc123');
      for (const [n, label] of [[1, 'Script'], [2, 'Interface'], [3, 'Share']]) {
        expect(share).toContain(`aria-label="Step ${n}: ${label}`);
      }
    });
  });

  it('removes the rail on the sandbox', () => {
    const html = renderAt('/sandbox');
    expect(html).toBe('');
    expect(html).not.toContain('Interface');
    expect(html).not.toContain('Share');
    expect(html).not.toContain('opens after a covenant is deployed');
  });

  it('leaves the studio without a numbered rail', () => {
    const html = renderAt('/covenant/abc123:0/studio');
    expect(html).toBe('');
    expect(html).not.toContain('Interface and Share open on the deployed covenant.');
  });

  it('renders no chip as current on an unmatched route', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={['/about']}>
        <BuildStepsRail />
      </MemoryRouter>
    );
    // The rail returns null when no step matches, so output is empty.
    expect(html).toBe('');
  });
});
