import {describe, expect, it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryRouter} from 'react-router-dom';
import Roadmap from '../Roadmap.jsx';

const show = (suffix = '') => renderToStaticMarkup(
  <MemoryRouter initialEntries={['/roadmap' + suffix]}><Roadmap /></MemoryRouter>
);

const names = [
  'Strengthening the foundation',
  'Complete creative freedom',
  'Interconnected covenants and digital assets',
  'Next-generation programmability',
  'Verifiable programs',
  'An interconnected application ecosystem',
];
const fragments = ['activity', 'studio', 'treasury', 'bigger-picture', 'proofs', 'independence'];

describe('the public roadmap', () => {
  it('starts with the six readable summaries and keeps the unverified workspace private', () => {
    const html = show();
    const text = html.replace(/<[^>]*>/g, '');
    expect(text).toContain('The future of Covex');
    expect(text).toContain('We’re making it easier to build on Kaspa');
    expect(text).toContain('A dedicated space for testing new Kaspa capabilities is planned.');
    expect(text).toContain('Built for an open, programmable future');
    expect(text).toContain('Last reviewed');
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html.match(/<button\b/g)).toHaveLength(6);
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(6);
    expect(html).not.toMatch(/<(li|ul|ol|form|input|select|iframe|progress|canvas|svg)\b|data-research-only|test\.covex\.studio|[•·]/);
    let at = -1;
    for (const [i, name] of names.entries()) {
      const current = text.indexOf(name);
      expect(current).toBeGreaterThan(at);
      at = current;
      expect(html).toContain('id="' + fragments[i] + '"');
      expect(html).toContain('data-milestone="0' + (i + 1) + '"');
      expect(html).toContain('id="detail-0' + (i + 1) + '"');
      expect(html).toContain('aria-controls="detail-0' + (i + 1) + '"');
    }
    for (const id of ['tracks', 'review', 'history', 'opcodes', 'mainnet', 'open-future']) {
      expect(html).toContain('id="' + id + '"');
    }
  });

  it.each(fragments)('opens the original #%s bookmark as a single disclosure', id => {
    const html = show('#' + id);
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(1);
    expect(html.match(/<button\b[^>]*>/g).find(tag => tag.includes('id="' + id + '"'))).toContain('aria-expanded="true"');
    expect(html).toContain('Technical notes');
  });

  it('never echoes arbitrary history or query data to a destination', () => {
    const html = show('?area=execution&opcode=OpFieldAdd&return=secret-example&tx=secret-example#proofs');
    expect(html).not.toMatch(/secret-example|tx=|return=|\?area=|\?opcode=/);
    expect(html).toContain('#opfieldadd"');
    expect(html).not.toContain('OpFieldAdd</');
  });
});
