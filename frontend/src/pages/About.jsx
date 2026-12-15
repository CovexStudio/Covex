import { Link } from 'react-router-dom';

const PRODUCT_MAP = [
  {
    number: '01',
    label: 'Explore',
    title: 'Live events that hold real KAS.',
    body: 'Every card on Explore is a covenant that still holds KAS, with an event interface its creator built. Paid tiers list first, and within a tier more locked KAS ranks higher. When a covenant is spent, its event leaves Explore.',
  },
  {
    number: '02',
    label: 'Build',
    title: 'Write the rules in SilverScript.',
    body: 'Write your covenant, enter its starting values and compile it. Test every entry on the Kaspa engine before any KAS moves. Made a covenant somewhere else? Claim it in Build with a signed proof and carry on from the same point.',
  },
  {
    number: '03',
    label: 'Studio',
    title: 'Build the event interface around the rules.',
    body: 'Studio is a full workspace: code editor, terminal, live phone and desktop previews, assets, covers, live data and checks. You write every page yourself. Studio has tools, not ready made events.',
  },
  {
    number: '04',
    label: 'Publish',
    title: 'One signature puts it all on Covex.',
    body: 'When everything works, you publish from Studio. Covex Wallet funds the covenant if it has no coin yet, and one signature publishes the code, the interface, the cover and the Details together. Covex gives the event its address and its place on Explore.',
  },
];

const ENFORCEMENT_ROWS = [
  {
    label: 'Kaspa consensus',
    title: 'The covenant settles itself.',
    body: 'Kaspa runs the covenant code on every spend. It decides who can move the KAS, when and where it goes. Covex never decides an outcome and cannot move a coin.',
  },
  {
    label: 'Signers',
    title: 'Outside results need named signers.',
    body: 'When an event depends on something off chain, like a price or a score, the creator names signers. They only sign the result, and the covenant checks their signatures on chain. Creators can ask for several signers, a challenge window, backup signers and a refund deadline.',
  },
  {
    label: 'Details',
    title: 'Every event explains itself.',
    body: 'Covex reads each covenant\'s code and writes its Details panel: what each action needs, who can send it and where the KAS goes. The panel looks the same on every event, so you can compare them fairly.',
  },
];

const STUDIO_FACTS = [
  ['Editor and terminal', 'Write SilverScript, HTML, CSS and script with syntax checks, search across files and a terminal.'],
  ['Live previews', 'See your interface on phone, tablet and desktop side by side as you type.'],
  ['Test bench', 'Run every entry of your covenant on the Kaspa engine with test keys before any KAS moves.'],
  ['Pre-publish checks', 'Studio checks links, contrast, size and phone layout so nothing overlaps or gets cut off.'],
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
            Covex is a studio and a showcase for Kaspa covenants. Creators write the rules in SilverScript, build an event interface around them in Studio and publish both with one signature. Kaspa enforces the rules, and each covenant settles by its own code.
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
                Covex is the studio and the shop window. The rules, the money and the outcome belong to the covenant on Kaspa.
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
                There is no account and nothing pre-made. Reach Studio by compiling and funding a covenant in Build, or by claiming one you made elsewhere. Either way you land in the same workspace.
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
                Building, signing and every covenant action go through Covex Wallet. Tier payments can come from any Kaspa wallet.
              </p>
            </section>

            <section id="indexed" className="scroll-mt-28">
              <H2 kicker="5.">Listed events</H2>
              <p className="mt-4 text-[16px] leading-[1.7] text-[#e6e8ed] light:text-slate-700">
                Only events published through the Studio publish are listed, and only while their covenant holds KAS. A creator cannot hide a live event. To retire one, it is spent through its own rules, and then it leaves Explore.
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
