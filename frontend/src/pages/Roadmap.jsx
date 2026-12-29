import { Link, useLocation, useNavigate } from 'react-router-dom';
import { keepScrollOnNextNavigation } from '../lib/scrollToTop.js';
import PreviousResearchFiles from './PreviousResearchFiles.jsx';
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
        An opcode is one instruction in a covenant. The proposals below cover signature checks, hashing and arithmetic. They come from a research branch, which may change before release.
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
  return <ResearchDetails area={area} opcode={opcode?.name} expanded={!!area || !!opcode || ['#history', '#opcodes', '#review'].includes(hash)} />;
}

function ResearchDetails({ area, opcode, expanded }) {
  const remember = useLessonEntry();
  const track = area || roadmap.tracks[0];
  const key = track.id;
  function choose(id) {
    if (roadmap.tracks.some(item => item.id === id)) remember(lessonParams(id, opcode));
  }
  return (
    <section aria-labelledby="review">
      <details open={expanded || undefined}>
        <summary id="review" data-focus-fragment="" className="scroll-mt-28 flex min-h-11 cursor-pointer items-center gap-2 font-semibold text-kaspa-green">
          Sources and development history
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
        </summary>
        <OpcodeResearch />
        <label className="mt-6 block text-white">
          Area of work
          <select className={select} value={key} onChange={e => choose(e.target.value)}>
            {roadmap.tracks.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </label>
        <div aria-live="polite" aria-atomic="true" data-work-area={key}>
          <p className={copy}><strong className="text-white">{track.status}.</strong> {track.summary}</p>
          <p className={copy}>{track.dependency}</p>
          <p className={copy}><strong className="text-white">Next review by {track.owner}</strong><br />{track.next}</p>
          {track.history.map(entry => (
            <p className="mt-4 text-sm leading-relaxed text-gray-300" key={entry.date}>
              <time dateTime={entry.date}>{entry.date}</time> {entry.note}
            </p>
          ))}
          <p className="mt-4 text-sm leading-relaxed text-gray-300">
            Reference only. We checked revision <code>{track.revision.slice(0, 10)}</code>. Current network rules may differ.
          </p>
          <div className="mt-2 flex flex-wrap gap-x-6 text-sm">
            <a className={link + ' inline-flex min-h-11 items-center'} href={roadmap.sources[track.source]} rel="noreferrer">Source reviewed {track.reviewed} UTC</a>
            <Link className={link + ' inline-flex min-h-11 items-center'} to={'/roadmap?' + lessonParams(key, opcode) + '#review'}>Link to this area</Link>
          </div>
        </div>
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
  const { search } = useLocation();
  const { area, opcode } = lessonSelection(search);
  const selected = lessonParams(area?.id, opcode?.name).toString();
  const section = hash => ({pathname:'/roadmap',search:selected,hash});
  return (
    <article className="cx-readme rm-page relative pb-24" data-testid="covex-roadmap">
      <div className="rm-column">
        <header className="rm-intro">
          <p className="text-[12px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">Roadmap</p>
          <h1 className="h-display text-white light:text-slate-900">
            A home for every <span className="text-kaspa-green light:text-teal-700">Kaspa covenant</span>
          </h1>
          <p className="lede">
            Our goal is for anyone to design a covenant, test how it works and publish a page others can use.
            Anyone opening that page should be able to check the rules, see the cost of each action and decide whether to take part.
          </p>
          <nav className="rm-index" aria-label="On the roadmap">
            <Link to={section('#studio')}>Create</Link>
            <Link to={section('#activity')}>Participate</Link>
            <Link to={section('#bigger-picture')}>Bigger picture</Link>
            <Link to={section('#history')}>History</Link>
          </nav>
        </header>

        <div className="rm-story">
          <section aria-labelledby="studio">
            <Heading id="studio">Design before funding</Heading>
            <p className={copy}>
              A community wants to build a library. Its first grant pays for the plans.
              Who can claim the grant? What proves the work is complete? Where should the funds go if the deadline passes?
            </p>
            <p className={copy}>
              Today, you can write SilverScript in <Link to="/build" className={link}>Build</Link>,
              inspect the native script or work visually with supported rules in <Link to="/design" className={link}>Logic Studio</Link>.
              On Kaspa mainnet, the covenant restricts how its funds can be spent.
            </p>
            <p className={copy}>
              In <Link to="/studio" className={link}>Studio</Link>, start with a blank page or use your own HTML, CSS and JavaScript.
              The local preview shows the layout with scripts off. Rehearse participant actions with simulated responses,
              then export the project to open on another device. Funding and publishing come later.
            </p>
            <p className={copy}>
              We want creators to be able to simulate a payment, a refusal and a missed deadline
              from each person’s point of view, then export the project and reopen it on another device before locking any KAS.
            </p>
          </section>

          <section aria-labelledby="activity">
            <Heading id="activity">Know what you’re agreeing to</Heading>
            <p className={copy}>
              Open an event in <Link to="/explore" className={link}>Explore</Link> and use Details to compare the creator’s description
              with the spending rules. For the library grant, a reviewer would need to know whose approval releases the funds.
              The architect would need to know how to claim them and how much the transaction costs.
            </p>
            <p className={copy}>
              Return to <Link to="/activity" className={link}>My activity</Link> to review transactions and pending actions.
              We plan to bring the events you create and join together in My Covex, with the next action and any deadline visible for each one.
            </p>
            <p id="tracks" tabIndex={-1} data-focus-fragment="" className={copy + ' scroll-mt-28'}>
              If a connection drops after approval, check the original transaction before trying again.
              We’re testing how Covex Wallet accounts for each input, recipient, fee and change output when a reply is lost or a device restarts.
            </p>
          </section>

          <section aria-labelledby="bigger-picture">
            <Heading id="bigger-picture">Bigger picture</Heading>
            <p id="treasury" tabIndex={-1} data-focus-fragment="" className={copy + ' scroll-mt-28'}>
              The community now wants to fund several projects from one budget. Two grants could each fit the remaining balance,
              yet together exceed it. Everyone needs the same answer about which request came first and how much is left.
            </p>
            <h3 id="proofs" className="scroll-mt-28" tabIndex={-1} data-focus-fragment="">How verifiable programs could help</h3>
            <p className={copy}>
              A verifiable program, or vProg, could keep a shared record of requests and reservations. A creator would define how each approval changes that record.
              A participant could generate a proof of the result or check one supplied by someone else, using the same program, starting balance and <a className={link} href={roadmap.sources.order}>order of requests</a>.
            </p>
            <p className={copy}>
              In Studio, a creator could preview two approvals arriving together. On the public page, the second applicant could see why the budget changed.
              Before anyone signs, the wallet would need to verify that the proposed payment matches the proven result.
            </p>
            <p id="mainnet" tabIndex={-1} data-focus-fragment="" className={copy + ' scroll-mt-28'}>
              The <a className={link} href={roadmap.sources.prototype}>Kaspa prototype</a> we reviewed on <ReviewDate /> is research.
              A proof alone cannot settle a payment on mainnet. Covex would need compatible network rules, a way to verify proofs within transaction limits
              and a tested recovery path if the service producing proofs disappears.
            </p>
            <h3>New instructions for covenants</h3>
            <p className={copy}>
              An opcode is a single instruction Kaspa can check. Proposed opcodes could let a creator use additional signature methods or
              check parts of a proof in a script. Each would need support in the network, compiler, simulator and wallet.
              We’ll keep unsupported instructions out of spending flows until those checks pass. Kaspa sets the activation schedule.
            </p>
            <h3 id="independence" className="scroll-mt-28" tabIndex={-1} data-focus-fragment="">Access beyond Covex</h3>
            <p className={copy}>
              Keep a <Link to="/recover" className={link}>recovery file</Link> and an offline reader so you can inspect the original terms independently.
              Recovery still requires the keys or evidence the covenant specifies. A local design file cannot unlock funds.
            </p>
            <p className={copy}>
              Longer term, participants should be able to reconstruct the same public record from different sources,
              choose where a proof runs and see which private inputs a provider would receive before sharing them.
            </p>
            <PreviousResearchFiles />
            <Review />
          </section>
        </div>
      </div>
    </article>
  );
}
