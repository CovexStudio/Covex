import { describe, it, expect } from 'vitest';
import { parseVideoEmbed, studioActionAllowed } from './puckConfig.jsx';
import { COVENANT_ACTION_EVENT, publishCovenantAction } from './studioAction.js';

describe('studio action gating', () => {
  it('keeps generic pages working when no event buy flag is present', () => {
    expect(studioActionAllowed(undefined)).toBe(true);
    expect(studioActionAllowed({})).toBe(true);
  });
  it('blocks creator CTAs when the event projection disables buy actions', () => {
    expect(studioActionAllowed({ buy_actions_enabled: false })).toBe(false);
    expect(studioActionAllowed({ buy_actions_enabled: true })).toBe(true);
  });
});

describe('studio actions reach the page during the click', () => {
  it('posts to the parent when the page has no click listener', () => {
    const posted = [];
    const previous = globalThis.window;
    globalThis.window = { parent: { postMessage: (message, origin) => posted.push({ message, origin }) } };
    try {
      publishCovenantAction({
        type: 'COVENANT_ACTION',
        action: 'claim',
        outcome: 'yes',
        amountKas: null,
      });
    } finally {
      globalThis.window = previous;
    }
    expect(posted).toHaveLength(1);
    expect(posted[0].origin).toBe('*');
    expect(Object.keys(posted[0].message).sort()).toEqual(['action', 'amountKas', 'outcome', 'type']);
  });

  it('stays on the click when the page handles the action', () => {
    const posted = [];
    const seen = [];
    const previous = globalThis.window;
    const target = new EventTarget();
    target.parent = { postMessage: (message) => posted.push(message) };
    target.addEventListener(COVENANT_ACTION_EVENT, (event) => {
      seen.push(event.detail.action);
      event.preventDefault();
    });
    globalThis.window = target;
    try {
      publishCovenantAction({
        type: 'COVENANT_ACTION',
        action: 'claim',
        outcome: 'yes',
        amountKas: null,
      });
    } finally {
      globalThis.window = previous;
    }
    expect(seen).toEqual(['claim']);
    expect(posted).toEqual([]);
  });
});

describe('parseVideoEmbed allowlist (Video block)', () => {
  it('builds a nocookie/vimeo embed URL only from a recognised provider id', () => {
    expect(parseVideoEmbed('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toEqual({ src: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ', title: 'YouTube video' });
    expect(parseVideoEmbed('https://youtu.be/dQw4w9WgXcQ')).toEqual({ src: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ', title: 'YouTube video' });
    expect(parseVideoEmbed('https://vimeo.com/123456789').src).toBe('https://player.vimeo.com/video/123456789');
  });
  it('rejects anything that is not a clean YouTube/Vimeo https url (never emits a raw src)', () => {
    for (const bad of [
      '', 'not a url',
      'javascript:alert(1)',
      'https://evil.com/embed/dQw4w9WgXcQ',
      'https://www.youtube.com.evil.com/watch?v=dQw4w9WgXcQ',
      'data:text/html,<script>alert(1)</script>',
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"></iframe><script>alert(1)</script>',
      'http://www.youtube.com/watch?v=dQw4w9WgXcQ',
    ]) {
      expect(parseVideoEmbed(bad)).toBeNull();
    }
  });
});
