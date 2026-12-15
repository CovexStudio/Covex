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
  ['Write', 'Write your covenant in SilverScript in Build and enter its starting values. Lists, keys, amounts and grouped values all work.'],
  ['Compile and test', 'Compile it, then run every entry on the Kaspa engine with test keys, one coin or several at once, before any KAS moves.'],
  ['Build the interface', 'Open Studio and build the event interface, its pages, its cover and its Explore card with your own code, files and live data.'],
  ['Publish', 'Publish from Studio. Covex Wallet funds the covenant if it has no coin yet, and one signature puts the code, the interface, the cover and the Details on Covex together.'],
];

const RESULT_ROWS = [
  ['Several signers', 'Up to 7 signer keys, and you choose how many must agree. The same signer never counts twice.'],
  ['Agreement', 'Signers can be asked for the exact same value, or values within a tolerance, settled on the middle, lowest, highest or average value.'],
  ['Challenge window', 'A posted result waits a number of DAA before anyone can make it final. Signers who signed a different value can stop it in that time.'],
  ['Backup signers and bond', 'A stopped result can go to a second set of signers or refund everyone. A challenger can be asked to lock a bond.'],
  ['Refund deadline', 'If no result is final by a DAA score, anyone can send the refund.'],
];

export default function Readme() {
  return (
    <div className="cx-readme relative pb-24">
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
            <Link to="/sandbox" className="cx-btn cx-btn-mint">Build your own Covenant</Link>
          </div>
        </header>

        <div className="mt-8 max-w-[40rem]">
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
              The creator writes the rules and builds the interface. The covenant settles itself: when its conditions are met, anyone can send the spend it allows, and Kaspa accepts it. Covex never decides an outcome, never holds a key, cannot move a coin and never broadcasts a settlement on its own.
            </p>
          </section>

          <section>
            <H2 id="path">One way onto Covex</H2>
            <p className={P}>
              Every event is published the same way, by everyone, through Studio. There are two ways in. Take the full route in Build: write, compile and fund a covenant, then open Studio. Or, if you already made a covenant elsewhere, claim it in Build with a signed proof, and you land in Studio in the same state.
            </p>
            <ol className="cx-tiles cx-tiles-num mt-6">
              {PATH_STEPS.map(([t, d]) => (
                <li key={t} className="py-4">
                  <h3 className="text-[16px] font-semibold text-white light:text-slate-900">{t}</h3>
                  <p className="mt-1 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">{d}</p>
                </li>
              ))}
            </ol>
            <p className={P}>
              Covex gives the event its address. You never pick a location, and there is no standalone page. The coin stores 35 bytes: aa, the 32 byte blake2b of the redeem script, and 87. The wallet signature that spends the coin is 66 bytes. Publishing the page is a different signature and does not spend the coin. Every opcode the compiler knows is on <Link to="/opcodes" className={A}>Opcodes</Link>.
            </p>
          </section>

          <section>
            <H2 id="explore">How Explore is ordered</H2>
            <p className={P}>
              Explore lists every published event whose covenant still holds KAS. Events on a paid tier come first, MAX, then PRO, then Builder, then Free, and within each tier the event with more KAS locked ranks higher. The same rule applies to everyone and is enforced by the server. Tier prices are on <Link to="/pricing" className={A}>Pricing</Link>.
            </p>
            <p className={P}>
              A creator cannot hide or unlist a live event. When a covenant is spent and holds no KAS, its event and cover leave Covex. An old event is retired by spending it through its own rules.
            </p>
          </section>

          <section>
            <H2 id="playing">Taking part in an event</H2>
            <p className={P}>
              Connect Covex Wallet to join. Before anything is signed, the wallet shows in plain words what the spend does, where the KAS goes and the network fee. Some games give you a move key kept in your browser, so each move is signed in the page without a wallet prompt. A move key can only sign coins of that event, never your wallet coins.
            </p>
            <p className={P}>
              Some steps of an event need no signature at all, such as closing a round after its deadline. Any visitor can run a step that is due, the fee comes out of the coin, and the covenant decides whether it is valid.
            </p>
          </section>

          <section>
            <H2 id="details">Details: what the code really does</H2>
            <p className={P}>
              Every event has a Details panel that Covex writes from the covenant code and the coins on chain, with no effort from the creator. It says, action by action, who can send it, how many signatures it needs, which signed data or proof it takes, which time lock it waits for and where the KAS goes. When Covex cannot follow a line of code, it says so instead of guessing.
            </p>
            <p className={P}>
              The panel looks the same on every event and never takes the event's colours, so you can compare events fairly. A creator's own comments show only as a note marked as not checked.
            </p>
          </section>

          <section>
            <H2 id="results">Results from outside the chain</H2>
            <p className={P}>
              Kaspa cannot see a price or a match score. When an event depends on one, the creator names signers in the covenant. A signer only signs the result. The covenant checks the signature on chain and pays out by its own rules. Covex knows no signer of its own and has no link to any of them.
            </p>
            <p className={P}>
              To guard against a wrong result, creators can turn on these options in Build. Every event that uses them shows a card called How the result is settled in its Details.
            </p>
            <dl className="cx-tiles cx-tiles-2 mt-6">
              {RESULT_ROWS.map(([t, d]) => (
                <div key={t} className="border-b border-white/10 py-4 light:border-slate-200">
                  <dt className="text-[15px] font-semibold text-white light:text-slate-900">{t}</dt>
                  <dd className="mt-1 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">{d}</dd>
                </div>
              ))}
            </dl>
            <p className={P}>
              Times show as a DAA score with a UTC estimate, because Kaspa counts time in DAA.
            </p>
          </section>

          <section>
            <H2 id="cosign">Spends that need several people</H2>
            <p className={P}>
              Escrows, shared treasuries and two-player games can need signatures from more than one person. One person builds the spend and signs their part in Covex Wallet, then passes it on as a link or a file. Each other signer opens it, reads the same plain-words review and adds only their own signature. Once enough signatures are in, anyone can send it. Keys never travel.
            </p>
          </section>

          <section>
            <H2 id="sites">Event interfaces, live data and chat</H2>
            <p className={P}>
              An event interface is the creator's own code. It runs sealed inside the event page: it can never reach your wallet, your keys, other events or Covex itself, and it talks to Covex only through a small toolkit. Covex adds the locked KAS, the share link and the Details into the interface's own design.
            </p>
            <p className={P}>
              Interfaces can show live figures, such as a KAS price from a public source, a countdown or recent moves on chain. Shown data is for display only. It never decides an outcome; only the covenant does.
            </p>
            <p className={P}>
              Players can chat inside an event. Messages are sent on Kaspa and sealed so only the people in the chat can read them.
            </p>
          </section>

          <section>
            <H2 id="fees">Fees</H2>
            <p className={P}>
              Building, testing and publishing on Covex is free. Every transaction pays a small Kaspa network fee. If an event takes a fee, its creator wrote it into the covenant, and Details shows how much and who gets it. Covex earns from paid placement tiers, which are optional; see <Link to="/pricing" className={A}>Pricing</Link>.
            </p>
          </section>

          <section>
            <H2 id="outlive">If Covex goes away</H2>
            <p className={P}>
              Your coins never depend on Covex. They sit on Kaspa under their covenant. With the covenant's script and the keys or secrets it asks for, you can spend a coin you hold from <Link to="/recover" className={A}>Recover funds</Link> or from the offline tool, with no event interface at all.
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
