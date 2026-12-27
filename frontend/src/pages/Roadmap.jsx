import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { keepScrollOnNextNavigation } from '../lib/scrollToTop.js';
import { evaluateGrant, reviewers } from '../lib/treasuryExample.js';
import roadmap from '../lib/roadmap.json';

import './roadmap.css';

const copy = 'mt-4 text-pretty text-[16px] leading-[1.7] text-[#e6e8ed] light:text-slate-700';
const link = 'text-kaspa-green underline-offset-4 hover:underline light:text-teal-700';
const select = 'mt-2 block min-h-11 w-full max-w-sm rounded-xl border border-white/15 bg-[#111418] px-3 text-[16px] text-white focus-visible:outline-2 focus-visible:outline-kaspa-green';

function Heading({ id, children }) {
  return <h2 id={id} tabIndex={-1} data-focus-fragment="" className="scroll-mt-28 max-w-3xl h-page text-white light:text-slate-900">{children}</h2>;
}

// Edit the current lesson without creating a Back entry for every checkbox.
// Only the public area and instruction are shareable. The four fictional choices belong
// to this history entry and never become URL, storage or Studio input.
function useLessonEntry() {
  const { pathname, search, hash, state } = useLocation();
  const navigate = useNavigate();
  return (params, choices) => {
    keepScrollOnNextNavigation();
    navigate({ pathname, search: params?.toString() ?? search, hash }, {
      replace: true, state: choices ? { ...state, ...choices } : state,
    });
  };
}

// Read the current history entry on each render. A shared area can open
// without remounting this page, and Back can restore a different comparison.
function lessonSelection(search) {
  const params = new URLSearchParams(search);
  const areas = params.getAll('area');
  const opcodes = params.getAll('opcode');
  return {
    area: areas.length === 1 && roadmap.tracks.find(item => item.id === areas[0]),
    opcode: opcodes.length === 1 && roadmap.opcodes.find(item => item.name === opcodes[0]),
  };
}

function lessonParams(area, opcode) {
  const params = new URLSearchParams();
  if (area) params.set('area', area);
  if (opcode) params.set('opcode', opcode);
  return params;
}

function useGrantMask() {
  const saved = useLocation().state?.roadmapGrant;
  return Number.isInteger(saved) && saved >= 0 && saved < 16 ? saved : 3;
}

