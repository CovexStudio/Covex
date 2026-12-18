import { Link } from 'react-router-dom';
import { ExternalLink } from '../lib/routeIcons.js';


const SECTIONS = [
  { id: 'abstract', n: 'Abstract' },
  { id: 'kaspa', n: 'Kaspa covenants' },
  { id: 'product', n: 'The product' },
  { id: 'spend', n: 'Spend' },
  { id: 'trust', n: 'Trust' },
  { id: 'limits', n: 'Limits' },
  { id: 'next', n: 'What comes next' },
];

const SOURCES = [
  ['PHANTOM GHOSTDAG (Sompolinsky, Wyborski, Zohar, AFT 2021)', 'https://eprint.iacr.org/2018/104'],
  ['The DAG KNIGHT Protocol (Sompolinsky, Sutton, 2022)', 'https://eprint.iacr.org/2022/1494'],
  ['Kaspa covenants design overview (Michael Sutton)', 'https://medium.com/@michaelsuttonil/kaspa-covenants-toccata-hard-fork-outlook-a4d81a40900c'],
  ['Kaspa Improvement Proposals (KIPs)', 'https://github.com/kaspanet/kips'],
  ['KIP-22: Pay-to-Public-Key-Hash via P2SH (draft)', 'https://github.com/kaspanet/kips/blob/kip22/kip-0022.md'],
  ['Crescendo / 10 BPS roadmap', 'https://medium.com/@michaelsuttonil/unveiling-the-crescendo-hard-fork-roadmap-10bps-and-more-6072329e177f'],
  ['SilverScript', 'https://github.com/kaspanet/silverscript'],
  ['rusty-kaspa node & SDK', 'https://github.com/kaspanet/rusty-kaspa'],
  ['kaspa.org/lore', 'https://kaspa.org/lore'],
];

const LIFE = [
  { n: '1', title: 'Write', body: 'A creator writes SilverScript in Build and enters the constructor values: integers, bytes, keys, lists and structs. More contracts can join the same event and pass coins between them.' },
  { n: '2', title: 'Compile and test', body: 'The silverc compiler on the server turns the source into a redeem script and its P2SH lock. The test bench runs each entry on the Kaspa script engine with test keys, across one or several inputs, before any KAS moves.' },
  { n: '3', title: 'Build the interface', body: 'Studio holds the event interface: HTML, CSS, script, media, pages, a cover, an Explore card, live data sources and steps anyone can run. The preview runs the same sandbox visitors get.' },
  { n: '4', title: 'Publish', body: 'One Covex Wallet signature binds the compiled code, the event files, the cover and the Details record, funding the first coin when there is none. The server checks the signature, recompiles the source and refuses anything that does not match the coin on chain.' },
  { n: '5', title: 'Spend', body: 'A visitor or a creator builds a spend through the toolkit. Covex Wallet shows it in plain words and signs. Kaspa accepts the spend only if the redeem script succeeds.' },
];

const TRUST = [
  { n: 'Kaspa', title: 'Consensus', body: 'Holds every coin and runs the redeem script on every spend. It is the only thing that can move KAS and the only judge of an outcome.' },
  { n: 'Covex', title: 'Studio, index and pages', body: 'Compiles, hosts event interfaces, lists events by tier and locked KAS, writes Details and relays signed transactions. It holds no keys, signs nothing for anyone and cannot invent a payee.' },
  { n: 'Signers', title: 'Named in the script', body: 'Keys, secrets, time locks and, where an event needs an outside fact, signers the creator named. Kaspa checks their signatures. It does not check whether what they signed is true.' },
];

function Sequence({ steps, caption }) {
  return (
    <figure className="mt-8 border-t border-white/10 light:border-slate-200" aria-label={caption}>
      <ol className="cx-timeline">
        {steps.map((step) => (
          <li key={step.title} className="py-6">
            <div className="min-w-0">
              <p className="text-[15px] font-semibold text-white light:text-slate-900">{step.title}</p>
              <p className="mt-1 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">{step.body}</p>
            </div>
          </li>
        ))}
      </ol>
      <figcaption className="mt-3 max-w-3xl text-[13px] leading-relaxed text-[#8b919a] light:text-slate-600">{caption}</figcaption>
    </figure>
  );
}

