import BlockDagViz from '../components/BlockDagViz';
import ToccataStatus from '../components/ToccataStatus';

const ADVANTAGES = [
  { title: 'Parallel blocks, one order', body: 'Miners produce blocks at the same time. Each block names several parents. GHOSTDAG turns that graph into one order, so honest work is kept.' },
  { title: 'Proof of work, live today', body: 'Consensus on Kaspa is still GHOSTDAG. The security argument is the PHANTOM / GHOSTDAG paper. DAGKnight is a later proposal, not the rule the network is using.' },
  { title: '10 blocks per second', body: 'Crescendo activated on 5 May 2025 at DAA 110,165,000 and moved the target from 1 block per second to 10. The target interval is 100 milliseconds. Confirmation stays probabilistic.' },
  { title: 'Two different futures', body: 'DAGKnight is the next consensus proposal, aimed at 25 to 40 millisecond blocks. A 100 block-per-second rate is a separate target Kaspa places on a 2027 hard fork. They are not the same upgrade.' },
];

const STEPS = [
  { n: '1', title: 'Create', body: 'Your wallet builds and signs a UTXO transaction locally. Your keys never leave the device.' },
  { n: '2', title: 'Broadcast', body: 'It is gossiped across the peer-to-peer network and lands in mempools on nodes worldwide.' },
  { n: '3', title: 'Mine', body: 'A miner includes it in a block. At 10 BPS, several blocks are produced in parallel every second.' },
  { n: '4', title: 'Order', body: 'GHOSTDAG merges the parallel blocks into one deterministic order, so honest work stays in the record.' },
  { n: '5', title: 'Confirm', body: 'Confirmation is probabilistic. Kaspa describes a safe confirmation in seconds, where Bitcoin uses about an hour. Deeper burial is the stronger confirmation.' },
];

const TERMS = [
  { title: 'k parameter', body: 'Sets how wide the blue set may be. Crescendo raised k from 18 to 124 so the higher block rate stays inside the security bound.' },
  { title: 'Blue and red sets', body: 'Blue blocks carry the order. Red blocks remain valid and still record work, with less influence on the order.' },
  { title: 'Confirmation', body: 'A transaction is confirmed when reordering it would take an infeasible amount of work. That depth is a probability, not a clock striking zero.' },
];

const NEXT = [
  { kicker: 'Next consensus', title: 'DAGKnight', body: 'KIP-2 is still Proposed. It is a parameterless protocol from the GHOSTDAG authors: confirmation can follow the network as it is, instead of a latency picked in advance. kaspa.org/lore aims the hard fork at 25 to 40 millisecond blocks, and at netsplit-resilient proof of work. An older public target of the end of Q3 2026 passed without activation. There is no new date. GHOSTDAG still orders blocks.' },
  { kicker: 'Later rate', title: '100 blocks per second', body: 'kaspa.org/lore places a 10 millisecond block time on a 2027 hard fork. That is about 100 blocks per second. Lore says it would likely need changes to how miners point at DAG tips, and more node work. It is not a feature of DAGKnight, and it is not an activated parameter.' },
  { kicker: 'During a split', title: 'Progress, not only safety', body: 'Lore says DAGKnight can keep transactions that were confirmed before a netsplit final, but it does not let new transactions confirm while the split lasts. The 2027 writing on that page aims at practical progress with payment channels and hashrate-adaptive finality windows. That work is described, not shipped.' },
  { kicker: 'Apps, not consensus', title: 'vProgs stay in construction', body: 'kaspa.org/build calls the vProgs runtime a source of patterns, not a stable external API. Full vProgs are a future direction for shared mutable state. Covenants, which you compile on Build, are the live path for one protected state that advances one step at a time.' },
  { kicker: 'Discussion only', title: 'A covenant clock that does not speed up', body: 'In early November 2026 Michael Sutton floated a script-visible clock that stays at 10 ticks per second even if the block rate rises. It is an early discussion. No KIP has been accepted, and Kaspa has not changed the clock.' },
  { kicker: 'Node, after the tag', title: 'Commits past v2.1.0', body: 'The latest release is still rusty-kaspa v2.1.0, 22 September 2026. Master has moved since then, including chunked sync and signing limits, but those commits are not a tagged release until the project cuts one.' },
];

