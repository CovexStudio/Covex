import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import Readme from '../Readme.jsx';
import Privacy from '../Privacy.jsx';

function paragraph(Page) {
  const html = renderToStaticMarkup(<MemoryRouter><Page /></MemoryRouter>);
  const text = [...html.matchAll(/<p\b[^>]*>(.*?)<\/p>/gs)]
    .map(([, content]) => content.replace(/<[^>]+>/g, '').replace(/\s+/g, ' '))
    .find(content => /open messages/i.test(content));
  expect(text, 'Explain open chat messages in the rendered document').toBeDefined();
  return text;
}

describe('Event chat disclosures', () => {
  // chat.send accepts either an open message or a direct message. The event
  // interface supplies the text before the host prepares a Kaspa transaction.
  it.each([['Guide', Readme], ['Privacy', Privacy]])('%s explains both visibility modes', (_, Page) => {
    const text = paragraph(Page);
    expect(text).toMatch(/anyone can read open messages/i);
    expect(text).toMatch(/direct messages.*encrypt/i);
    expect(text).toMatch(/event interface.*text/i);
    expect(text).toContain('Kaspa');
  });

  it('explains the message fee and public timing', () => {
    expect(paragraph(Readme)).toMatch(/each message.*network fee/i);
    expect(paragraph(Privacy)).toMatch(/anyone can still see when a message was sent/i);
  });
});