function Roles({ steps, caption }) {
  return (
    <figure className="mt-8 border-t border-white/10 light:border-slate-200" aria-label={caption}>
      <div className="cx-tiles cx-tiles-3">
        {steps.map((step) => (
          <div key={step.title} className="border-b border-white/10 py-6 light:border-slate-200 lg:border-b-0 lg:px-5 lg:first:pl-0 lg:last:pr-0">
            <p className="text-[16px] font-semibold text-white">{step.title}</p>
            <p className="mt-2 text-[14px] leading-relaxed text-[#c5cad3] light:text-slate-700">{step.body}</p>
          </div>
        ))}
      </div>
      <figcaption className="mt-3 max-w-3xl text-[13px] leading-relaxed text-[#8b919a] light:text-slate-600">{caption}</figcaption>
    </figure>
  );
}

function H2({ id, children }) {
  return (
    <h2 id={id} className="scroll-mt-28 max-w-3xl h-page text-white">
      {children}
    </h2>
  );
}

function P({ children }) {
  return (
    <p className="wp-copy mt-4 max-w-3xl text-[16px] leading-[1.7] text-[#e6e8ed] light:text-slate-700 [&_a]:underline-offset-4 hover:[&_a]:underline [&_code]:rounded [&_code]:bg-white/[0.06] [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.88em] [&_code]:text-[#8ef3e0] light:[&_code]:bg-slate-100 light:[&_code]:text-teal-800">
      {children}
    </p>
  );
}

