import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import Roadmap from '../../Roadmap.jsx';
import VprogWorkspace from '../VprogWorkspace.jsx';

it('opens the execution requirements from Proof Inspector without sharing the local project', () => {
  const entry = { pathname: '/studio', search: '?vprog=treasury', state: { vprogPanel: 'Proof Inspector' } };
  const editor = renderToStaticMarkup(
    <MemoryRouter initialEntries={[entry]}><VprogWorkspace selection="treasury" /></MemoryRouter>,
  );
  const destination = editor.match(/<a\b[^>]*href="([^"]+)"[^>]*>Review the protocol requirements<\/a>/)?.[1];
  expect(destination).toBe('/roadmap?area=execution#review');

  const page = renderToStaticMarkup(<MemoryRouter initialEntries={[destination]}><Roadmap /></MemoryRouter>);
  expect(page).toMatch(/<details open=""[^>]*><summary id="review"/);
  expect(page).toContain('data-work-area="execution"');
  expect(page).toContain('An independent verifier must bind the exact code, inputs, state and effects.');
});
