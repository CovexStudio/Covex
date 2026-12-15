export const CREATOR_FRAME_SRC = '/creator-frame.html';

// Preview frames must be recreated when their document changes. The runner installs
// a document once so creator timers and window listeners cannot survive a replacement.
// A compact deterministic key lets React remount the opaque iframe without retaining
// the full HTML string as a component key.
export function creatorDocumentKey(html) {
  const source = String(html || '');
  let hash = 2166136261;
  for (let i = 0; i < source.length; i += 1) {
    hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
  }
  return `${source.length}:${(hash >>> 0).toString(16)}`;
}

// Creator pages store <base href="https://covex.studio/"> so relative assets resolve at
// the site root. The frame already lives on that origin, and its policy is base-uri
// 'none'. Parsing the tag logs a violation, then the frame discards the tag. Drop it
// here so the frame never tries to set a base URI. Root-relative URLs still resolve.
export function creatorDocumentForFrame(html) {
  return String(html || '').replace(/<base\b[^>]*>/gi, '');
}

export function sendCreatorDocument(frame, html) {
  if (!frame?.contentWindow) return false;
  frame.contentWindow.postMessage({
    type: 'COVEX_CREATOR_DOCUMENT',
    html: creatorDocumentForFrame(html),
  }, '*');
  return true;
}
