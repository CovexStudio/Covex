import './docsReading.css';
import { Link } from 'react-router-dom';
import IntentPaths from '../components/IntentPaths.jsx';

/*
  /readme: "How Covex works". The one page that explains how an event works from start to finish
  . Each topic is explained once here and links out for the rest:
  opcodes live in /opcodes, prices in /pricing, risks in /risk, the Kaspa background in /kaspa
  and the technical design in /whitepaper. Plain English, no em or en dashes, no bullets.
*/

const SECTIONS = [
  { id: 'idea', n: 'The idea' },
  { id: 'path', n: 'Publishing' },
  { id: 'explore', n: 'Explore' },
  { id: 'playing', n: 'Taking part' },
  { id: 'details', n: 'Details' },
  { id: 'results', n: 'Results' },
  { id: 'cosign', n: 'Co-signing' },
  { id: 'sites', n: 'Event interfaces' },
  { id: 'fees', n: 'Fees' },
  { id: 'outlive', n: 'Without Covex' },
];

const P = 'mt-4 text-[16px] leading-[1.7] text-[#e6e8ed] light:text-slate-700';
const A = 'text-kaspa-green underline-offset-4 hover:underline light:text-teal-700';

function H2({ id, children }) {
  return (
    <h2 id={id} data-focus-fragment="" tabIndex={-1} className="scroll-mt-28 mt-14 max-w-3xl h-page text-white light:text-slate-900">
      {children}
    </h2>
  );
}

const PATH_STEPS = [
  ['Write or import', 'Use Build for SilverScript, experimental Argent or raw scripts. Enter the constructor values for your contract.'],
  ['Compile and test', 'Inspect the script and try both a valid spend and a failure with sample data. A successful simulation does not guarantee network acceptance.'],
  ['Review & Fund', 'Save the recovery files first. For supported scripts, check the network, amount, fee, change and spending conditions before approving the deposit.'],
  ['Design in Studio', 'After node acceptance, Studio opens the funded workspace. You can edit while confirmation is pending.'],
  ['Publish', 'Preview the page and check the public files. Once the funding output is verified, approve the publication record separately with one signature.'],
];

const RESULT_ROWS = [
  ['Required signatures', 'Check which keys the covenant accepts and how many distinct signers must agree.'],
  ['Agreement', 'Some rules require identical values. Others allow a range and specify how to combine the observations.'],
  ['Challenge window', 'A proposed result may be open to a challenge. Check who can object, what evidence they need and when the window closes.'],
  ['Backup signers and bonds', 'A dispute may require a second set of signers. Check whether a challenger must lock a bond and when they can reclaim it.'],
  ['Refund deadline', 'If the result is still unresolved, check whether a refund path exists, who can use it and where the funds go.'],
  ['DAA score and UTC', 'For deadlines set by DAA score, Kaspa enforces the score specified in the covenant. The UTC time is an estimate and can change as the network advances.'],
];

