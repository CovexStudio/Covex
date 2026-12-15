import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Render } from '@measured/puck';
import { BADGE_TEXT } from './enforcement-palette.js';
import { puckConfig } from './puckConfig.jsx';
import { renderSafeMarkdown } from './safeMarkdown.js';
import { safePuckData } from './puckSafe.js';

// Server-render creator-authored data through Puck's <Render> with mock live metadata,
// the SAME path the public covenant page uses. Proves blocks render real DOM, honesty
// labels are correct, and the theme-aware .cvx-* surfaces are emitted (they flip
// in light mode via .light overrides in covexPuck.css).
const LIVE = {
  name: 'Test Covenant', status: 'Active', network: 'mainnet',
  amount_kaspa: 1234, total_locked: '1,234 KAS', tx_count: 7,
  fee_pct: 2, rebate_pct: 1, pool_total: 1234, pool_yes: 800, pool_no: 434,
  odds_yes: '1.50', odds_no: '2.80', kickoff: '', settle_at: '', timelock: '',
  oracle_pubkey: '', creator: 'kaspa:q', actions: [], pool: { total: 1234 }, odds: {},
};

function renderPage(data, live = LIVE) {
  return renderToStaticMarkup(
    <Render config={puckConfig} data={safePuckData(data, puckConfig)} metadata={{ live }} />
  );
}

