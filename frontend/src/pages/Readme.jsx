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
    <h2 id={id} className="scroll-mt-28 mt-14 max-w-3xl h-page text-white light:text-slate-900">
      {children}
    </h2>
  );
}

const PATH_STEPS = [
  ['Write or import', 'Use Build for SilverScript, experimental Argent or raw scripts. Enter the constructor values for your contract.'],
  ['Compile and test', 'Inspect the script and try both a valid spend and a failure with sample data. A successful simulation does not guarantee network acceptance.'],
  ['Review & Fund', 'Save the recovery files first. For supported scripts, check the network, amount, fee, change and spending conditions before approving the deposit.'],
  ['Review the funded project', 'Once the node accepts the transaction, check the funding output in Studio. You can edit the page while confirmation is pending.'],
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
    <div className="cx-readme relative pb-24">
      <div className="mx-auto w-full max-w-5xl px-5 sm:px-8">
        <header className="max-w-3xl pt-10 sm:pt-14">
          <p className="mb-4 text-[12px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">How Covex works</p>
          <h1 className="h-display text-white light:text-slate-900">
            From rules to a <span className="text-kaspa-green light:text-teal-700">live event</span>
          </h1>
          <p className="lede mt-5 max-w-2xl">
            A covenant sets the conditions for spending KAS. Covex lets you write those rules and design the page people use to take part. Kaspa checks each transaction against the rules.
          </p>
          <IntentPaths />
        </header>

        <nav className="mt-10 flex max-w-3xl flex-wrap gap-x-5 gap-y-1" aria-label="On this page">
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#${s.id}`} className="inline-flex min-h-11 items-center text-[14px] text-[#c5cad3] hover:text-white light:text-slate-600">{s.n}</a>
          ))}
        </nav>

        <div className="max-w-[40rem]">
          <section>
            <H2 id="idea">An event is a covenant with an interface</H2>
            <p className={P}>
              An event page can change after publication. An edit to the page cannot change the spending rules on an existing output. Open Details on the event to compare the published description with the script.
            </p>
            <p className={P}>
              A participant prepares a transaction that satisfies a spending path and submits it for validation. A deadline alone does not trigger a payment. Covex never decides an outcome, holds your signing keys or initiates a payment. It never broadcasts a settlement on its own.
            </p>
          </section>

          <section>
            <H2 id="path">From code to publication</H2>
            <p className={P}>
              Write the spending rules in <Link to="/build" className={A}>Build</Link> or map out spending paths in <Link to="/design" className={A}>Logic Studio</Link>. The <Link to="/opcodes" className={A}>opcode reference</Link> explains individual instructions.
            </p>
            <p className={P}>
              In <Link to="/studio" className={A}>Studio</Link>, choose <strong>Open by ID</strong> for a funded covenant. To design before funding, choose <strong>New draft</strong> or <strong>Import project</strong>. Local drafts stay in this browser. The Studio link appears in the main menu when you have saved work or an event associated with your connected wallet.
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
              Covex displays Details outside the creator’s page. Creator notes are separate from verification results.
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
              Where chat is available, enabling it requires a wallet signature and a deposit to a chat key in this browser. Each message uses that key and incurs a network fee without another wallet prompt. Messages between two players are encrypted. The timing of each transaction is public.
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
            <Link to="/roadmap" className={A + " mt-3 inline-flex min-h-11 items-center"}>What’s next for Covex</Link>
          </section>
        </div>
      </div>
    </div>
  );
}
