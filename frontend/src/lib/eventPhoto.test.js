import { describe, expect, it } from 'vitest';
import { missingEventPhoto, servedEventPhoto } from './eventPhoto.js';
import { namedEventArt } from '../components/EventStudioCard.jsx';

describe('missingEventPhoto', () => {
  it('returns a theme photograph when the puck page has no picture', () => {
    const puck = { content: [{ type: 'Hero', props: { title: 'Kaspa ATH 2026' } }] };
    expect(missingEventPhoto('puck', '/bg-ath.jpg?v=2', puck, '')).toBe('/bg-ath.jpg?v=2');
  });

  it('leaves a page that already paints its hero', () => {
    const puck = { content: [{ type: 'HeroImage', props: { backgroundImageUrl: '/explore/sealed-envelope.jpg' } }] };
    expect(missingEventPhoto('puck', '/explore/sealed-envelope.jpg', puck, '')).toBe('');
  });

  it('leaves a CoverStage that already paints imageUrl', () => {
    const puck = { content: [{ type: 'CoverStage', props: { imageUrl: '/event-photos/chess-cover.jpg' } }] };
    expect(missingEventPhoto('puck', '/event-photos/chess-cover.jpg', puck, '')).toBe('');
  });

  it('leaves a creator document that already names a photograph', () => {
    const html = '<style>body{background:url("https://covex.studio/bg-chess.jpg?v=2")}</style>';
    expect(missingEventPhoto('iframe', '/bg-chess.jpg?v=2', null, html)).toBe('');
  });

  it('returns the theme photograph when the creator document has no picture', () => {
    const html = '<style>body{background:#07080c}</style><h1>Dead man</h1>';
    expect(missingEventPhoto('iframe', '/explore/wall-switch.jpg', null, html)).toBe('/explore/wall-switch.jpg');
  });

  it('serves the unreadable explore photographs from a readable path', () => {
    expect(servedEventPhoto('/explore/chess-night.jpg')).toBe('/event-photos/chess-night.jpg');
    expect(servedEventPhoto('/explore/night-draw.jpg?v=2')).toBe('/event-photos/night-draw.jpg?v=2');
    expect(servedEventPhoto('/explore/draw.jpg')).toBe('/explore/draw.jpg');
    expect(servedEventPhoto('/explore/covenant.jpg')).toBe('/explore/covenant.jpg');
    expect(servedEventPhoto('/bg-chess.jpg')).toBe('/bg-chess.jpg');
  });

  it('refuses a remote image', () => {
    expect(missingEventPhoto('puck', 'https://example.com/a.jpg', { content: [] }, '')).toBe('');
  });
});

describe('namedEventArt', () => {
  it('keeps a signed data URI for the card face', () => {
    expect(namedEventArt('Desk', 'data:image/png;base64,aaaa')).toMatch(/^data:image\/png/);
  });
});
