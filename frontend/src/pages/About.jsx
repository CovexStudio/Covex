import { Link } from 'react-router-dom';

const PRODUCT_MAP = [
  {
    number: '01',
    label: 'Explore',
    title: 'See what the Kaspa community has built.',
    body: 'Open an event to see how it works. Check the rules, current coin and transaction history in Details before participating. Paid placement affects the order of listings.',
  },
  {
    number: '02',
    label: 'Build',
    title: 'Choose a spending rule or write your own.',
    body: 'Start in Guided mode, combine conditions visually or write SilverScript in Build. Try a valid spend and a case that should fail. Use only sample values for simulations.',
  },
  {
    number: '03',
    label: 'Studio',
    title: 'Build the event interface around the rules.',
    body: 'Edit the page, preview it at different sizes and design screens for each stage of the event. Remix an eligible project to start from a local copy with its own rules and interface.',
  },
  {
    number: '04',
    label: 'Publish',
    title: 'Review the publication and the funding separately.',
    body: 'The creator signs the publication record. Funding a new covenant requires a separate transaction. Check the amount, destination, change and fee in the wallet before approving.',
  },
];

const ENFORCEMENT_ROWS = [
  {
    label: 'Kaspa consensus',
    title: 'Kaspa checks each spend.',
    body: 'A transaction must supply the signatures, data and outputs the script requires. Someone must still construct and submit it. Reaching a deadline alone moves no KAS.',
  },
  {
    label: 'Signers',
    title: 'An external result depends on its signers.',
    body: 'A price or score needs a source outside Kaspa. Check which public keys the script accepts, how many must sign and whether a refund path exists if they never respond.',
  },
  {
    label: 'Details',
    title: 'Compare the interface with the spending rule.',
    body: 'Look for published source, compiled bytes and interface files. A matching hash confirms the bytes you received. Older events may lack a source file, an action map or complete history.',
  },
];

const STUDIO_FACTS = [
  ['Editor and terminal', 'Write SilverScript, HTML, CSS and script with syntax checks, search across files and a terminal.'],
  ['Live previews', 'See your interface on phone, tablet and desktop side by side as you type.'],
  ['Test bench', 'Compare spending paths with temporary keys. Check failures as well as successes.'],
  ['Pre-publish checks', 'Check links, contrast and layout. Inspect the result on a phone before publishing.'],
];

const SECTIONS = [
  { id: 'product', n: 'The product' },
  { id: 'enforcement', n: 'Enforcement' },
  { id: 'studio', n: 'Studio' },
  { id: 'wallet', n: 'Wallet' },
  { id: 'indexed', n: 'Indexed' },
];

function H2({ id, children }) {
  return (
    <h2 id={id} className="scroll-mt-28 max-w-3xl h-page text-white">
      {children}
    </h2>
  );
}

