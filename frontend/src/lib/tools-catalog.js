import { EXTRA_PAGE_BLOCKS } from './puckCatalogExtra.jsx';
import { STUDIO_TOOL_ROWS } from './studioTools.jsx';

/**
 * Tools Palette catalog.
 *
 * Two flat arrays that drive the Tools Palette UI:
 *
 *   LOGIC_PRIMITIVES: the 12 covenant logic kinds shipped by EnforcedDeploy.jsx
 *     (kept in sync with its KINDS array). Each entry routes into the Sandbox at
 *     the logic phase preselected. The `reality` label is the ENFORCEMENT TRUTH
 *     for that primitive and must match the EnforcedDeploy tile copy and the
 *     server-derived enforcement_reality:
 *       - "consensus-enforced"  the Kaspa script itself enforces the spend
 *         conditions; no off-chain co-signer is required.
 *       - "oracle-cosigned"     the script is a 2-of-2 of (configured outcome key,
 *         party). The chain enforces that both signatures are present, while the
 *         configured key holder decides which branch it co-signs.
 *       - "metadata"            (unused here, reserved for entries whose spend
 *         path is not script-enforced and is recorded as data only).
 *
 *   PAGE_BLOCKS: the Studio tool set (studioTools.jsx). LEGACY_PAGE_BLOCKS lists the older
 *     blocks that stay registered only so a saved page still renders. Before the tool set,
 *     PAGE_BLOCKS was every component registered in puckConfig.jsx, grouped by
 *     category so the palette can show them under headings. These are dragged
 *     into the Studio sidebar; the palette itself does not insert them, so
 *     `insertHint` is a static instruction string.
 *
 * Honesty rules applied to every one-liner:
 *   - No "trustless", "non-custodial", or "on-chain ZK" claims.
 *   - Outcome-key primitives say exactly which configured signature the script requires.
 *   - Demo-wallet primitives say so.
 *   - A one-liner that names a hash algorithm must name the one the redeem builder in
 *     backend/src/covenant_builder.rs actually emits. The hashlock one-liner said SHA256
 *     while redeem_hashlock emits OpBlake2b, which is spend-blocking copy: a reader who
 *     trusts it computes the wrong preimage and cannot move their own funds. Pinned by
 *     __tests__/toolsCatalogHashOpcode.test.js against the builder source.
 */

export const LOGIC_PRIMITIVES = [
  {
    id: 'singlesig',
    name: 'Single-key',
    oneLiner: 'A single key signs to spend. The simplest lock.',
    reality: 'consensus-enforced',
    exampleId: null,
    route: '/sandbox?phase=logic&kind=singlesig',
  },
  {
    id: 'hashlock',
    name: 'Hashlock',
    oneLiner: 'Reveal a preimage P where blake2b256(P) equals the committed hash, plus a signature. The HTLC building block.',
    reality: 'consensus-enforced',
    exampleId: null,
    route: '/sandbox?phase=logic&kind=hashlock',
  },
  {
    id: 'timelock',
    name: 'Timelock',
    oneLiner: 'Spendable only after the DAA score passes the unlock point. Vesting and dispute windows.',
    reality: 'consensus-enforced',
    exampleId: null,
    route: '/sandbox?phase=logic&kind=timelock',
  },
  {
    id: 'multisig',
    name: 'Multisig (m-of-n)',
    oneLiner: 'Release requires the required set of keys. Your wallet signs from Build.',
    reality: 'consensus-enforced',
    exampleId: null,
    route: '/sandbox?phase=logic&kind=multisig',
  },
  {
    id: 'htlc',
    name: 'HTLC (atomic swap)',
    oneLiner: 'Receiver claims by revealing a secret. The sender refunds after a timelock.',
    reality: 'consensus-enforced',
    exampleId: null,
    route: '/sandbox?phase=logic&kind=htlc',
  },
  {
    id: 'channel',
    name: 'State channel',
    oneLiner: 'Both keys close it. The funder refunds after a timelock. No resolver signature.',
    reality: 'consensus-enforced',
    exampleId: null,
    route: '/sandbox?phase=logic&kind=channel',
  },
  {
    id: 'deadman',
    name: "Dead-man's switch",
    oneLiner: 'The owner spends at any time. The heir spends after the timelock.',
    reality: 'consensus-enforced',
    exampleId: null,
    route: '/sandbox?phase=logic&kind=deadman',
  },
  {
    id: 'relative_timelock',
    name: 'Relative timelock (CSV)',
    oneLiner: 'Spendable only after the funds have aged a relative number of blocks (BIP68). Node rejects an early spend.',
    reality: 'consensus-enforced',
    exampleId: null,
    route: '/sandbox?phase=logic&kind=relative_timelock',
  },
  {
    id: 'timedecay',
    name: 'Time-decaying multisig',
    oneLiner: '2 of 2 named keys spend now. 1 of 2 spends after the deadline. Fund it on Build. Spend it on Recover.',
    reality: 'consensus-enforced',
    exampleId: null,
    route: '/sandbox?kind=timedecay',
  },
  {
    id: 'oracle_enforced',
    name: 'Oracle-enforced',
    oneLiner: 'A 2-of-2 of a configured outcome key and the winner. The DAG requires both signatures; inspect who controls the configured key and how the outcome is determined.',
    reality: 'oracle-cosigned',
    exampleId: null,
    route: '/sandbox?phase=logic&kind=oracle_enforced',
  },
  {
    id: 'oracle_escrow',
    name: 'Resolver escrow',
    oneLiner: 'A two-side amount released only on the branch the configured outcome key co-signs. Covex does not deploy this lock.',
    reality: 'oracle-cosigned',
    exampleId: null,
    route: '/sandbox?phase=logic&kind=oracle_escrow',
  },
  {
    id: 'market',
    name: 'Conditional Outcome',
    oneLiner: 'Bind the YES and NO hashes. The revealed secret lets that side\'s key spend. A silent resolver refunds after a delay.',
    reality: 'consensus-enforced',
    exampleId: null,
    route: '/sandbox?phase=logic&kind=binary_oracle_select',
  },
];

