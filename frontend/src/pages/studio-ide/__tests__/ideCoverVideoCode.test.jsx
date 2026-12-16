import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import IdeCover from '../IdeCover.jsx';

const base = { cover: null, onCover: () => {}, title: 'T', files: { 'clip.mp4': { bytes: null } }, onWriteCode: () => {}, videos: ['clip.mp4'], onVideo: () => {} };

describe('Studio cover video on a custom code card (pass 7)', () => {
  it('warns that a custom code card does not play the cover video', () => {
    const html = renderToStaticMarkup(createElement(IdeCover, { ...base, video: 'clip.mp4', cardMode: 'code' }));
    expect(html).toMatch(/data-testid="ide-cover-video-code"/);
    expect(html).toMatch(/custom code, which fills the whole card/);
  });
  it('says nothing for a Simple card or with no video', () => {
    expect(renderToStaticMarkup(createElement(IdeCover, { ...base, video: 'clip.mp4', cardMode: 'style' }))).not.toMatch(/ide-cover-video-code/);
    expect(renderToStaticMarkup(createElement(IdeCover, { ...base, video: '', cardMode: 'code' }))).not.toMatch(/ide-cover-video-code/);
  });
  it('the card designer warns too when a code card still holds a video', () => {
    const src = readFileSync(new URL('../../StudioCardDesigner.jsx', import.meta.url), 'utf8');
    expect(src).toMatch(/data-card-video-code="1"/);
  });
  it('a signed-out published event shows its live event page, never a site bundle', () => {
    const src = readFileSync(new URL('../StudioIDE.jsx', import.meta.url), 'utf8');
    expect(src).toMatch(/data-testid="ide-live-site"/);
    expect(src).not.toMatch(/site-bundle\//);
    const block = src.slice(src.indexOf('data-testid="ide-live-site"'), src.indexOf('data-testid="ide-live-site"') + 900);
    expect(block).toMatch(/src=\{`\/studio\/c\/\$\{encodeURIComponent\(meta\.event_id\)\}`\}/);
    expect(block).not.toMatch(/srcDoc/);
  });
});