describe('creator page server rendering', () => {
  it('replaces a stale waiting line once the server says the event settled', () => {
    const html = renderPage({
      root: { props: {} },
      content: [{
        type: 'Countdown',
        props: {
          id: 'clock',
          title: 'Observation',
          targetDate: '2020-01-01T00:00:00Z',
          endedText: 'Waiting for the named attestor reveal.',
        },
      }],
    }, { ...LIVE, event_lifecycle: 'settled' });
    expect(html).toContain('Settled on-chain');
    expect(html).not.toContain('Waiting for the named attestor reveal.');
  });

  it('keeps the creator line while the server is still awaiting a result', () => {
    const html = renderPage({
      root: { props: {} },
      content: [{
        type: 'Countdown',
        props: {
          id: 'clock',
          title: 'Observation',
          targetDate: '2020-01-01T00:00:00Z',
          endedText: 'Waiting for the named attestor reveal.',
        },
      }],
    }, { ...LIVE, event_lifecycle: 'awaiting_resolution' });
    expect(html).toContain('Waiting for the named attestor reveal.');
  });

  it('renders authored blocks with live data and safe markup', () => {
    const html = renderPage({
      root: { props: { accentColor: '#49EACB' } },
      content: [
        { type: 'HeroImage', props: { id: 'hero', title: '{{name}}', subtitle: 'Now {{status}}' } },
        { type: 'EnforcementBadge', props: { id: 'badge' } },
        { type: 'RichText', props: { id: 'copy', markdown: 'Built for this covenant.' } },
      ],
    });
    expect(html).toContain('Test Covenant');
    expect(html).toContain('Built for this covenant.');
    expect(html).toMatch(/cvx-(title|body|panel|muted|footer|cta-title|accent-)/);
    expect(html).not.toMatch(/<script/i);
  });

  it('renders an unknown published block without throwing', () => {
    const html = renderPage({
      root: { props: {} },
      content: [{ type: 'DoesNotExist', props: { id: 'gone', title: 'x' } }],
    });
    expect(html).toContain('data-studio-block="unknown"');
    expect(html).toContain('DoesNotExist');
    expect(html).not.toMatch(/<script/i);
  });

  it('hides CoverStage chips whose live tokens have nothing to show', () => {
    const html = renderPage({
      root: { props: {} },
      content: [{
        type: 'CoverStage',
        props: {
          id: 'cover',
          kicker: 'On Kaspa',
          title: '{{name}}',
          subtitle: 'The script decides.',
          aLabel: 'Locked',
          aValue: '{{total_locked}}',
          bLabel: 'Status',
          bValue: '{{status}}',
          cLabel: 'DAA',
          cValue: '{{tip_daa}}',
        },
      }],
    });
    expect(html).toContain('Test Covenant');
    expect(html).toContain('1,234 KAS');
    expect(html).toContain('Active');
    expect(html).not.toContain('{{tip_daa}}');
    expect(html).not.toMatch(/<small[^>]*>DAA<\/small>/);
  });

  it('renders the new site-builder blocks without script tags', () => {
    const html = renderPage({
      root: { props: { motion: 'gentle' } },
      content: [
        { type: 'BentoGrid', props: { id: 'bento', aTitle: 'Lock', aBody: 'Script', bTitle: 'Page', bBody: 'Studio' } },
        { type: 'GradientHeading', props: { id: 'grad', title: '{{name}}', lead: 'A heading' } },
        { type: 'DaaGuide', props: { id: 'daa', title: 'Time on this lock' } },
        { type: 'StatsBand', props: { id: 'band', aLabel: 'Locked', aValue: '{{total_locked}}' } },
      ],
    }, { ...LIVE, timelock: 564601909, deployed_daa: 564000000, daa_score: 564000000 });
    expect(html).toContain('cvx-bento');
    expect(html).toContain('cvx-gradient-heading');
    expect(html).toContain('Time on this lock');
    expect(html).toContain('1,234 KAS');
    expect(html).toContain('data-motion="gentle"');
    expect(html).not.toMatch(/<script/i);
  });

  it('renders a ticket board and marks the connected wallet seat', () => {
    const seats = Array.from({ length: 50 }, (_, i) => ({
      index: i,
      sold: i < 2,
      yours: i === 1,
      preview: i === 1 ? 'kaspa:qpt7...' : (i === 0 ? 'kaspa:qznd...' : ''),
    }));
    const html = renderPage({
      root: { props: {} },
      content: [{ type: 'TicketBoard', props: { id: 'hall', title: 'The hall', emptyText: 'empty', ctaLabel: 'Buy' } }],
    }, {
      ...LIVE,
      raffle: {
        seats, filled: 2, tickets: 50, open: 48, yours: [2], ticketKas: 1, lockedKas: 4,
      },
    });
    expect(html).toContain('data-ticket-board="1"');
    expect(html).toContain('data-ticket-filled="2"');
    expect(html).toContain('data-ticket-count="50"');
    expect(html).toContain('You hold seat 02');
    expect(html).toContain('data-ticket-state="yours"');
    expect(html).toContain('Last taken, seat 02');
    expect(html).toContain('4 KAS locked');
    expect(html).not.toMatch(/<script/i);
  });

  it('renders switch, outcome, type, and section tools', () => {
    const html = renderPage({
      root: { props: {} },
      content: [
        { type: 'SwitchBoard', props: { id: 'sw', title: 'The switch', helper: 'Arm it.' } },
        { type: 'OutcomeBoard', props: { id: 'out', title: 'Choose a path', yesLabel: 'YES', noLabel: 'NO', refundLabel: 'Refund' } },
        { type: 'TypeBlock', props: { id: 'ty', text: '{{name}}', role: 'title', align: 'left' } },
        { type: 'SectionBand', props: { id: 'sec', eyebrow: 'Section', title: 'A band', lead: 'Lead', tone: 'kaspa' } },
        { type: 'ButtonRow', props: { id: 'br', aLabel: 'Open', aAction: 'interact', bLabel: '', bAction: 'interact', cLabel: '', cAction: 'interact' } },
      ],
    });
    expect(html).toContain('data-switch-board="1"');
    expect(html).toContain('data-outcome-board="1"');
    expect(html).toContain('Arm a switch');
    expect(html).toContain('Choose a path');
    expect(html).toContain('A band');
    expect(html).toContain('Test Covenant');
    expect(html).not.toMatch(/<script/i);
  });

  it('renders a names board without treating taken names as a listing', () => {
    const html = renderPage({
      root: { props: {} },
      content: [{ type: 'NamesBoard', props: { id: 'nm', title: 'Inscribe .k domain', helper: 'Look up a name.', ctaLabel: 'Inscribe' } }],
    }, {
      ...LIVE,
      creator_addr: 'kaspa:qzy92k0zrazjjlahckaqlkt00xavrlr6kmms4fxtwm95adrsphmjv2wd2eszv',
    });
    expect(html).toContain('data-names-board="1"');
    expect(html).toContain('Inscribe .k domain');
    expect(html).toContain('data-testid="names-board-creator"');
    expect(html).not.toMatch(/<script/i);
  });

  it('applies page-wide layout and surface tokens without a template', () => {
    const html = renderPage({
      root: { props: {
        contentWidth: 'focused', pageGutter: 'comfortable', blockRhythm: 'generous',
        cornerRadius: 'soft', surfaceStyle: 'solid', shadowDepth: 'deep', borderWeight: 'defined',
      } },
      content: [{ type: 'Paragraph', props: { id: 'copy', text: 'Independent editable block' } }],
    });
    expect(html).toContain('class="cvx-page-content"');
    expect(html).toContain('data-surface="solid"');
    expect(html).toContain('data-border="defined"');
    expect(html).toContain('--cvx-content-width:960px');
    expect(html).toContain('--cvx-page-gutter:24px');
    expect(html).toContain('--cvx-block-rhythm:28px');
    expect(html).toContain('--cvx-card-radius:24px');
    expect(html).toContain('Independent editable block');
  });

  it('maps invalid stored token values back to fixed safe defaults', () => {
    const hostile = '100%;background:url(https://evil.example)';
    const html = renderPage({ root: { props: {
      contentWidth: hostile, pageGutter: hostile, blockRhythm: hostile, cornerRadius: hostile,
      surfaceStyle: hostile, shadowDepth: hostile, borderWeight: hostile,
    } }, content: [] });
    expect(html).not.toContain('evil.example');
    expect(html).toContain('data-surface="solid"');
    expect(html).toContain('data-border="subtle"');
    expect(html).toContain('--cvx-content-width:1120px');
  });
});

