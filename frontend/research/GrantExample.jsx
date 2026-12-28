import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { evaluateGrant, reviewers } from '../src/lib/treasuryExample.js';
const copy = 'mt-4 text-pretty leading-relaxed';
const Heading = props => <h2 {...props}/>;

export default function GrantExample() {
  const { pathname, state } = useLocation();
  const navigate = useNavigate();
  const saved = state?.roadmapGrant;
  const [mask, setMask] = useState(Number.isInteger(saved) && saved >= 0 && saved < 16 ? saved : 3);
  function toggle(bit) {
    // Update the controlled input in this event, before router transitions.
    const next = mask ^ (1 << bit);
    setMask(next);
    navigate(pathname, {replace:true, state:{roadmapGrant:next}});
  }
  const votes = reviewers.filter((_, bit) => mask & (1 << bit));
  const processed = Boolean(mask & 8);
  const grant = evaluateGrant(votes, processed);
  return (
    <section aria-labelledby="treasury">
      <Heading id="treasury">What a vProg could remember</Heading>
      <p className={copy}>
        A verifiable program, or vProg, could keep track of a community’s budget across many grants.
        Once it reserves money for a grant, it could recognize the same request and refuse to pay twice.
      </p>
      <p className={copy}>
        Try it with 1,000 fictional credits. Two of the three reviewers need to approve a grant of 250.
        This example runs in your browser and never moves KAS.
      </p>
      <fieldset className="mt-5 min-w-0">
        <legend className="font-semibold text-white">Who approves grant 042?</legend>
        <div className="flex flex-wrap gap-x-7">
          {reviewers.map((person, bit) => <label key={person} className="inline-flex min-h-11 cursor-pointer items-center gap-2">
            <input type="checkbox" className="size-4 accent-kaspa-green" checked={votes.includes(person)}
              onChange={() => toggle(bit)} />
            {person}
          </label>)}
        </div>
        <label className="inline-flex min-h-11 cursor-pointer items-center gap-2">
          <input type="checkbox" className="size-4 shrink-0 accent-kaspa-green" checked={processed} onChange={() => toggle(3)} />
          This grant was already approved
        </label>
      </fieldset>
      <p className={copy} role="status" aria-live="polite" aria-atomic="true">
        <strong className="text-kaspa-green">{grant.outcome}.</strong>{' '}
        {processed ? 'The grant ID already has a reservation.' : grant.accepted ? 'The group has enough votes.' : grant.note}{' '}
        The treasury has <span className="font-mono">{grant.available}</span> credits available and <span className="font-mono">{grant.reserved}</span> reserved.
      </p>
    </section>
  );
}