function Treasury() {
  const mask = useGrantMask();
  const remember = useLessonEntry();
  function toggle(bit) {
    const next = mask ^ (1 << bit);
    remember(null, { roadmapGrant: next });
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

function OpcodeResearch() {
  const { search } = useLocation();
  const remember = useLessonEntry();
  const { area, opcode } = lessonSelection(search);
  const selected = opcode || roadmap.opcodes[0];
  function compare(name) {
    const op = roadmap.opcodes.find(item => item.name === name);
    if (!op) return;
    remember(lessonParams(area?.id, op.name));
  }
  return (
    <section aria-labelledby="opcodes">
      <Heading id="opcodes">New Kaspa opcodes</Heading>
      <p className={copy}>
        An opcode is one instruction in a covenant. We’re tracking nine proposals that could give
        authors new ways to check signatures, hash data and work with numbers.
      </p>
      <label className="mt-5 block font-semibold text-white">
        Explore a proposed instruction
        <select className={select} value={selected.name} onChange={e => compare(e.target.value)}>
          {roadmap.opcodes.map(op => <option key={op.name} value={op.name}>{op.name}</option>)}
        </select>
      </label>
      <p className={copy} aria-live="polite" aria-atomic="true" data-research-only={selected.byte}>
        In the <a className={link} href={roadmap.sources.opcodes} rel="noreferrer">research branch</a>, <code>{selected.byte}</code> would {selected.use[0].toLowerCase() + selected.use.slice(1)}.
        Rusty Kaspa {roadmap.reference} leaves that byte unassigned. {selected.constraint}
      </p>
      <p className={copy}>
        The <a className={link} href={roadmap.sources.parameters} rel="noreferrer">mainnet settings</a> we reviewed give no activation date.
        These proposals are unavailable for spending. Each needs checks against active network rules, the compiler, fees and wallets.{' '}
        <Link className={link} to={'/opcodes#op-' + selected.released}>Inspect the released byte</Link>.
      </p>
    </section>
  );
}

function Review() {
  const { search, hash } = useLocation();
  const { area, opcode } = lessonSelection(search);
  return <ResearchDetails key={(area?.id || '') + hash} area={area} opcode={opcode?.name} expanded={!!area || ['#history', '#independence', '#proofs'].includes(hash)} />;
}

function ResearchDetails({ area, opcode, expanded }) {
  const mask = useGrantMask();
  const [key, choose] = useState(area?.id ?? roadmap.tracks[0].id);
  const track = roadmap.tracks.find(item => item.id === key);
  return (
    <section aria-labelledby="review">
      <details open={expanded || undefined}>
        <summary id="review" data-focus-fragment="" className="scroll-mt-28 flex min-h-11 cursor-pointer items-center gap-2 font-semibold text-kaspa-green">
          Review the research
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
        </summary>
        <label className="mt-3 block text-white">
          Area of work
          <select className={select} value={key} onChange={e => choose(e.target.value)}>
            {roadmap.tracks.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </label>
        <div aria-live="polite" aria-atomic="true" data-work-area={key}>
          <p className={copy}><strong className="text-white">{track.status}.</strong> {track.summary}</p>
          <p className={copy}>{track.dependency}</p>
          <p className={copy}><strong className="text-white">Next check for {track.owner}</strong><br />{track.next}</p>
          {track.history.map(entry => (
            <p className="mt-4 text-sm leading-relaxed text-gray-300" key={entry.date}>
              <time dateTime={entry.date}>{entry.date}</time> {entry.note}
            </p>
          ))}
          <p className="mt-4 text-sm leading-relaxed text-gray-300">
            Reference only. This entry covers revision <code>{track.revision.slice(0, 10)}</code>. Current network rules may differ.
          </p>
          <div className="mt-2 flex flex-wrap gap-x-6 text-sm">
            <a className={link + ' inline-flex min-h-11 items-center'} href={roadmap.sources[track.source]} rel="noreferrer">Source reviewed {track.reviewed} UTC</a>
            <Link className={link + ' inline-flex min-h-11 items-center'} to={'/roadmap?' + lessonParams(key, opcode) + '#review'} state={{ roadmapGrant: mask }}>Link to this area</Link>
          </div>
        </div>
        <section aria-labelledby="proofs">
          <Heading id="proofs">Which grant came first?</Heading>
          <p className={copy}>
            Suppose two grants compete for the last 250 credits. Changing the <a className={link} href={roadmap.sources.order}>order of requests</a> changes who gets the money.
            A verifier needs the program version, starting balance, ordered requests, resulting balance and permitted payouts.
          </p>
          <p className={copy}>
            Even a valid proof can be too large for one transaction. If a later step fails, the participant needs to identify the last valid result and recover safely.
            We’re following the <a className={link} href={roadmap.sources.runner}>program runner</a> and <a className={link} href={roadmap.sources.arithmetic}>proof research</a> on Kaspa.
          </p>
        </section>
        <section aria-labelledby="independence">
          <Heading id="independence">If Covex goes offline</Heading>
          <p className={copy}>
            Keep an offline reader and the recovery file. You still need the keys or evidence the original contract requires. A local draft alone cannot unlock funds.
          </p>
          <p className={copy}>
            Longer term, participants should be able to rebuild public program state from more than one source and choose where proofs run.
            A provider should explain which inputs it sees before anyone shares private data.
          </p>
        </section>
        <section aria-labelledby="history">
            <Heading id="history">Development history</Heading>
            {roadmap.milestones.map(item => (
              <p className={copy} key={item.revision}>
                <a className="rm-history" href={'https://github.com/CovexStudio/Covex/commit/' + item.revision}>
                  <time dateTime={item.date}>{item.date}</time><span>{item.label}</span>
                </a>
              </p>
            ))}
        </section>
      </details>
      <p className="mt-4 font-mono text-[12px] leading-relaxed text-[#b4bcc7]">Reviewed <time dateTime={roadmap.reviewed}>{new Date(roadmap.reviewed).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}</time></p>
    </section>
  );
}

export default function Roadmap() {
  return (
    <div className="cx-readme rm-page relative pb-24" data-testid="covex-roadmap">
      <div className="mx-auto w-full max-w-5xl px-5 sm:px-8">
        <header className="max-w-3xl pt-10 sm:pt-14">
          <p className="mb-4 text-[12px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">Roadmap</p>
          <h1 className="h-display text-white light:text-slate-900">
            What’s next for <span className="text-kaspa-green light:text-teal-700">Covex</span>
          </h1>
          <p className="lede mt-5 max-w-2xl text-pretty">
            You can now design before funding. We’re making payments easier to track
            and exploring what vProgs could bring to Kaspa.
          </p>
          <div className="mt-6"><a className="cx-btn cx-btn-mint" href="#treasury">Try the vProg example</a></div>
        </header>
        <div className="mt-10 max-w-[40rem]">
          <section aria-labelledby="tracks">
            <Heading id="tracks">After you sign</Heading>
            <p className={copy}>
              Your phone loses signal just after you approve a payment. Did it go through?
            </p>
            <p className={copy}>
              Check the original transaction before trying again. Covex Wallet keeps uncertain sends
              for review. We’re testing how each wallet handles a lost reply and whether the same coins stay reserved after a restart.
            </p>
          </section>
          <section aria-labelledby="studio">
            <Heading id="studio">Design before funding</Heading>
            <p className={copy}>
              On Kaspa mainnet, a covenant can limit a payout or lock funds until a deadline.
              Write SilverScript and try a rule in <Link to="/build" className={link}>Build</Link> before locking any KAS.
              Inspect the native script or edit supported rules visually in <Link to="/design" className={link}>Logic Studio</Link>.
            </p>
            <p className={copy}>
              In <Link to="/studio" className={link}>Studio</Link>, start with a blank page or use your own HTML, CSS and JavaScript.
              The local preview shows the layout with scripts off. Rehearse participant actions with simulated responses,
              then export the project to open on another device. Funding and publishing come later.
            </p>
          </section>
          <section aria-labelledby="activity">
            <Heading id="activity">From Explore to My Covex</Heading>
            <p className={copy}>
              Find an event in <Link to="/explore" className={link}>Explore</Link> and compare the creator’s description with the rules Kaspa enforces.
              We’re working on making the full cost, including fees, easier to check before you join.
            </p>
            <p className={copy}>
              Return to <Link to="/activity" className={link}>My activity</Link> to review transactions and pending actions.
              If a refund depends on a deadline, check the original terms. Keep a <Link to="/recover" className={link}>recovery file</Link> so you can inspect them independently.
            </p>
          </section>
          <OpcodeResearch />
          <Treasury />
          <section aria-labelledby="mainnet">
            <Heading id="mainnet">What would it take to go live?</Heading>
            <p className={copy}>
              <a href={roadmap.sources.prototype} rel="noreferrer" className={link}>Kaspa’s vProg prototype</a> is still research.{' '}
              <Link to="/studio?vprog=treasury" className={link}>Open the grant example in Studio</Link>.
              The example generates no proof. Covex can’t accept vProg deposits, settle a result or process withdrawals.
            </p>
            <p className={copy}>
              A prover would need to show how the program reached its result. An independent verifier would check it against the accepted transaction history.
              We’d also need compatible mainnet rules, the full cost in your wallet and a way to recover funds independently.
            </p>
          </section>
          <Review />
        </div>
      </div>
    </div>
  );
}
