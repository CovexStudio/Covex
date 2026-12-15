/*
 * profileNames.js - the ONE reading of the two-kinds-of-name contract.
 *
 * GET /api/profile/{address}/names answers HTTP 200 with either a refusal:
 *   { ok: false, error: string }                       (no name keys at all)
 * or the full shape:
 *   { ok: true, address, self_chosen: {...}, attested: {...} }
 *
 *   self_chosen  kind "self_chosen", name string|null, vouched_by "nobody",
 *                label "chosen by this address"
 *   attested     kind "attested", name string|null, vouched_by "kns"|null,
 *                label "attested by the name service", fresh_for_secs int|null,
 *                reason null | { code, note }
 *
 * TWO KINDS OF NAME, AND WHY THIS FILE IS SEPARATE FROM THE COMPONENT THAT SHOWS THEM.
 *
 * A self-chosen name is a label a person typed about their own address. Nobody vouches for
 * it. An attested name is a .kas domain the resolver confirmed, moments ago, belongs to this
 * address. The whole value of the second kind is that somebody else vouches for it, so the
 * two may never be rendered with the same affordance: a reader who cannot tell them apart is
 * being told the platform checked something it did not.
 *
 * This module is pure and holds no React and no fetch, so every branch below is testable with
 * a literal object, including the ones a running backend makes hard to produce on demand: a
 * resolver that is down, a domain that has been sold, a body that arrived truncated.
 *
 * THREE RULES IT ENFORCES.
 *
 * 1. A refusal is not an absence. The backend's ok:false body carries NO name keys, so a
 *    reader that pulled `body.attested?.name` from it would get undefined and could easily
 *    render that as "this address has no attested name", which is a claim about the address
 *    that nothing checked. Any body that is not the full shape grades UNAVAILABLE.
 *
 * 2. `unknown` is a CLIENT-SIDE state and is not one the backend can send. It means nothing
 *    has been asked yet: first paint, before the fetch resolves. Surfaces render nothing for
 *    it. It exists so "not asked" can never be quietly promoted into "asked, and the answer
 *    was that there is no name".
 *
 * 3. A name is TEXT. This module never returns a URL, never builds one, and nothing that
 *    consumes it may put a name in a link, a source or any position where a string stops
 *    being inert. A name is not a payment destination and it is never resolved back into an
 *    address. scripts/check-profile-strings.mjs holds that line mechanically.
 *
 * No copy is written here beyond the two kind labels, which are the backend's own words read
 * back. The reasons a resolver gives are the backend's `note`, rendered as it sent it, so
 * there is one wording of each refusal and not two free to drift apart.
 */

// The two kinds. These strings are the backend's `kind` values and are what a renderer
// switches on; they are exported so a test can assert the two are never equal.
export const KIND_SELF_CHOSEN = 'self_chosen';
export const KIND_ATTESTED = 'attested';

// What a name slot can be in. `unknown` is client-side only (rule 2).
export const NAME_STATE_UNKNOWN = 'unknown';
// A name is present and may be rendered.
export const NAME_STATE_PRESENT = 'present';
// The service answered and there is no name of this kind. For the attested slot this always
// carries a reason; for the self-chosen slot it simply means none was ever set.
export const NAME_STATE_NONE = 'none';
// The service could not answer, or answered in a shape this reader does not recognise.
// Distinct from `none` on purpose: one is a fact about the address, the other is not.
export const NAME_STATE_UNAVAILABLE = 'unavailable';

const EMPTY_SLOT = Object.freeze({
  state: NAME_STATE_UNKNOWN,
  name: null,
  vouchedBy: null,
  label: null,
  reasonCode: null,
  reasonNote: null,
  freshForSecs: null,
});

/** Nothing has been asked yet. Both slots unknown; a surface renders nothing. */
export function emptyNamesView() {
  return {
    address: null,
    selfChosen: { ...EMPTY_SLOT, kind: KIND_SELF_CHOSEN },
    attested: { ...EMPTY_SLOT, kind: KIND_ATTESTED },
  };
}

function unavailableView(address) {
  const slot = { ...EMPTY_SLOT, state: NAME_STATE_UNAVAILABLE };
  return {
    address: typeof address === 'string' ? address : null,
    selfChosen: { ...slot, kind: KIND_SELF_CHOSEN },
    attested: { ...slot, kind: KIND_ATTESTED },
  };
}

// A name that is not a non-empty string is not a name. Whitespace-only is refused too, so a
// blank cannot occupy a slot and look like a name that failed to render.
function readName(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/**
 * Grade a `/profile/{address}/names` body into the view a surface renders.
 *
 * @param {unknown} body - the parsed JSON body, or anything at all: a string, null, a
 *   truncated object. Everything that is not the documented shape grades unavailable.
 * @returns {{address: string|null, selfChosen: object, attested: object}}
 */
export function readProfileNames(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return unavailableView(null);
  // Rule 1: a refusal carries no name keys. Grade the whole answer unavailable rather than
  // reading absent keys as absent names.
  if (body.ok !== true) return unavailableView(body.address);
  const sc = body.self_chosen;
  const at = body.attested;
  if (!sc || typeof sc !== 'object' || !at || typeof at !== 'object') {
    return unavailableView(body.address);
  }

  const chosenName = readName(sc.name);
  const attestedName = readName(at.name);
  const reason = at.reason && typeof at.reason === 'object' ? at.reason : null;

  return {
    address: typeof body.address === 'string' ? body.address : null,
    selfChosen: {
      kind: KIND_SELF_CHOSEN,
      state: chosenName ? NAME_STATE_PRESENT : NAME_STATE_NONE,
      name: chosenName,
      // Always the backend's word, never inferred. A self-chosen name has no voucher and
      // saying so out loud is the point of the field.
      vouchedBy: typeof sc.vouched_by === 'string' ? sc.vouched_by : null,
      label: typeof sc.label === 'string' ? sc.label : null,
      reasonCode: null,
      reasonNote: null,
      freshForSecs: null,
    },
    attested: {
      kind: KIND_ATTESTED,
      state: attestedName ? NAME_STATE_PRESENT : NAME_STATE_NONE,
      name: attestedName,
      // Null whenever there is no name, so a voucher can never be displayed beside nothing.
      vouchedBy: attestedName && typeof at.vouched_by === 'string' ? at.vouched_by : null,
      label: typeof at.label === 'string' ? at.label : null,
      reasonCode: reason && typeof reason.code === 'string' ? reason.code : null,
      reasonNote: reason && typeof reason.note === 'string' ? reason.note : null,
      freshForSecs: attestedName && Number.isFinite(at.fresh_for_secs) ? at.fresh_for_secs : null,
    },
  };
}

/**
 * True when a surface has something to render for this address. Written once, here, so no
 * component has to remember that `unknown` renders nothing and `unavailable` renders a
 * reason rather than a name.
 */
export function hasAnythingToShow(view) {
  if (!view) return false;
  const states = [view.selfChosen?.state, view.attested?.state];
  return states.some((s) => s === NAME_STATE_PRESENT || s === NAME_STATE_NONE || s === NAME_STATE_UNAVAILABLE);
}