describe('EnforcementBadge honesty', () => {
  // Render the EnforcementBadge ALONE so assertions target the badge, not other
  // blocks that legitimately use words like "on-chain" in qualified feature copy.
  const badgeOnly = (er) => renderToStaticMarkup(
    <Render
      config={puckConfig}
      data={{ root: { props: {} }, content: [{ type: 'EnforcementBadge', props: { id: 'eb', note: 'How this is enforced' } }] }}
      metadata={{ live: { ...LIVE, enforcement_reality: er } }}
    />
  );

  // The block may render ONLY the three canonical badge words, and it takes them from
  // lib/enforcement-palette.js. It used to write its own ("On-chain enforced",
  // "Full ZK verified", "Metadata only"), which is three more wordings for classes
  // the Explorer card one click away called by their canonical names.
  it('on-chain reality reads the on-chain badge word, not the resolver one', () => {
    const h = badgeOnly('on-chain');
    expect(h).toContain(BADGE_TEXT['on-chain']);
    expect(h).not.toContain(BADGE_TEXT['resolver-attested']);
  });
  it('oracle/hybrid reality reads the resolver-attested badge word, never an on-chain claim', () => {
    const h = badgeOnly('hybrid');
    expect(h).toContain(BADGE_TEXT['resolver-attested']);
    expect(h).not.toContain('On-chain enforced');
  });
  it('a retired proof-settled reality degrades to metadata, never to an on-chain claim', () => {
    // 'full-zk' was its own tier with its own violet word until 2026-09-07. A stored row
    // can still carry the string, and the honest rendering of a tier nothing can produce
    // is the word that claims nothing. Under-claiming is the safe direction here.
    for (const dead of ['full-zk', 'on-chain-zk']) {
      const h = badgeOnly(dead);
      expect(h, dead).toContain(BADGE_TEXT.metadata);
      expect(h, dead).not.toContain(BADGE_TEXT['on-chain']);
      expect(h, dead).not.toContain('On-chain enforced');
    }
  });
  it('unknown reality degrades to the metadata badge word (no enforcement claim)', () => {
    const h = badgeOnly('decorative');
    expect(h).toContain(BADGE_TEXT.metadata);
    expect(h).not.toContain('On-chain enforced');
    expect(h).not.toContain(BADGE_TEXT['resolver-attested']);
  });
  it('renders no badge word outside the canonical four, for any reality it can receive', () => {
    const RETIRED = ['On-chain enforced', 'Full ZK verified', 'Metadata only', 'Hybrid', 'On-chain ZK', 'Full-zk'];
    for (const er of ['on-chain', 'on-chain-zk', 'hybrid', 'oracle-attested', 'full-zk', 'market', 'decorative', '']) {
      const h = badgeOnly(er);
      for (const word of RETIRED) {
        expect(h, `EnforcementBadge(${er}) renders the retired badge word "${word}"`).not.toContain(`>${word}<`);
      }
    }
  });
});

describe('FeatureGrid default copy is qualified (honesty)', () => {
  it('the "no oracle, no trust" line is conditioned on script-enforcement', () => {
    const grid = puckConfig.components.FeatureGrid.defaultProps.features
      .map((f) => f.description).join(' ');
    expect(grid).toMatch(/no oracle, no trust/i);
    // It must be qualified: appears alongside "script-enforced" wording.
    expect(grid).toMatch(/script-enforced/i);
    expect(grid).toMatch(/oracle-resolved|attested/i);
  });
});