const PAPERS = [
  { title: 'Kaspa lore: shipped, and next', subtitle: 'The project page that separates the live 10 block-per-second network and Toccata from DAGKnight and the 2027 rate target.', href: 'https://kaspa.org/lore' },
  { title: 'PHANTOM and GHOSTDAG', subtitle: 'Sompolinsky, Wyborski and Zohar. The 2018 consensus paper for the protocol Kaspa runs today.', href: 'https://eprint.iacr.org/2018/104.pdf' },
  { title: 'DAGKnight', subtitle: 'The 2022 parameterless generalization of GHOSTDAG. Research and a proposed hard fork. It does not order Kaspa blocks today.', href: 'https://eprint.iacr.org/2022/1494.pdf' },
  { title: 'Kaspa BlockDAG: Formal Performance & Security Analysis', subtitle: 'Peresini, Sompolinsky, et al. (2023). Analysis of throughput, security bounds and attack resistance of the deployed GHOSTDAG system.', href: 'https://eprint.iacr.org/2023/1479' },
  { title: 'SPECTRE: Serialization of Proof-of-work Events', subtitle: 'Sompolinsky, Lewenberg & Zohar (2016). The earlier inclusive protocol that influenced all later BlockDAG work.', href: 'https://eprint.iacr.org/2016/1159.pdf' },
  { title: 'Inclusive Block Chain Protocols', subtitle: 'Lewenberg, Sompolinsky & Zohar (2015). The paper that introduced the idea of rewarding all honest work instead of discarding orphans.', href: 'https://eprint.iacr.org/2015/1139.pdf' },
  { title: 'The GHOST Protocol', subtitle: 'Sompolinsky & Zohar (2013). The original Greedy Heaviest Observed SubTree idea that eventually became GHOSTDAG.', href: 'https://eprint.iacr.org/2013/881.pdf' },
  { title: 'KIP-14: The Crescendo Hardfork', subtitle: 'Michael Sutton. Status Active. The 1 to 10 block-per-second change and the parameter rescaling that goes with it.', href: 'https://github.com/kaspanet/kips/blob/master/kip-0014.md' },
  { title: 'KIP-17: Covenants and improved scripting', subtitle: 'The covenant script design: extended introspection, byte and arithmetic ops, and how the Rust node validates them. Live with Toccata.', href: 'https://github.com/kaspanet/kips/blob/master/kip-0017.md' },
  { title: 'KIP-22: Pay-to-Public-Key-Hash via P2SH', subtitle: 'Draft, 19 October 2026. Ori Newman. A wallet convention that hides the public key until spend. Not a consensus change and not a post-quantum signature.', href: 'https://github.com/kaspanet/kips/blob/kip22/kip-0022.md' },
  { title: 'Rusty Kaspa', subtitle: 'The Rust node. v2.1.0 (22 September 2026) is the current release. Consensus stays GHOSTDAG at 10 blocks per second.', href: 'https://github.com/kaspanet/rusty-kaspa/releases/tag/v2.1.0' },
];

