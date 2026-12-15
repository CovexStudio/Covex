import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { VideoFacade } from '../puckBlocks.jsx';
import { puckConfig, parseVideoEmbed } from '../puckConfig.jsx';

// A creator video used to be a live third-party iframe on page load. The Video block now
// renders a first-party cover that names the host, and mounts the provider frame only when a
// reader presses play (owner decision, 2026-09-06). These tests pin: no frame and no provider
// URL in the block's initial markup; the host named on the cover; the frame, sandboxed and
// autoplaying, once playing; and the block wired to the facade.

const YT = parseVideoEmbed('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
const VIMEO = parseVideoEmbed('https://vimeo.com/123456789');

describe('VideoFacade', () => {
  it('renders a cover naming the host and NO iframe before play', () => {
    const html = renderToStaticMarkup(<VideoFacade src={YT.src} title="YouTube video" provider="YouTube" caption="" aspect="16x9" />);
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('youtube-nocookie.com/embed');
    expect(html).toContain('data-video-facade="1"');
    expect(html).toContain('Loads from www.youtube-nocookie.com (YouTube)');
    expect(html).toContain('aria-label="Play YouTube video (loads www.youtube-nocookie.com)"');
    expect(html).toContain('Play video');
  });

  it('names the Vimeo host for a Vimeo embed', () => {
    const html = renderToStaticMarkup(<VideoFacade src={VIMEO.src} title="Vimeo video" provider="Vimeo" caption="Talk" aspect="4x3" />);
    expect(html).toContain('Loads from player.vimeo.com (Vimeo)');
    expect(html).toContain('padding-top:75%');
    expect(html).toContain('<figcaption');
    expect(html).not.toContain('<iframe');
  });

  it('the pressed state mounts the sandboxed provider frame with autoplay', () => {
    const html = renderToStaticMarkup(<VideoFacade src={YT.src} title="Demo" provider="YouTube" caption="" aspect="16x9" initialPlaying />);
    expect(html).toContain('<iframe');
    expect(html).toContain('src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1"');
    expect(html).toContain('sandbox="allow-scripts allow-same-origin allow-popups allow-presentation allow-popups-to-escape-sandbox"');
    expect(html).toMatch(/referrerpolicy="strict-origin-when-cross-origin"/i);
    expect(html).toContain('title="Demo"');
    expect(html).not.toContain('data-video-facade');
  });
});

describe('the Video block', () => {
  it('renders the facade, not a frame, for a recognised link', () => {
    const Render = puckConfig.components.Video.render;
    const html = renderToStaticMarkup(<Render url="https://youtu.be/dQw4w9WgXcQ" caption="" aspect="16x9" />);
    expect(html).toContain('data-video-facade="1"');
    expect(html).not.toContain('<iframe');
    expect(html).toContain('www.youtube-nocookie.com');
  });
  it('still refuses anything but the two providers', () => {
    const Render = puckConfig.components.Video.render;
    const html = renderToStaticMarkup(<Render url="https://evil.example/watch?v=dQw4w9WgXcQ" caption="" aspect="16x9" />);
    expect(html).not.toContain('data-video-facade');
    expect(html).not.toContain('<iframe');
    expect(html).toMatch(/Paste a YouTube or Vimeo link/);
  });
});
