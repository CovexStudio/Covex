import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { keepScrollOnNextNavigation } from '../lib/scrollToTop.js';
import roadmap from '../lib/roadmap.json';

import './roadmap.css';

const copy = 'mt-4 text-pretty text-[16px] leading-[1.7] text-[#e6e8ed] light:text-slate-700';
const link = 'text-kaspa-green underline-offset-4 hover:underline light:text-teal-700';
const select = 'mt-2 block min-h-11 w-full max-w-sm rounded-xl border border-white/15 bg-[#111418] px-3 text-[16px] text-white focus-visible:outline-2 focus-visible:outline-kaspa-green';

function ReviewDate() {
  return <time dateTime={roadmap.reviewed}>{new Date(roadmap.reviewed).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}</time>;
}

function Heading({ id, children }) {
  return <h2 id={id} tabIndex={-1} data-focus-fragment="" className="scroll-mt-28 max-w-3xl h-page text-white light:text-slate-900">{children}</h2>;
}

// Keep the comparison shareable without filling history on each change.
function useLessonEntry() {
  const { pathname, hash } = useLocation();
  const navigate = useNavigate();
  return params => {
    keepScrollOnNextNavigation();
    navigate({pathname, search:params.toString(), hash}, {replace:true});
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
        An opcode is one instruction in a covenant. We’re tracking nine proposed instructions that could give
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
            <Link className={link + ' inline-flex min-h-11 items-center'} to={'/roadmap?' + lessonParams(key, opcode) + '#review'}>Link to this area</Link>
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
      <p className="mt-4 font-mono text-[12px] leading-relaxed text-[#b4bcc7]">Reviewed <ReviewDate /></p>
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
            See what you can build on Kaspa today, how we’re improving recovery and which changes still need support from the network.
          </p>

        </header>
        <div className="mt-10 max-w-[40rem]">
          <section aria-labelledby="tracks">
            <Heading id="tracks">After you sign</Heading>
            <p className={copy}>
              Your phone loses signal just after you approve a payment. Did it go through?
            </p>
            <p className={copy}>
              Check the original transaction before trying again. We’re testing how Covex Wallet handles a lost reply,
              whether the same coins stay reserved after a restart and how a second wallet sees the result.
              The goal is to account for every input, fee and change output, even after an interruption.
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
              Today, <Link to="/studio" className={link}>Studio</Link> lets you design pages for a covenant.
              We’re building a way to design a complete application first, from its spending rules to the screens participants see.
              The plan is to let you bring your own HTML, CSS and JavaScript, try each action with simulated responses,
              then export the local project and reopen it on another device before committing funds.
            </p>
          </section>
          <section aria-labelledby="activity">
            <Heading id="activity">From Explore to My Covex</Heading>
            <p className={copy}>
              Find an event in <Link to="/explore" className={link}>Explore</Link> and compare the creator’s description with the rules Kaspa enforces.
              We’re making the full cost easier to check before you join. We also want My Covex to bring together the events you created, the ones you joined and the actions still waiting for you.
            </p>
            <p className={copy}>
              Return to <Link to="/activity" className={link}>My activity</Link> to review transactions and pending actions.
              If a refund depends on a deadline, check the original terms. Keep a <Link to="/recover" className={link}>recovery file</Link> so you can inspect them independently.
            </p>
          </section>
          <OpcodeResearch />
          <section aria-labelledby="bigger-picture">
            <Heading id="bigger-picture">Bigger picture</Heading>
            <p id="treasury" tabIndex={-1} data-focus-fragment="" className={copy + ' scroll-mt-28'}>
              Today a covenant checks how its own output is spent. Imagine several grants drawing on one budget.
              A verifiable program, or vProg, could remember earlier reservations so two grants couldn’t claim the same funds.
              Participants could check how much remains and why.
            </p>
            <p id="mainnet" tabIndex={-1} data-focus-fragment="" className={copy + ' scroll-mt-28'}>
              A creator could specify what each request changes. Participants could generate a proof of the result or check one supplied by someone else. The <a href={roadmap.sources.prototype} rel="noreferrer" className={link}>Kaspa prototype</a> we reviewed
              on <ReviewDate /> is still research.
              How to verify the result, settle on mainnet and recover funds independently remain open questions.
              Each needs protocol support and a separate review before Covex enables it.
            </p>
            <div className="mt-8"><Review /></div>
          </section>
        </div>
      </div>
    </div>
  );
}
