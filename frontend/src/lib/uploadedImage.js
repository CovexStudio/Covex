// The one rule for an image on a covenant page: it is UPLOADED, never linked (page editor
// OPTION 1). A page that could name a remote image would make every visitor's browser fetch
// from a host the creator chose; the enforced content-security-policy (img-src 'self' data:
// blob:) would refuse that fetch, and this validator is the code-side half of the same promise,
// applied wherever a stored image value is rendered. The backend applies the identical rule
// before it stores a page or a theme (backend/src/creator_images.rs), so the two sides cannot
// drift apart without a test noticing.
//
// Accepted: a `data:image/*` URI (what the upload control produces from a chosen file) or a
// same-origin path with exactly one leading slash. Refused: `https://` and `http://`, a
// protocol-relative `//host`, and `/\\host`, which the URL parser reads as protocol-relative
// too; and anything that is not a non-empty string.
//
// A leaf module on purpose: no React, no JSX, so the covenant page can import it without
// dragging the page-designer chunk onto its critical path.
export const isUploadedImg = (u) => {
  if (typeof u !== 'string' || u.length === 0) return false;
  if (u.startsWith('data:image/')) return true;
  return u.charAt(0) === '/' && u.charAt(1) !== '/' && u.charAt(1) !== '\\';
};
