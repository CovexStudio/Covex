import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { Eye, Terminal, Star, Crown } from '../../lib/icons.js';
import Pricing from '../Pricing.jsx';

vi.mock('../../components/WalletContext', () => ({ useWallet: () => ({ address: null }) }));

describe('Plan comparison on first paint', () => {
  const html = renderToStaticMarkup(<MemoryRouter><Pricing /></MemoryRouter>);
  const cards = html.split(/data-cx-tier="/).slice(1);
  it('keeps all plans visible while waiting for the quote', () => {
    expect(cards).toHaveLength(4);
    for (const card of cards) expect(card.split('</button>')[0]).toMatch(/<button[^>]*disabled/);
  });
  it.each([['Free', Eye], ['Builder', Terminal], ['PRO', Star], ['MAX', Crown]])(
    'gives %s one name, the correct decorative glyph and one storage allowance',
    (name, Icon) => {
      const card = cards.find(c => c.startsWith(name.toUpperCase() + '"')).split('</button>')[0];
      const heading = card.match(/<h3\b[^>]*>(.*?)<\/h3>/s)?.[1];
      expect(heading?.replace(/<[^>]*>/g, '')).toEqual(name);
      expect(card).not.toContain('cxu-tier-pill');
      expect(heading?.match(/<svg\b/g)).toHaveLength(1);
      expect(heading).toContain(renderToStaticMarkup(<Icon aria-hidden="true" size={24} strokeWidth={1.9} />));
      expect(card.match(/reusable storage/gi)).toHaveLength(1);
      expect(card).toContain('Explore');
    }
  );
});