export default function AboutPage() {
  return (
    <div className="cx-about relative pb-24">
      <div className="mx-auto w-full max-w-5xl px-5 sm:px-8">
        <header className="max-w-3xl pt-10 sm:pt-14">
          <h1 className="h-display text-white light:text-slate-900">
            Write the rules. Build the interface. <span className="text-kaspa-green light:text-teal-700">Publish with one signature.</span>
          </h1>
          <p className="lede mt-5 max-w-2xl">
            Design a covenant, test who can spend it and create an interface people can use. Publishing records the work with one signature. Funding puts KAS under the spending rules.
          </p>
          <nav className="cx-hero-flow mt-7" aria-label="Where to start">
            <Link to="/" className="cx-flow-step"><b>Explore</b><span>Covenants on Kaspa</span></Link>
            <Link to="/sandbox" className="cx-flow-step"><b>Build</b><span>Write and compile</span></Link>
            <Link to="/studio" className="cx-flow-step"><b>Studio</b><span>Design the interface</span></Link>
          </nav>
        </header>

        <div className="mt-10">
          <div className="mt-8 max-w-[40rem] lg:mt-0">
            <section>
              <H2 id="product" kicker="1.">What each part does</H2>
              <ol className="cx-tiles cx-tiles-num mt-6">
                {PRODUCT_MAP.map((item) => (
                  <li key={item.number} className="py-5">
                    <div className="min-w-0">
                      <p className="text-[13px] text-[#8b919a] light:text-slate-500">{item.label}</p>
                      <h3 className="mt-1 text-[16px] font-semibold leading-snug text-white light:text-slate-900">{item.title}</h3>
                      <p className="mt-2 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">{item.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </section>

            <section>
              <H2 id="enforcement" kicker="2.">Who enforces what</H2>
              <p className="mt-4 text-[16px] leading-[1.7] text-[#e6e8ed] light:text-slate-700">
                A page describes an action. The wallet asks for approval. Kaspa checks the transaction against the rules of the coin being spent.
              </p>
              <div className="cx-tiles cx-tiles-accent mt-6">
                {ENFORCEMENT_ROWS.map((row) => (
                  <article key={row.label} className="border-b border-white/10 py-5 light:border-slate-200">
                    <p className="text-[13px] text-[#8b919a] light:text-slate-500">{row.label}</p>
                    <h3 className="mt-1 text-[16px] font-semibold text-white light:text-slate-900">{row.title}</h3>
                    <p className="mt-2 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">{row.body}</p>
                  </article>
                ))}
              </div>
            </section>

            <section>
              <H2 id="studio" kicker="3.">Studio is where you build.</H2>
              <p className="mt-4 text-[16px] leading-[1.7] text-[#e6e8ed] light:text-slate-700">
                There is no account required to explore a design. Start a <Link className="underline" to="/design">practice project</Link>, write a contract in Build or open an existing workspace in <Link className="underline" to="/studio">Studio</Link>.
              </p>
              <dl className="cx-tiles cx-tiles-2 mt-6">
                {STUDIO_FACTS.map(([term, detail]) => (
                  <div key={term} className="border-b border-white/10 py-4 light:border-slate-200">
                    <dt className="text-[15px] font-semibold text-white light:text-slate-900">{term}</dt>
                    <dd className="mt-1 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">{detail}</dd>
                  </div>
                ))}
              </dl>
            </section>

            <section>
              <H2 id="wallet" kicker="4.">Covex Wallet signs. Covex never holds keys.</H2>
              <p className="mt-4 text-[16px] leading-[1.7] text-[#e6e8ed] light:text-slate-700">
                Covex Wallet keeps its encrypted vault on your device, on its own web address, apart from every event. Each spend opens a plain-words review of what it does, where the KAS goes and the fee before you sign. Private keys never reach Covex servers.
              </p>
              <p className="mt-4 text-[16px] leading-[1.7] text-[#e6e8ed] light:text-slate-700">
                You can draft and simulate without a wallet. Connect Covex Wallet to approve a supported spend. Tier payments can come from any Kaspa wallet.
              </p>
            </section>

            <section id="indexed" className="scroll-mt-28">
              <H2 kicker="5.">Listed events</H2>
              <p className="mt-4 text-[16px] leading-[1.7] text-[#e6e8ed] light:text-slate-700">
                Listing and funding are separate. A missing event card does not prove that a coin was spent. Keep the transaction ID, output index, script and recovery information so you can check the coin independently.
              </p>
              <p className="mt-4 text-[16px] leading-[1.7] text-[#e6e8ed] light:text-slate-700">
                Want the full picture? <Link to="/readme" className="text-kaspa-green underline-offset-4 hover:underline">How Covex works</Link> walks through an event from start to finish.
              </p>
            </section>

            <section className="mt-12 border-t border-white/10 pt-8 light:border-slate-200">
              <Link to="/sandbox" className="mt-2 inline-flex min-h-11 items-center text-[15px] text-[#d7dbe2] underline-offset-4 hover:underline light:text-slate-800">
                Build your own Covenant
              </Link>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
