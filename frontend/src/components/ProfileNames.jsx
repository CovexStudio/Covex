/*
 * ProfileNames.jsx - the two kinds of name an address can carry, rendered so they can never
 * be mistaken for one another.
 *
 * A self-chosen name is a label a person typed about their own address; nobody vouches for
 * it. An attested name is a .kas domain the resolver confirmed, moments ago, belongs to this
 * address. The whole value of the second kind is that somebody else vouches for it, so this
 * component renders them with DIFFERENT badge variants from this repository's enforcement palette,
 * which already carries exactly these two meanings:
 *
 *   metadata          slate   "label only, no enforcement"                -> self-chosen
 *   resolver-attested amber   "an external resolver attests, never Covex" -> attested
 *
 * Those two variants are visually distinct in both themes by construction (Badge.jsx keeps a
 * light: override for each), and using the existing palette rather than inventing a third
 * vocabulary means the distinction is the same one the rest of this product already draws.
 *
 * THE ADDRESS IS NOT RENDERED HERE, on purpose. It is rendered by the page, above this block
 * and outside every branch, so a name can never appear where the address should be and can
 * never replace it. A name is a label beside an address, never instead of one.
 *
 * NOTHING HERE PUTS A NAME IN A LINK. Both names are plain text children, which React escapes.
 * A name is never a payment destination and is never resolved back into an address;
 * scripts/check-profile-strings.mjs holds that line mechanically for every position where a
 * string would stop being inert.
 *
 * REFUSALS ARE SHOWN, NOT SWALLOWED. When the resolver could not confirm a name, this renders
 * the reason the backend sent rather than silently showing nothing, because "the name service
 * could not be reached" and "this address has no name" are different facts and a reader who
 * cannot tell them apart has been told something nobody checked.
 */

import { Badge } from './ui/Badge';
import {
  NAME_STATE_PRESENT,
  NAME_STATE_UNAVAILABLE,
  NAME_STATE_UNKNOWN,
  hasAnythingToShow,
} from '../lib/profileNames.js';

// One row per kind. `variant` is what makes the two kinds distinguishable at a glance and is
// asserted to differ by the unit test; `testId` is what the end-to-end specs anchor on.
function NameRow({ testId, variant, chip, slot, absentText }) {
  if (!slot || slot.state === NAME_STATE_UNKNOWN) return null;

  return (
    <div
      data-testid={testId}
      data-kind={slot.kind}
      data-state={slot.state}
      className="flex flex-wrap items-baseline gap-x-2 gap-y-1"
    >
      <Badge variant={variant} data-testid={`${testId}-chip`} className="shrink-0">
        {chip}
      </Badge>

      {slot.state === NAME_STATE_PRESENT ? (
        <>
          {/* The name itself: plain text, break-all so a long label cannot push the row
              sideways at 375px, and never a link. */}
          <span
            data-testid={`${testId}-value`}
            className="break-all text-sm font-medium text-white light:text-slate-900"
          >
            {slot.name}
          </span>
          {slot.label && (
            <span className="text-[11px] text-gray-400 light:text-slate-500">{slot.label}</span>
          )}
        </>
      ) : (
        <span
          data-testid={`${testId}-absent`}
          className="text-xs text-gray-400 light:text-slate-500"
        >
          {slot.state === NAME_STATE_UNAVAILABLE
            ? 'This service could not answer just now, so no name is shown.'
            : slot.reasonNote || absentText}
        </span>
      )}
    </div>
  );
}

/**
 * @param {{view: object}} props - `view` is the output of readProfileNames(), or
 *   emptyNamesView() before anything has been asked. Nothing is rendered for the unknown
 *   state, so this component contributes no layout on first paint.
 */
export default function ProfileNames({ view }) {
  if (!hasAnythingToShow(view)) return null;

  return (
    <section
      data-testid="profile-names"
      aria-label="Names for this address"
      className="mt-4 flex flex-col gap-2"
    >
      <NameRow
        testId="profile-name-self-chosen"
        variant="metadata"
        chip="Self-chosen"
        slot={view.selfChosen}
        absentText="This address has not chosen a name."
      />
      <NameRow
        testId="profile-name-attested"
        variant="resolver-attested"
        chip="Attested"
        slot={view.attested}
        absentText="No attested name."
      />
    </section>
  );
}
