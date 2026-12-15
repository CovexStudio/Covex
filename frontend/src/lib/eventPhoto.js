import { isUploadedImg } from './uploadedImage.js';

function puckShowsPhoto(puck) {
  if (!puck || typeof puck !== 'object') return false;
  const root = puck.root && puck.root.props ? puck.root.props : {};
  if (isUploadedImg(root.backgroundImage)) return true;
  const blocks = Array.isArray(puck.content) ? puck.content : [];
  return blocks.some((block) => {
    const props = block && block.props ? block.props : {};
    return ['backgroundImageUrl', 'backgroundImage', 'url', 'src', 'image', 'imageUrl'].some((key) => isUploadedImg(props[key]));
  });
}

function htmlShowsPhoto(html) {
  return /(?:src\s*=\s*|url\(\s*)["']?[^"')\s>]+\.(?:jpe?g|png|webp)/i.test(String(html || ''));
}

// A stored same-origin photograph that the visible page does not already paint.
// Puck heroes and creator documents that include their own picture are left alone.
// These files sit in /explore at mode 600, so the site returns 403. The same
// bytes are served from /event-photos, which the release can read.
const UNREADABLE_EXPLORE = new Set([
  'btc-highway.jpg',
  'chess-night.jpg',
  'escrow-table.jpg',
  'eth-glass.jpg',
  'fomc-chamber.jpg',
  'kas-coin.jpg',
  'kas-harbor.jpg',
  'kas-lagoon.jpg',
  'kas-pier.jpg',
  'kas-storm.jpg',
  'lisbon-dusk.jpg',
  'market-hall.jpg',
  'night-draw.jpg',
  'quiet-chair.jpg',
  'rain-tower.jpg',
  'sealed-envelope.jpg',
  'vault-door.jpg',
]);

export function servedEventPhoto(url) {
  const raw = String(url || '');
  const path = raw.split('?')[0];
  const prefix = '/explore/';
  if (!path.startsWith(prefix)) return raw;
  const name = path.slice(prefix.length);
  if (!UNREADABLE_EXPLORE.has(name)) return raw;
  return `/event-photos/${name}${raw.slice(path.length)}`;
}

export function missingEventPhoto(surface, image, puck, html) {
  if (!isUploadedImg(image)) return '';
  if (surface === 'puck' && puckShowsPhoto(puck)) return '';
  if (surface === 'iframe' && htmlShowsPhoto(html)) return '';
  return image;
}