const INSERT_HINT = 'Drag from the Studio sidebar';

// Blocks a page saved before the tool set may still use. They stay registered so that page
// renders. They are not offered in the tool list, and nothing starts a page from them.
const LEGACY_ROWS = [
  // Hero
  {
    id: 'Hero',
    name: 'Hero (text)',
    oneLiner: 'Headline, subheading, and a primary call to action.',
    category: 'Hero',
    insertHint: INSERT_HINT,
  },
  {
    id: 'HeroImage',
    name: 'Hero (image)',
    oneLiner: 'Hero layout with an https image or platform placeholder beside the copy.',
    category: 'Hero',
    insertHint: INSERT_HINT,
  },
  {
    id: 'CTABanner',
    name: 'CTA Banner',
    oneLiner: 'Wide accented band with a single call to action.',
    category: 'Hero',
    insertHint: INSERT_HINT,
  },
  {
    id: 'BoardGrid',
    name: 'Board',
    oneLiner: 'An empty grid with editable squares, piece shapes, and piece colours. A picture on the page. The redeem script decides a release.',
    category: 'Media',
    insertHint: INSERT_HINT,
  },
  // ── Transparency: the blocks that state what is NOT proven ──
  {
    id: 'ReleaseCondition',
    name: 'Release condition (live)',
    oneLiner: 'Reads the redeem script and states in plain words who can release the funds and when.',
    category: 'Honesty',
    insertHint: INSERT_HINT,
  },
  {
    id: 'DisclosurePanel',
    name: 'Disclosure panel (live)',
    oneLiner: 'Shows what the creator has explained about this covenant, and which questions they have not answered.',
    category: 'Honesty',
    insertHint: INSERT_HINT,
  },
  {
    id: 'TimelockProgress',
    name: 'Timelock progress (live)',
    oneLiner: 'Progress from the funding DAA score to the committed unlock score, with the blocks still to go.',
    category: 'Live data',
    insertHint: INSERT_HINT,
  },
  {
    id: 'VerifyIt',
    name: 'Verify it yourself (live)',
    oneLiner: 'Tells a visitor how to check the covenant address against the redeem script, without trusting the page.',
    category: 'Honesty',
    insertHint: INSERT_HINT,
  },
  {
    id: 'StatBanner',
    name: 'Big Stat',
    oneLiner: 'A row of headline figures, supports live tokens like {{pool_total}}.',
    category: 'Hero',
    insertHint: INSERT_HINT,
  },

  // Live data
  {
    id: 'AnimatedCounter',
    name: 'Animated Counter (live)',
    oneLiner: 'A single live figure that animates as the value changes.',
    category: 'Live data',
    insertHint: INSERT_HINT,
  },
  {
    id: 'OddsBar',
    name: 'Split Bar (live)',
    oneLiner: 'YES vs NO shares as a split bar driven by live pool data.',
    category: 'Live data',
    insertHint: INSERT_HINT,
  },
  {
    id: 'OddsHighlightCard',
    name: 'Highlight Card (live)',
    oneLiner: 'Large card showing the leading side and its share of the pool.',
    category: 'Live data',
    insertHint: INSERT_HINT,
  },
  {
    id: 'PoolMeter',
    name: 'Progress Meter (live)',
    oneLiner: 'Total locked KAS as a filled meter against a configured target.',
    category: 'Live data',
    insertHint: INSERT_HINT,
  },
  {
    id: 'ActivityFeed',
    name: 'Activity Feed (live)',
    oneLiner: 'Recent on-chain actions for this covenant: deposits, claims, returns.',
    category: 'Live data',
    insertHint: INSERT_HINT,
  },
  {
    id: 'Leaderboard',
    name: 'Leaderboard (live)',
    oneLiner: 'Largest amounts on this record.',
    category: 'Live data',
    insertHint: INSERT_HINT,
  },
  {
    id: 'PoolChart',
    name: 'Pool Chart (live)',
    oneLiner: 'YES vs NO pool over time as a stacked area chart.',
    category: 'Live data',
    insertHint: INSERT_HINT,
  },
  {
    id: 'Countdown',
    name: 'Countdown',
    oneLiner: 'Counts down to {{settle_at}} or any configured timestamp.',
    category: 'Live data',
    insertHint: INSERT_HINT,
  },
  {
    id: 'StatRow',
    name: 'Stats Row (live)',
    oneLiner: 'A compact row of label-and-value pairs, supports live tokens.',
    category: 'Live data',
    insertHint: INSERT_HINT,
  },

  // Content
  {
    id: 'Heading',
    name: 'Heading',
    oneLiner: 'A single heading line at H1 through H4.',
    category: 'Content',
    insertHint: INSERT_HINT,
  },
  {
    id: 'Paragraph',
    name: 'Paragraph',
    oneLiner: 'A plain paragraph of body copy. No markdown.',
    category: 'Content',
    insertHint: INSERT_HINT,
  },
  {
    id: 'RichText',
    name: 'Rich Text (markdown)',
    oneLiner: 'Markdown body copy rendered through the platform sanitizer (no raw HTML reaches the DOM).',
    category: 'Content',
    insertHint: INSERT_HINT,
  },
  {
    id: 'BulletList',
    name: 'Ruled lines',
    oneLiner: 'A simple bulleted list of plain-text items.',
    category: 'Content',
    insertHint: INSERT_HINT,
  },
  {
    id: 'FAQItem',
    name: 'FAQ Item',
    oneLiner: 'A single question and answer pair.',
    category: 'Content',
    insertHint: INSERT_HINT,
  },
  {
    id: 'Accordion',
    name: 'Accordion / FAQ',
    oneLiner: 'A list of collapsible question and answer panels.',
    category: 'Content',
    insertHint: INSERT_HINT,
  },
  {
    id: 'Tabs',
    name: 'Tabs',
    oneLiner: 'Tabbed sections of text content.',
    category: 'Content',
    insertHint: INSERT_HINT,
  },
  {
    id: 'Timeline',
    name: 'Timeline / Roadmap',
    oneLiner: 'A vertical timeline of dated events.',
    category: 'Content',
    insertHint: INSERT_HINT,
  },
  {
    id: 'ProcessFlow',
    name: 'Process flow (horizontal)',
    oneLiner: 'Numbered horizontal steps with connectors; stacks on mobile.',
    category: 'Content',
    insertHint: INSERT_HINT,
  },
  {
    id: 'Testimonials',
    name: 'Quotes / Testimonials',
    oneLiner: 'A row of quoted testimonials with attribution.',
    category: 'Content',
    insertHint: INSERT_HINT,
  },
  {
    id: 'ComparisonTable',
    name: 'Comparison table',
    oneLiner: 'A feature matrix with check/dash cells and a highlighted column.',
    category: 'Content',
    insertHint: INSERT_HINT,
  },
  {
    id: 'FeatureGrid',
    name: 'Feature Grid',
    oneLiner: 'A grid of icon-led feature cards.',
    category: 'Content',
    insertHint: INSERT_HINT,
  },
  {
    id: 'GlowCard',
    name: 'Highlight cards',
    oneLiner: 'Feature cards with an accent border and icon.',
    category: 'Content',
    insertHint: INSERT_HINT,
  },

  // Layout
  {
    id: 'SectionBackground',
    name: 'Section Background',
    oneLiner: 'A wrapper that paints a tinted or gradient background behind nested blocks.',
    category: 'Layout',
    insertHint: INSERT_HINT,
  },
  {
    // Registered in puckConfig and filed under its layout category, but absent from this
    // list, so the palette could never show it and the one-click Add path could never
    // reach it. The parity test in lib/__tests__/toolsCatalogParity.test.js is what now
    // keeps the registry and this catalog describing the same set of blocks.
    id: 'GoldenGrid',
    name: 'Golden Grid (layout)',
    oneLiner: 'Two drop zones proportioned on the golden ratio, or even halves. Stacks on mobile.',
    category: 'Layout',
    insertHint: INSERT_HINT,
  },
  {
    id: 'TwoColumns',
    name: 'Two Columns',
    oneLiner: 'Splits a section into two side-by-side columns of blocks.',
    category: 'Layout',
    insertHint: INSERT_HINT,
  },
  {
    id: 'Spacer',
    name: 'Spacer',
    oneLiner: 'Adds vertical breathing room between blocks.',
    category: 'Layout',
    insertHint: INSERT_HINT,
  },
  {
    id: 'Divider',
    name: 'Divider',
    oneLiner: 'A thin horizontal rule.',
    category: 'Layout',
    insertHint: INSERT_HINT,
  },

  // Actions
  {
    id: 'StakeCTA',
    name: 'Action Button',
    oneLiner: 'A button that opens the lock action. The destination is server-derived, not creator-set. A compiled script does not fund.',
    category: 'Actions',
    insertHint: INSERT_HINT,
  },
  {
    id: 'OpcodeActionBar',
    name: 'Lock actions (opcode-driven)',
    oneLiner: 'Buttons derived from the redeem script opcodes. No opcode, no button. Destination is still server-derived.',
    category: 'Actions',
    insertHint: INSERT_HINT,
  },
  {
    id: 'FeeNotice',
    name: 'Fee Transparency',
    oneLiner: 'A small honest line stating the configured creator fee and loser rebate.',
    category: 'Actions',
    insertHint: INSERT_HINT,
  },

  // Honesty
  {
    id: 'EnforcementBadge',
    name: 'Enforcement Badge',
    oneLiner: 'Static label reflecting the server-derived enforcement reality (consensus-enforced, oracle co-signed, or metadata).',
    category: 'Honesty',
    insertHint: INSERT_HINT,
  },

  // Media
  {
    id: 'ImageBlock',
    name: 'Image',
    oneLiner: 'A single https image with optional caption. Anything not https renders a placeholder.',
    category: 'Media',
    insertHint: INSERT_HINT,
  },
  {
    id: 'Video',
    name: 'Video (YouTube / Vimeo)',
    oneLiner: 'YouTube or Vimeo embed built from the video id (no raw iframe src).',
    category: 'Media',
    insertHint: INSERT_HINT,
  },
  {
    id: 'ImageGallery',
    name: 'Image Gallery',
    oneLiner: 'A grid of https images.',
    category: 'Media',
    insertHint: INSERT_HINT,
  },
  {
    id: 'Carousel',
    name: 'Carousel',
    oneLiner: 'A swipeable carousel of images.',
    category: 'Media',
    insertHint: INSERT_HINT,
  },

  // Social
  {
    id: 'SocialLinks',
    name: 'Social Links',
    oneLiner: 'A row of icon links to social profiles (https only).',
    category: 'Social',
    insertHint: INSERT_HINT,
  },
  {
    id: 'LogoStrip',
    name: 'Logo Strip',
    oneLiner: 'A row of partner or sponsor logos.',
    category: 'Social',
    insertHint: INSERT_HINT,
  },
  {
    id: 'Marquee',
    name: 'Marquee / Ticker',
    oneLiner: 'A horizontally scrolling strip of short text items.',
    category: 'Social',
    insertHint: INSERT_HINT,
  },
  {
    id: 'Footer',
    name: 'Footer',
    oneLiner: 'A simple footer with credit text and optional social links.',
    category: 'Social',
    insertHint: INSERT_HINT,
  },
  {
    id: 'PricingTier',
    name: 'Pricing Tiers',
    oneLiner: 'A pricing card with title, price, bullet features, and a CTA.',
    category: 'Social',
    insertHint: INSERT_HINT,
  },
  ...EXTRA_PAGE_BLOCKS,
];

const TOOL_IDS = new Set(STUDIO_TOOL_ROWS.map((row) => row.id));
export const LEGACY_PAGE_BLOCKS = Object.freeze(LEGACY_ROWS.filter((row) => !TOOL_IDS.has(row.id)));

// The tool list. A page gets content from these and nothing else.
export const PAGE_BLOCKS = STUDIO_TOOL_ROWS;