describe('RichText markdown sanitizer', () => {
  it('forces https + rel hardening on links, drops javascript: / script / on*', () => {
    const html = renderSafeMarkdown(
      'safe [ok](https://kaspa.org) and [bad](javascript:alert(1)) and <script>alert(1)</script> <img src=x onerror=alert(1)>'
    );
    expect(html).toContain('href="https://kaspa.org"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).toContain('target="_blank"');
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/onerror/i);
    expect(html).not.toMatch(/<img/i);
  });
  it('keeps allowlisted formatting tags only', () => {
    const html = renderSafeMarkdown('**b** *i* `code`\n\n- one\n- two');
    expect(html).toMatch(/<strong>/);
    expect(html).toMatch(/<em>/);
    expect(html).toMatch(/<code>/);
    expect(html).toMatch(/<li>/);
  });
  it('drops http: and data: hrefs (https only)', () => {
    const a = renderSafeMarkdown('[x](http://evil.com)');
    expect(a).not.toContain('http://evil.com');
    const b = renderSafeMarkdown('[x](data:text/html,<b>)');
    expect(b).not.toContain('data:text/html');
  });
});

describe('SocialLinks emits only https + hardened anchors', () => {
  it('renders an https link with target/rel and drops non-https', () => {
    const html = renderToStaticMarkup(
      <Render
        config={puckConfig}
        data={{ root: { props: {} }, content: [{ type: 'SocialLinks', props: { id: 's1', alignment: 'center', x: 'https://x.com/covex', discord: 'javascript:alert(1)', telegram: '', github: '', website: 'http://insecure.com' } }] }}
        metadata={{ live: LIVE }}
      />
    );
    expect(html).toContain('href="https://x.com/covex"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).not.toMatch(/javascript:/i);
    expect(html).not.toContain('http://insecure.com');
  });
});

describe('Images render only when uploaded (OPTION 1: never linked)', () => {
  const REMOTE = 'https://example.com/pic.png';
  const UPLOADED = 'data:image/png;base64,iVBORw0KGgo=';
  const page = (blocks, rootProps = {}) => ({
    root: { props: { pageLogo: '', accentColor: '#49EACB', backgroundPreset: 'kaspa-hero', fontFamily: 'inter', ...rootProps } },
    content: blocks,
  });
  const render = (data) => renderToStaticMarkup(<Render config={puckConfig} data={data} metadata={{ live: LIVE }} />);
  const blocksWith = (url) => [
    { type: 'ImageBlock', props: { id: 'b1', url, caption: 'c', rounded: 'yes' } },
    { type: 'ImageGallery', props: { id: 'b2', columns: '3', images: [{ url, caption: 'g' }] } },
    { type: 'Carousel', props: { id: 'b3', images: [{ url, caption: 'k' }], autoplay: 'no' } },
    { type: 'LogoStrip', props: { id: 'b4', title: 'Trusted by', logos: [{ url }] } },
    { type: 'HeroImage', props: { id: 'b5', backgroundImageUrl: url, overlayOpacity: '0.55', title: 't', subtitle: 's', ctaLabel: '', ctaAction: 'interact', accentColor: '#49EACB', alignment: 'center' } },
  ];

  it('a linked image never reaches the markup: every image block shows its upload placeholder instead', () => {
    const html = render(page(blocksWith(REMOTE), { pageLogo: REMOTE }));
    expect(html).not.toContain(REMOTE);
    expect(html).not.toMatch(/<img[^>]+src="https?:/);
    expect(html).not.toMatch(/url\(https?:/);
    expect(html).toContain('Upload an image relevant to this covenant');
    expect(html).toContain('Upload images relevant to this covenant');
    expect(html).toContain('Upload images to build a carousel.');
    expect(html).toContain('Upload logos');
    expect(html).toContain('cvx-hero-fallback');
  });

  it('an uploaded image renders in every image block and as the page logo', () => {
    const html = render(page(blocksWith(UPLOADED), { pageLogo: UPLOADED }));
    const imgs = html.match(/<img[^>]+src="data:image\/png;base64,iVBORw0KGgo="/g) || [];
    // page logo + ImageBlock + gallery tile + carousel slide + logo strip
    expect(imgs.length).toBe(5);
    expect(html).toContain(`url(${UPLOADED})`);
    expect(html).not.toContain('cvx-hero-fallback');
    expect(html).not.toContain('Upload an image relevant to this covenant');
  });

  it('gallery tiles are figures, not links (an upload has no address to open)', () => {
    const html = render(page([{ type: 'ImageGallery', props: { id: 'g', columns: '2', images: [{ url: UPLOADED, caption: 'cap' }] } }]));
    expect(html).toContain('<figure');
    expect(html).not.toMatch(/<a\s[^>]*href="data:/);
  });
});