export default function Readme() {
  return (
    <div data-covex-document="readme" className="cx-readme relative pb-24">
      <div className="mx-auto w-full max-w-5xl px-5 sm:px-8">
        <header className="max-w-3xl pt-10 sm:pt-14">
          <p className="mb-4 text-[12px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">How Covex works</p>
          <h1 className="h-display text-white light:text-slate-900">
            Money that follows its own <span className="text-kaspa-green light:text-teal-700">rules</span>.
          </h1>
          <p className="lede mt-5 max-w-2xl">
            A Covex event is a covenant on Kaspa with an interface around it. The covenant holds the KAS and decides who can move it. The interface is how people take part.
          </p>
          <div className="mt-6">
            <Link to="/build" className="cx-btn cx-btn-mint">Build your own Covenant</Link>
          </div>
          <Link to="/roadmap" className={A + " mt-3 inline-flex min-h-11 items-center"}>What’s next for Covex</Link>
        </header>

        <div className="doc-entry mt-8 max-w-[40rem]">
          <p className="mb-3 text-[12px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">Start here</p>
          <IntentPaths />
        </div>

        <nav className="mt-10 flex max-w-3xl flex-wrap gap-x-5 gap-y-1" aria-label="On this page">
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#${s.id}`} className="inline-flex min-h-11 items-center text-[14px] text-[#c5cad3] hover:text-white light:text-slate-600">{s.n}</a>
          ))}
        </nav>

        <div className="max-w-[40rem]">
          <section>
            <H2 id="idea">An event is a covenant with an interface</H2>
            <p className={P}>
              A covenant is a set of spending rules locked onto coins on Kaspa. Once KAS sits under those rules, Kaspa itself checks every spend against them. No person, and not Covex, can move the coins any other way or change the rules later.
            </p>
            <p className={P}>
              A participant prepares a transaction that satisfies a spending path and submits it for validation. A deadline alone does not trigger a payment. Covex never decides an outcome, holds your signing keys or initiates a payment. It never broadcasts a settlement on its own.
            </p>
          </section>

          <section>
            <H2 id="path">From code to publication</H2>
            <p className={P}>
              Start in <Link to="/build" className={A}>Build</Link>. See the <Link to="/opcodes" className={A}>Opcode reference</Link> for instruction details. Use <Link to="/design" className={A}>Logic Studio</Link> for editable spending paths. Open <Link to="/studio" className={A}>Studio</Link> to draft the interface locally without a wallet or return to a funded project.
            </p>
            <ol className="cx-tiles mt-6">
              {PATH_STEPS.map(([t, d]) => (
                <li key={t} className="py-4">
                  <h3 className="text-[16px] font-semibold text-white light:text-slate-900">{t}</h3>
                  <p className="mt-1 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">{d}</p>
                </li>
              ))}
            </ol>
            <p className={P}>
              The event URL identifies the publication. Save the funding transaction ID, output index and redeem script separately. A published page cannot replace recovery records.
            </p>
          </section>

          <section>
            <H2 id="explore">How Explore is ordered</H2>
            <p className={P}>
              Explore shows eligible public listings in tier order, from MAX to PRO, Builder and Free. Within each tier, more locked KAS ranks higher. Ties go to the newer project, then follow the order returned by the index. Search and saved items keep that order. Tier prices are on <Link to="/pricing" className={A}>Pricing</Link>.
            </p>
            <p className={P}>
              Hidden and unlisted events may still hold KAS. A listing is a view of indexed data. If a card disappears, check the last known output and any successor on Kaspa. A change in visibility cannot spend a coin.
            </p>
          </section>

          <section>
            <H2 id="playing">Taking part in an event</H2>
            <p className={P}>
              To join with Covex Wallet, review the action, recipients, amounts and network fee before signing. Some games give you a move key kept in your browser, so each move is signed in the page without a wallet prompt. A move key can only sign coins of that event, never your wallet coins.
            </p>
            <p className={P}>
              Some covenants let anyone submit a transaction to close a round after its deadline. Check the required inputs and fees before submitting.
            </p>
          </section>

          <section>
            <H2 id="details">Details: what the code really does</H2>
            <p className={P}>
              Open Details to compare the published rules, exact script bytes and interface files where available. In Verification, check the creator signature and file hashes separately. A successful check alone cannot show whether you can spend a coin.
            </p>
            <p className={P}>
              The panel looks the same on every event and never takes the event's colours, so you can compare events fairly. A creator's own comments show only as a note marked as not checked.
            </p>
          </section>

          <section>
            <H2 id="results">Results from outside the chain</H2>
            <p className={P}>
              For a price or match score, an event may rely on external signers. Kaspa can verify their signatures against the covenant. It cannot verify that they reported the correct result.
            </p>
            <p className={P}>
              Before participating, open Details and check which settlement rules the covenant actually enforces.
            </p>
            <dl className="cx-tiles cx-tiles-2 mt-6">
              {RESULT_ROWS.map(([t, d]) => (
                <div key={t} className="py-4">
                  <dt className="text-[15px] font-semibold text-white light:text-slate-900">{t}</dt>
                  <dd className="mt-1 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">{d}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section>
            <H2 id="cosign">Co-signing a transaction</H2>
            <p className={P}>
              A treasury might require two of three signers to approve a payment. Open the shared link or file in <Link to="/cosign" className={A}>Co-sign</Link>. Compare the spend ID with the other signers and review which inputs and outputs your signature covers.
            </p>
            <p className={P}>
              Check the recipients, amounts, change and fee before signing in Covex Wallet. Pass the updated file to the next signer privately. Once all requirements are met, review and submit the transaction.
            </p>
          </section>

          <section>
            <H2 id="sites">Event interfaces, live data and chat</H2>
            <p className={P}>
              The creator supplies the interface. Covex displays it in an isolated frame. Supported actions go through a limited interface and still require wallet approval. Inspect the actual outputs in the wallet, especially if a page promises a refund.
            </p>
            <p className={P}>
              A price, countdown or score can help explain an event. Only the evidence checked by the script affects a spend. For eligible events, choose Remix to inspect the code and create your own local draft.
            </p>
            <p className={P}>
              Some events offer chat on Kaspa. Each message costs a network fee. Anyone can read open messages.
              Direct messages are encrypted, but the event interface sees the text you type.
            </p>
          </section>

          <section>
            <H2 id="fees">Fees</H2>
            <p className={P}>
              Drafting and testing a rule moves no KAS. Check network fees and any payment to the creator in the transaction preview. Paid placement is optional and its benefits lapse after the validity period. See <Link to="/pricing" className={A}>Pricing</Link>.
            </p>
          </section>

          <section>
            <H2 id="outlive">If Covex goes away</H2>
            <p className={P}>
              Save the recovery kit, current outpoint and redeem script before you need them. Check the supported paths in <Link to="/recover" className={A}>Recover funds</Link>. An offline tool still needs the required signatures, evidence and transaction context. A public source archive alone cannot recover a coin.
            </p>
            <p className={P}>
              Before you put KAS into any event, read the <Link to="/risk" className={A}>Risk Disclosure</Link>. To learn about the network itself, start with <Link to="/kaspa" className={A}>What is Kaspa</Link>, and for the technical design read the <Link to="/whitepaper" className={A}>Whitepaper</Link>.
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}