const SPECS = [
  { label: 'Block interval', value: '100 ms', sub: 'Target time per block since Crescendo' },
  { label: 'Block rate', value: '10 BPS', sub: 'Live since 5 May 2025, DAA 110,165,000' },
  { label: 'Next consensus', value: 'DAGKnight', sub: 'Not activated. Target discussed at 25 to 40 ms blocks' },
  { label: 'Later rate', value: '100 BPS', sub: 'A 2027 target on kaspa.org/lore, separate from DAGKnight' },
  { label: 'Max supply', value: '~28.7B KAS', sub: 'Schedule total. Circulating is lower. Node ceiling is 29 billion' },
  { label: 'Consensus', value: 'GHOSTDAG', sub: 'Proof of work. k is 124 after Crescendo. DAGKnight is not live' },
  { label: 'Hash algorithm', value: 'kHeavyHash', sub: 'Heavy hash and matrix multiply' },
  { label: 'Launch', value: '7 Nov 2021', sub: 'No premine, no pre-sale, no insider allocation' },
  { label: 'Confirmation', value: 'Seconds', sub: 'Probabilistic. Lore compares it with Bitcoin hour-scale confirmation' },
  { label: 'Node', value: 'v2.1.0', sub: 'Released 22 September 2026. Toccata spend rules unchanged' },
  { label: 'Covenants', value: 'Toccata', sub: 'Kaspa Script since 30 June 2026. SilverScript compiles to it' },
  { label: 'KIP-22 receive', value: 'P2PKH via P2SH', sub: 'Draft 19 October 2026. Hides the public key until spend. Not a post-quantum signature' },
  { label: 'Pruning', value: '~30 hours', sub: 'Pruning depth 1,080,000 blocks after Crescendo' },
  { label: 'Covenant DAA', value: '474,165,565', sub: 'Toccata activation. Covex does not index covenants below it' },
];

const RESOURCES = [
  { title: 'Kaspa lore', desc: 'The current official account: 10 blocks per second, Toccata live, DAGKnight next, 100 BPS in 2027', href: 'https://kaspa.org/lore' },
  { title: 'Build on Kaspa', desc: 'Docs, the node release, SilverScript, and the line between covenants and vProgs', href: 'https://kaspa.org/build' },
  { title: 'Toccata developer guide', desc: 'The Kaspa programmability stack: covenants, sequencing, SilverScript, and what is still moving', href: 'https://docs.kaspa.org/toccata' },
  { title: 'Programmability overview', desc: 'Choose covenants or Based apps before writing anything', href: 'https://docs.kaspa.org/programmability' },
  { title: 'Kaspa home', desc: 'The fair-launch proof and the project front door', href: 'https://kaspa.org' },
  { title: 'Publications', desc: "The project's list of papers", href: 'https://kaspa.org/publications/' },
  { title: 'Developments', desc: 'Protocol work in progress, kept separate from what has already activated', href: 'https://kaspa.org/developments/' },
  { title: 'Explorer', desc: 'Blocks, transactions and addresses', href: 'https://explorer.kaspa.org' },
  { title: 'Rusty Kaspa', desc: 'The Rust node. Consensus, RPC, and the UTXO index', href: 'https://github.com/kaspanet/rusty-kaspa' },
  { title: 'KIPs', desc: 'The proposal process. KIP-14 is the 10 block-per-second fork. KIP-17 is the covenant script. KIP-22 is the hidden-key receive convention', href: 'https://github.com/kaspanet/kips' },
  { title: 'Covex Wallet', desc: 'Hosted Kaspa wallet. Send and receive KAS, KIP-22 hidden-key receive, and sign any https page you approve', href: 'https://wallet.covex.studio' },
  { title: 'Python SDK', desc: 'Native Python bindings. kaspa.org/build calls the v2.1.0 package Production/Stable. SilverScript support there is still experimental', href: 'https://github.com/kaspanet/kaspa-python-sdk' },
  // REMOVED: an "Official Web Wallet" card pointing at wallet.kaspa.org, a
  // host that does not exist. NXDOMAIN on the local resolver, on 8.8.8.8 and
  // on 1.1.1.1, and curl could not open a connection, while kaspa.org itself
  // resolves from the same shell. The whole card was clickable, so it could
  // only ever deliver a browser DNS error. Nothing replaces it: this page
  // links the ecosystem's own pages, and there is no wallet entry point on a
  // resolvable host to point at. Pinned by deadExternalHosts.test.js.
  { title: 'Kaspa Research', desc: 'The forum for protocol, consensus, and KIP discussion', href: 'https://research.kas.pa' },
];