export default function Whitepaper() {
  return (
    <div className="cx-paper relative pb-24">
      <div className="mx-auto w-full max-w-5xl px-5 sm:px-8">
        <header className="cx-paper-head max-w-3xl pt-10 sm:pt-14">
          <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">Whitepaper</p>
          <h1 id="paper-title" className="h-display text-white light:text-slate-900">
            Covenants on <span className="text-kaspa-green light:text-teal-700">Kaspa</span>
          </h1>
          <p className="mt-3 font-mono text-[12px] leading-relaxed text-[#f2f4f7] light:text-slate-500">
            Covex on mainnet after Toccata. Updated 18 December 2026.
          </p>
          <p className="lede mt-5 max-w-2xl">
            How Covex turns SilverScript into live events on Kaspa, and who is
            trusted for what. It is not a token paper, and it describes no protocol
            other than the one Kaspa runs.
          </p>
        </header>

        <div className="mt-8">


          <div className="mt-8 max-w-[40rem] lg:mt-0">
            <section>
              <H2 id="abstract" kicker="1.">{SECTIONS[0].n}</H2>
              <P>
                Covex is a studio and showcase for Kaspa covenants. A creator writes
                spending rules in SilverScript, compiles them to a redeem script locked
                in a pay-to-script-hash (P2SH) output, builds an event interface around them,
                and publishes the code, the interface and its explanation with one signature.
                Kaspa holds the coins and runs the redeem script on every spend. Covex
                never holds keys or funds and never decides an outcome.
              </P>
              <P>
                Studio records publication separately from the transaction that funds
                a covenant. A paid tier can raise an event in Explore for a fixed validity
                period. When placement lapses, the script and locked funds are unchanged.
                This paper traces a rule from source to spend and identifies which
                decisions depend on a wallet, participant or external signer.
              </P>
            </section>

            <section>
              <H2 id="kaspa" kicker="2.">{SECTIONS[1].n}</H2>
              <P>
                Kaspa is a proof-of-work cryptocurrency whose blocks form a blockDAG,
                not a single chain. Parallel blocks are kept. The live ordering rule
                is GHOSTDAG, a greedy procedure derived from PHANTOM. PHANTOM selects
                a maximum <em>k</em>-cluster of well-connected blocks; finding that
                cluster is NP-hard, so it is not what nodes run. GHOSTDAG approximates
                the same intuition incrementally and is the protocol on mainnet today
                [1]. Kaspa launched on 7 November 2021 with no premine, no insider
                allocation, and no pre-sale. Every circulating coin was mined from
                genesis.
              </P>
              <P>
                Two hard forks are the conditions of this product. Crescendo activated
                on 5 May 2025 at DAA score 110,165,000 (KIP-14). It moved the target
                from 1 block per second to 10 (100 ms target interval) and included
                KIP-10 introspection opcodes. Toccata activated on 30 June 2026 at DAA
                score 474,165,565. It made covenant redeem scripts valid (KIP-17,
                KIP-20, KIP-21). Covex indexes outputs whose DAA score is at or after
                that activation. A P2SH from before Toccata is an ordinary output, not a covenant.
              </P>
              <div className="mt-6 border-t border-white/10 light:border-slate-200 lg:grid lg:grid-cols-2">
                <article className="border-b border-white/10 py-5 light:border-slate-200 lg:border-b-0 lg:border-r lg:pr-8">
                  <p className="font-mono text-[12px] text-[#f2f4f7] light:text-slate-500">5 May 2025, DAA 110,165,000</p>
                  <h3 className="mt-1 text-[17px] font-semibold text-white light:text-slate-900">Crescendo</h3>
                  <p className="mt-2 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">10 blocks per second (KIP-14). KIP-10 introspection opcodes joined the engine, so a script can read the outputs of the spend that runs it.</p>
                </article>
                <article className="py-5 lg:pl-8">
                  <p className="font-mono text-[12px] text-[#f2f4f7] light:text-slate-500">30 June 2026, DAA 474,165,565</p>
                  <h3 className="mt-1 text-[17px] font-semibold text-white light:text-slate-900">Toccata</h3>
                  <p className="mt-2 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">Covenant scripts became valid. The index starts here. Confirmation on Kaspa remains probabilistic. A higher block rate is not deterministic finality.</p>
                </article>
              </div>
              <P>
                Later KIPs extend the script surface without changing the consensus
                order. KIP-17 extended the script engine. KIP-20 gave covenants a
                stable identity. KIP-21 added partitioned sequencing commitments.
                DAGKnight is a later consensus proposal by Sompolinsky and Sutton that
                removes the hardcoded GHOSTDAG parameter <em>k</em> [2]. It is not the
                ordering rule Kaspa runs today. A 100 block-per-second target is a
                separate Kaspa roadmap item for a later hard fork. It is not DAGKnight,
                and it is not live.
              </P>
              <P>
                A Kaspa P2SH lock commits the BLAKE2b digest of the redeem, then
                equality. Spending it requires the redeem bytes and a witness that
                makes those bytes succeed. The node executes the redeem under the
                pinned txscript engine. Covex does not substitute a different engine
                on the public network.
              </P>
              <P>
                KIP-22 (draft, 19 October 2026, Ori Newman) is a wallet convention,
                not a consensus change. It receives to a P2SH of
                <code>{'<P> OP_CHECKSIG'}</code> with BIP44 purpose
                <code>22'</code> and coin type <code>111111'</code>, so the x-only
                public key stays hidden until spend. Ordinary spends still reveal
                that key and remain vulnerable during confirmation. A wallet that
                follows it uses this as the default receive address. It does not replace
                Schnorr with a post-quantum signature.
              </P>
            </section>

            <section>
              <H2 id="product" kicker="3.">{SECTIONS[2].n}</H2>
              <P>
                Creators can assemble spending paths in <Link to="/design">Logic Studio</Link>
                {' '}or compile SilverScript in Build. Studio edits the event interface.
                Explore lists published events. Covex Wallet reviews requests independently
                of the creator’s interface.
              </P>
              <P>
                The SilverScript compiler produces redeem bytes from the source and
                constructor values. Preserve the source version declaration, such as
                {' '}<code>pragma silverscript ^0.1.0;</code>, and record the precise compiler
                build and inputs. The <Link to="/opcodes">opcode reference</Link> distinguishes
                direct compiler output, equivalent expressions and instructions that
                require raw script. A successful compilation alone cannot establish
                that the intended witness will work.
              </P>
              <P>
                A creator can start locally, open an eligible published project through
                Remix or claim a compatible covenant through Build. Remix copies public
                rules and page files into a separate draft. The original coin, permissions
                and approvals stay with the original project.
              </P>
              <Sequence steps={LIFE} caption="From source to live event. Kaspa holds the coin at every step after funding. Covex never holds a key." />
              <P>
                Covex assigns the event its address. There is no standalone page and no
                chosen location. Explore orders events by tier, then by locked KAS, under
                one rule the server enforces for everyone. An event whose covenant holds
                no KAS leaves Explore, and only events published through Studio are listed.
              </P>
            </section>

            <section>
              <H2 id="spend" kicker="4.">{SECTIONS[3].n}</H2>
              <P>
                A spend is a Kaspa transaction whose witness makes the committed redeem
                script succeed. Event interfaces build spends as plans: which covenant coins go
                in, the witness for each, and the outputs. Covex adds wallet coins for the
                fee when needed and hands the plan to Covex Wallet, which reads it back in
                plain words before anything is signed.
              </P>
              <P>
                Wallet support depends on the request, signature type and input data.
                Each signer needs the relevant keys and transaction context. An unsupported
                request must stop before signing. A partly signed spend travels as a link, a file or a
                pending slot on Covex, never with a key, and each signer checks the same
                transaction before adding a signature.
              </P>
              <P>
                Games can give a player a move key kept in the browser. It can sign only
                coins of that event, never a wallet coin. Steps with no signature, such as
                closing a round after a deadline, can be run by anyone; the fee comes out
                of the coin and the covenant decides whether the step is valid.
              </P>
              <P>
                Covex relays a signed transaction to its own Kaspa node, and anyone can
                check it first without sending it. Covex never broadcasts a settlement on
                its own.
              </P>
            </section>

            <section>
              <H2 id="trust" kicker="5.">{SECTIONS[4].n}</H2>
              <P>
                Kaspa consensus enforces signatures, hashes, amounts, time locks and
                covenant state written in the redeem script. It cannot see a price or a
                score. When an event depends on one, the creator names signers in the
                covenant. A signer only signs, the covenant checks the signature with
                checkMsgSig, and Covex knows no signer of its own.
              </P>
              <P>
                Creators can spread that trust. Build writes covenant code for up to seven
                signers with a threshold, agreement within a tolerance, bounds, an earliest
                result, a challenge window in which conflicting signatures stop a result,
                a challenger bond, backup signers and a refund deadline. Each option is
                enforced on chain, and the event's Details shows how its result is settled.
              </P>
              <Roles steps={TRUST} caption="Three roles. Only Kaspa moves the coin. A named signer is only as strong as the script that checks it." />
              <P>
                Covex writes the Details panel of every event from the SilverScript source
                and the compiled script, entry by entry, and says so when it cannot follow
                a line. Event interfaces run in a sandbox on their own origin with no access to
                the wallet, Covex storage or other events. Live data an interface shows is
                fetched by the Covex server from public sources and is for display only.
              </P>
            </section>

            <section>
              <H2 id="limits" kicker="6.">{SECTIONS[5].n}</H2>
              <P>
                Kaspa has no opcode that refuses a spend for being late. Time locks are
                lower bounds, so a challenge stays possible until someone finalizes after
                the window. Signed data is only as honest as its signers. This compiler
                refuses some SilverScript forms, listed in the guide, and each has a plain
                rewrite. Transaction mass limits cap how many coins and outputs fit in one
                spend.
              </P>
              <P>
                Studio shows its size limits as you build, and the compiler limits are listed on{' '}
                <Link to="/opcodes">Opcodes</Link>. Risks for people who put KAS into an
                event are on the <Link to="/risk">Risk Disclosure</Link>.
              </P>
            </section>

            <section>
              <H2 id="next" kicker="7.">{SECTIONS[6].n}</H2>
              <P>
                The goal is simple to state. Anyone can take any covenant Kaspa accepts,
                within its mass limits, and in one place write it, test it, give it a
                interface, publish it with one signature and let people use it safely, while
                Kaspa alone decides where the money goes. Covex will keep following
                SilverScript and Kaspa as the language and the protocol grow.
              </P>
            </section>

            <div className="mt-16 flex flex-wrap gap-x-6">
              <Link to="/sandbox" className="inline-flex min-h-11 items-center text-[15px] font-semibold text-kaspa-green underline-offset-4 hover:underline light:text-teal-700">Build your own Covenant</Link>
              <Link to="/opcodes" className="inline-flex min-h-11 items-center text-[15px] text-[#d7dbe2] underline-offset-4 hover:underline light:text-slate-800">Opcodes</Link>
            </div>

            <section className="mt-24">
              <span className="!normal-case !font-medium !tracking-normal !text-[13px] !text-[#49EACB] kicker">Sources</span>
              <div className="mt-3 flex flex-col">
                {SOURCES.map(([label, url]) => (
                  <a
                    key={url}
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-11 items-center gap-1.5 border-b border-white/[0.06] text-[14px] text-[#d7dbe2] last:border-b-0 hover:text-[#49eacb] light:border-slate-200 light:text-slate-700"
                  >
                    <ExternalLink size={14} className="shrink-0 text-[#49eacb]" />
                    <span className="min-w-0 break-words">{label}</span>
                  </a>
                ))}
              </div>
            </section>

            <p className="mt-6 text-[13px] leading-relaxed text-[#9aa0a8] light:text-slate-600">
              Keys stay in your wallet. Save the script and recovery information separately.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