function H2({ children }) {
  return (
    <h2 className="h-page text-white light:text-slate-900">
      {children}
    </h2>
  );
}

function Prose({ children }) {
  return <p className="mt-4 text-[16px] leading-[1.7] text-[#d7dbe2] light:text-slate-700">{children}</p>;
}

export default function WhatIsKaspaPage() {
  return (
    <div className="relative pb-24">
      <article className="mx-auto w-full max-w-3xl px-5 sm:px-8">
        <header className="pt-10 sm:pt-14">
          <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.22em] text-kaspa-green light:text-teal-700">Kaspa</p>
          <h1 className="h-display text-white light:text-slate-900">
            A <span className="text-kaspa-green light:text-teal-700">BlockDAG</span> that can hold a covenant
          </h1>
          <p className="lede mt-5 max-w-2xl">
            Kaspa is proof of work. Parallel blocks stay in the record, and GHOSTDAG orders them. Kaspa has run at 10 blocks per second since Crescendo on 5 May 2025. Toccata, on 30 June 2026 at DAA 474,165,565, made covenant spending rules valid. That is the chain Covex indexes. DAGKnight is the next consensus proposal. It is not the protocol running today.
          </p>
          <div className="mt-4 flex flex-wrap gap-x-2">
            <a href="https://kaspa.org/lore" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 px-3 py-1 rounded-full text-[13px] text-[#d7dbe2] hover:text-white">kaspa.org/lore</a>
            <a href="https://docs.kaspa.org/toccata" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 px-3 py-1 rounded-full text-[13px] text-[#d7dbe2] hover:text-white">Toccata guide</a>
            <a href="https://github.com/kaspanet/rusty-kaspa" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 px-3 py-1 rounded-full text-[13px] text-[#d7dbe2] hover:text-white">rusty-kaspa</a>
          </div>
        </header>

        <figure className="mt-10">
          <BlockDagViz />
          <figcaption className="mt-3 max-w-3xl text-[13px] leading-relaxed text-[#9aa0a8] light:text-slate-600">
            Parallel blocks and the GHOSTDAG selected chain. Every block names several parents, so honest work is kept. The brighter path is the selected-parent chain. This drawing is a model of the rule, not a live feed of Kaspa.
          </figcaption>
        </figure>

        <section>
          <H2>What is Kaspa?</H2>
          <Prose>
            Kaspa is a proof-of-work network whose blocks form a blockDAG. Several blocks can be mined in the same moment, and the protocol orders them instead of discarding the ones that lost a race. The live ordering rule is GHOSTDAG. Kaspa launched on 7 November 2021 with no premine, no insider allocation, and no pre-sale. Every coin in circulation was mined from genesis.
          </Prose>
          <Prose>
            The research line runs through GHOST, SPECTRE, and PHANTOM, led by Yonatan Sompolinsky and collaborators. The Rust rewrite of the node, funded by a community grant of 100 million KAS, is what made the 10 block-per-second rate possible. Kaspa's own account of that history is on <a href="https://kaspa.org/lore" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-[#49EACB] hover:underline">kaspa.org/lore</a>.
          </Prose>
          <Prose>
            A higher block rate here comes from keeping parallel blocks. Fast inclusion is not the same thing as finality.
          </Prose>
        </section>

        <section>
          <H2>The BlockDAG advantage</H2>
          <div className="mt-4">
            {ADVANTAGES.map((item) => (
              <div key={item.title} className="border-b border-white/10 py-4 light:border-slate-200">
                <h3 className="text-[16px] font-semibold text-white light:text-slate-900">{item.title}</h3>
                <p className="mt-1 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">{item.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section>
          <H2>The life of a transaction</H2>
          <Prose>
            A transaction is created, broadcast, mined, ordered, and confirmed. Creating and broadcasting work like Bitcoin. The blockDAG changes how blocks are ordered.
          </Prose>
          <ol className="mt-2 border-t border-white/10 light:border-slate-200">
            {STEPS.map((step) => (
              <li key={step.title} className="py-3">
                <div>
                  <p className="text-[15px] font-semibold text-white light:text-slate-900">{step.title}</p>
                  <p className="mt-1 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">{step.body}</p>
                </div>
              </li>
            ))}
          </ol>
          <p className="mt-4 text-[14px] leading-relaxed text-[#9aa0a8] light:text-slate-600">
            The confirmation sentence follows <a href="https://kaspa.org/lore" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-[#49EACB] hover:underline">kaspa.org/lore</a>. Fast inclusion still leaves a short reorg window.
          </p>
        </section>

        <section>
          <H2>GHOSTDAG, the ordering rule</H2>
          <Prose>
            GHOSTDAG is the ordering protocol that turns the blockDAG into one sequence.
            Every block names several parents. GHOSTDAG selects a blue set that carries the order, and honest work outside that set still counts. After Crescendo the width parameter k is 124, up from 18 at the old 1 block-per-second rate.
          </Prose>
          <div className="mt-2">
            {TERMS.map((term) => (
              <div key={term.title} className="border-b border-white/10 py-4 light:border-slate-200">
                <h3 className="text-[15px] font-semibold text-white light:text-slate-900">{term.title}</h3>
                <p className="mt-1 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">{term.body}</p>
              </div>
            ))}
          </div>
          <p className="mt-4 text-[13px] leading-relaxed text-[#9aa0a8] light:text-slate-600">
            The GHOST idea is Sompolinsky and Zohar, 2013. GHOSTDAG is the parameterized protocol Kaspa runs today. The k figure is the post-Crescendo consensus parameter.
          </p>
        </section>

        <section>
          <H2>What is live, and what is next</H2>
          <Prose>
            Kaspa's own lore page separates three things that are easy to mash together. Crescendo and Toccata have activated. DAGKnight has not. The 100 block-per-second idea is a later target, not a feature of DAGKnight.
          </Prose>
          <div className="mt-4 border-t border-white/10 text-[15px] leading-relaxed text-[#c5cad3] light:border-slate-200 light:text-slate-700">
            <p className="border-b border-white/10 py-4 light:border-slate-200"><span className="font-semibold text-white light:text-slate-900">Crescendo, live.</span> 5 May 2025, DAA 110,165,000. KIP-14 moved the network from 1 to 10 blocks per second, with sampled difficulty, storage mass, and the first transaction-introspection opcodes (KIP-10). The Rust node release is rusty-kaspa v1.0.0.</p>
            <p className="border-b border-white/10 py-4 light:border-slate-200"><span className="font-semibold text-white light:text-slate-900">Toccata, live.</span> 30 June 2026, DAA 474,165,565. Covenant spending rules, covenant identity, and sequencing commitments. SilverScript v1.0.0 compiles that logic down to Kaspa Script. Kaspa also describes native proof checks on this fork. Covex does not ship a prover.</p>
            <p className="border-b border-white/10 py-4 light:border-slate-200"><span className="font-semibold text-white light:text-slate-900">DAGKnight, not live.</span> The 2022 paper is a parameterless generalization of GHOSTDAG. Kaspa describes the coming hard fork as aiming at 25 to 40 millisecond blocks, and as still ahead of the live network. GHOSTDAG is what orders blocks today.</p>
            <p className="border-b border-white/10 py-4 light:border-slate-200"><span className="font-semibold text-white light:text-slate-900">100 blocks per second, a 2027 target.</span> kaspa.org/lore places a 10 millisecond block time on a 2027 hard fork, and says that rate would likely need further changes to how miners point at DAG tips, plus more node work. It is not an activated parameter.</p>
          </div>
          <Prose>
            Builder docs draw a second line. Covenants fit asset rules and one protected state that advances one step at a time. Based apps, and the fuller vProgs direction, are for shared mutable state. Kaspa's build page calls the vProgs runtime a source of patterns, not yet a stable external API. Covex is on the covenant side of that line.
          </Prose>
          <p className="mt-2 flex flex-wrap gap-x-5 text-[15px]">
            <a href="https://kaspa.org/lore" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-[#49EACB] hover:underline">kaspa.org/lore</a>
            <a href="https://eprint.iacr.org/2022/1494.pdf" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-[#49EACB] hover:underline">DAGKnight paper</a>
            <a href="https://docs.kaspa.org/programmability" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-[#49EACB] hover:underline">Programmability guide</a>
          </p>
        </section>

        <section>
          <H2>What is coming, and what is only planned</H2>
          <Prose>
            Kaspa names the next consensus change and a later rate target. Neither has an activation score on Kaspa. A discussion is not a fork.
          </Prose>
          <div className="mt-2">
            {NEXT.map((item) => (
              <div key={item.title} className="border-b border-white/10 py-4 light:border-slate-200">
                <p className="text-[13px] text-[#8b919a] light:text-slate-500">{item.kicker}</p>
                <h3 className="mt-1 text-[16px] font-semibold text-white light:text-slate-900">{item.title}</h3>
                <p className="mt-1 text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">{item.body}</p>
              </div>
            ))}
          </div>
          <p className="mt-2 flex flex-col text-[15px]">
            <a href="https://kaspa.org/lore" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-[#49EACB] hover:underline">Lore: DAGKnight and 2027</a>
            <a href="https://kaspa.org/features" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-[#49EACB] hover:underline">Features: responsive consensus</a>
            <a href="https://github.com/kaspanet/kips/blob/master/kip-0002.md" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-[#49EACB] hover:underline">KIP-2 DAGKnight</a>
            <a href="https://github.com/kaspanet/vprogs" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-[#49EACB] hover:underline">vProgs repository</a>
          </p>
        </section>

        <section>
          <H2>kHeavyHash and mining</H2>
          <h3 className="mt-4 text-[16px] font-semibold text-white light:text-slate-900">kHeavyHash</h3>
          <Prose>
            kHeavyHash is Kaspa's proof-of-work function: a heavy hash combined with matrix multiplication, shaped with optical mining hardware in mind. ASICs for it mine the network today.
          </Prose>
          <Prose>
            The design hope was a wider set of manufacturers than Bitcoin and Ethereum mining settled into. That hope is not a result the protocol can prove.
          </Prose>
          <h3 className="mt-6 text-[16px] font-semibold text-white light:text-slate-900">Fair launch and the schedule</h3>
          <Prose>
            Kaspa opened on 7 November 2021 with no premine, no founder allocation, and no pre-sale. The early months paid a flat reward. From May 2022 the chromatic schedule takes over.
          </Prose>
          <Prose>
            Each month the reward is multiplied by one half to the power of 1/12, a drop of about 5.6 percent, so a year is a smooth halving rather than Bitcoin's four-year step. The per-second issuance did not change when Crescendo multiplied the block rate by ten. The per-block reward was divided by ten instead.
          </Prose>
          <Prose>
            The summed supply is about 28.7 billion KAS, and the node refuses amounts at the 29 billion ceiling. The exact total is an estimate from the schedule, not one constant in the code. Emission runs into the 2050s.
          </Prose>
        </section>

        <section>
          <H2>SilverScript and covenants</H2>
          <Prose>
            SilverScript is a compiler. It turns covenant logic written in a high-level language into Kaspa Script, which the node checks. The current release is v1.0.2, tagged 23 November 2026; v1.0.0 came out on 9 September 2026. Kaspa's build page still calls the toolchain early, and says to read the current release and audit status before treating it as finished production tooling. Some builders write in Argent, which compiles to SilverScript. On Covex you write SilverScript in Build. Build compiles it with the pinned compiler that verifies every published event, compiles it once more on v1.0.2 and tells you whether the two agree byte for byte. Then you build the event interface in Studio. A covenant made somewhere else can be claimed in Build and follows the same path.
          </Prose>
          <h3 className="mt-6 text-[16px] font-semibold text-white light:text-slate-900">What the chain enforces</h3>
          <Prose>
            A covenant is a spending rule that carries state forward. Crescendo brought the KIP-10 introspection opcodes. Toccata brought the wider script (KIP-17), covenant IDs (KIP-20), and sequencing commitments (KIP-21). KIP-22 is a draft wallet convention that hides the public key until spend; it is not a new opcode. One protected state advances one valid step at a time. The script budget is about 300 KB, and the state has to fit inside that budget with the code. Docs: covenants when the product is asset rules. Based apps when many people must change one shared state at once.
          </Prose>
          <h3 className="mt-6 text-[16px] font-semibold text-white light:text-slate-900">What Covex does</h3>
          <Prose>
            Covex indexes the lock and hosts the page you write for it. Build compiles your SilverScript. The lock is a Kaspa output. Consensus checks the spend.
          </Prose>
          <p className="mt-2 flex flex-col text-[15px]">
            <a href="https://github.com/kaspanet/silverscript" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-[#49EACB] hover:underline">SilverScript compiler</a>
            <a href="https://github.com/kaspanet/kips/blob/master/kip-0017.md" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-[#49EACB] hover:underline">KIP-17 covenant script</a>
            <a href="https://docs.kaspa.org/programmability/covenants" target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-[#49EACB] hover:underline">Covenants guide</a>
          </p>
        </section>

        <section>
          <H2>Papers</H2>
          <ul className="mt-4 border-t border-white/10 light:border-slate-200">
            {PAPERS.map((paper) => (
              <li key={paper.href} className="border-b border-white/10 light:border-slate-200">
                <a href={paper.href} target="_blank" rel="noreferrer" className="block py-3">
                  <span className="text-[15px] font-medium text-white light:text-slate-900">{paper.title}</span>
                  <span className="mt-1 block text-[14px] leading-relaxed text-[#9aa0a8] light:text-slate-600">{paper.subtitle}</span>
                </a>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[13px] leading-relaxed text-[#9aa0a8] light:text-slate-600">
            Prefer the paper, the KIP or kaspa.org over a recap.
          </p>
        </section>

        <section>
          <H2>Network specifications</H2>
          <div className="mt-4">
            <ToccataStatus />
          </div>
          <dl className="mt-4 border-t border-white/10 light:border-slate-200">
            {SPECS.map((spec) => (
              <div key={spec.label} className="grid gap-1 border-b border-white/10 py-3 light:border-slate-200 sm:grid-cols-[9.5rem_8.5rem_minmax(0,1fr)] sm:items-baseline sm:gap-4">
                <dt className="text-[14px] text-[#8b919a] light:text-slate-500">{spec.label}</dt>
                <dd className="font-mono text-[14px] text-white light:text-slate-900">{spec.value}</dd>
                <dd className="text-[14px] leading-relaxed text-[#c5cad3] light:text-slate-700">{spec.sub}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-4 text-[13px] leading-relaxed text-[#9aa0a8] light:text-slate-600">
            Sources: kaspa.org/lore and kaspa.org/build, the rusty-kaspa v2.1.0 release of 22 September 2026, KIP-14 and KIP-17, the Crescendo and Toccata activation records, docs.kaspa.org, and the post-Crescendo consensus parameters (k 124, pruning depth 1,080,000). Confirmation is probabilistic. A price is not part of this page.
          </p>
        </section>

        <section>
          <H2>Official resources</H2>
          <ul className="mt-4 border-t border-white/10 light:border-slate-200">
            {RESOURCES.map((item) => (
              <li key={item.href} className="border-b border-white/10 light:border-slate-200">
                <a href={item.href} target="_blank" rel="noreferrer" className="block py-3">
                  <span className="text-[15px] font-medium text-white light:text-slate-900">{item.title}</span>
                  <span className="mt-1 block text-[14px] leading-relaxed text-[#9aa0a8] light:text-slate-600">{item.desc}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      </article>
    </div>
  );
}
