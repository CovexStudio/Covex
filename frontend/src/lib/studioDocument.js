export const LIVE_SITE_BOARDS = Object.freeze([
  'NamesBoard',
  'TicketBoard',
  'SwitchBoard',
  'OutcomeBoard',
  'ChessBoard',
  'ChessLobby',
  'ChessClaim',
  'TicTacToeBoard',
  'TicTacToeLobby',
  'TicTacToeClaim',
]);

export function isLiveSiteDocument(data) {
  return Array.isArray(data?.content) && data.content.some((block) => LIVE_SITE_BOARDS.includes(block?.type));
}

const SITE_FACE = new Set(['CoverStage', 'HeroImage', 'Hero', 'SplitHero', 'HeroMinimal']);

export function splitLiveSiteDocument(data) {
  const content = Array.isArray(data?.content) ? data.content : [];
  const idx = content.findIndex((block) => LIVE_SITE_BOARDS.includes(block?.type));
  if (idx < 0) return { leadType: '', site: data, rest: null };
  const lead = content[idx];
  const siteRoot = {
    ...(data.root || {}),
    props: {
      ...((data.root && data.root.props) || {}),
      contentWidth: 'full',
      pageGutter: 'native',
      blockRhythm: 'native',
      borderWeight: 'none',
      shadowDepth: 'flat',
      surfaceStyle: 'solid',
    },
  };
  // A cover before the board is the site. Splitting the board out put the cover
  // underneath it and stacked the rest like slides.
  if (content.slice(0, idx).some((block) => SITE_FACE.has(block?.type))) {
    return { leadType: lead.type, site: { ...data, root: siteRoot }, rest: null };
  }
  const hall = new Set(['ChessBoard', 'ChessLobby', 'ChessClaim', 'TicTacToeBoard', 'TicTacToeLobby', 'TicTacToeClaim']);
  if (content.filter((block) => hall.has(block?.type)).length > 1) {
    return { leadType: lead.type, site: { ...data, root: siteRoot }, rest: null };
  }
  const restContent = content.filter((_, i) => i !== idx);
  return {
    leadType: lead.type,
    site: { ...data, content: [lead], root: siteRoot },
    rest: restContent.length ? { ...data, content: restContent } : null,
  };
}

const CURRENT_UI_SCHEMA_VERSION = 2;
const CURRENT_RENDERER_VERSION = 2;
const PRESERVED_BACKGROUNDS = new Set(['/bg-kas.jpg', '/bg-eth.jpg', '/bg-btc.jpg', '/fomc-bg.jpg']);
const FAKE_OPEN = /^(active|open|live|joining)$/i;

// Hosted pages that never saved layout tokens still render as a full-bleed dump.
// Compose them at render time so every Covex Studio site gets a column, gutters,
// and solid cards without a creator republish. Explicit focused/wide/standard stays.
export const COMPOSED_STUDIO_ROOT = Object.freeze({
  contentWidth: 'standard',
  pageGutter: 'comfortable',
  blockRhythm: 'comfortable',
  cornerRadius: 'refined',
  surfaceStyle: 'solid',
  shadowDepth: 'soft',
  borderWeight: 'subtle',
  motion: 'gentle',
});

export function composeStudioRootProps(props = {}) {
  const next = { ...(props || {}) };
  const dumpWidth = !next.contentWidth || next.contentWidth === 'full';
  const dumpGutter = !next.pageGutter || next.pageGutter === 'native';
  const dumpRhythm = !next.blockRhythm || next.blockRhythm === 'native';
  if (dumpWidth && dumpGutter && dumpRhythm) {
    next.contentWidth = COMPOSED_STUDIO_ROOT.contentWidth;
    next.pageGutter = COMPOSED_STUDIO_ROOT.pageGutter;
    next.blockRhythm = COMPOSED_STUDIO_ROOT.blockRhythm;
    if (!next.surfaceStyle || next.surfaceStyle === 'glass') {
      next.surfaceStyle = COMPOSED_STUDIO_ROOT.surfaceStyle;
    }
    if (!next.motion || next.motion === 'none') {
      next.motion = COMPOSED_STUDIO_ROOT.motion;
    }
  } else {
    if (!next.contentWidth) next.contentWidth = COMPOSED_STUDIO_ROOT.contentWidth;
    if (!next.pageGutter || next.pageGutter === 'native') next.pageGutter = COMPOSED_STUDIO_ROOT.pageGutter;
    if (!next.blockRhythm || next.blockRhythm === 'native') next.blockRhythm = COMPOSED_STUDIO_ROOT.blockRhythm;
    if (!next.surfaceStyle) next.surfaceStyle = COMPOSED_STUDIO_ROOT.surfaceStyle;
    if (!next.motion) next.motion = COMPOSED_STUDIO_ROOT.motion;
  }
  if (!next.cornerRadius) next.cornerRadius = COMPOSED_STUDIO_ROOT.cornerRadius;
  if (!next.shadowDepth) next.shadowDepth = COMPOSED_STUDIO_ROOT.shadowDepth;
  if (!next.borderWeight) next.borderWeight = COMPOSED_STUDIO_ROOT.borderWeight;
  return next;
}

function walkBlocks(blocks, visit) {
  if (!Array.isArray(blocks)) return [];
  return blocks.map((block) => {
    if (!block || typeof block !== 'object') return block;
    const next = visit({ ...block, props: { ...(block.props || {}) } });
    if (Array.isArray(next?.props?.content)) {
      next.props = { ...next.props, content: walkBlocks(next.props.content, visit) };
    }
    return next;
  });
}

export function preservedBackgroundSrc(value) {
  const src = String(value || '').trim();
  if (PRESERVED_BACKGROUNDS.has(src)) return src;
  if (src.startsWith('/') && !src.startsWith('//') && /\.(jpg|jpeg|png|webp)$/i.test(src)) return src;
  return '';
}

export function adaptLegacyStudioDocument(data, projection) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.content)) return data;
  const lifecycle = String(projection?.event_lifecycle || '');
  const canonical = projection?.label || '';
  const canClaimOpen = lifecycle === 'open' && projection?.buy_actions_enabled === true;
  const content = walkBlocks(data.content, (block) => {
    const type = String(block.type || '');
    const props = { ...block.props };
    if (type === 'GlowCard') {
      props.variant = 'plain';
    }
    if (type === 'ChipRow') {
      const items = String(props.items || '')
        .split('\n')
        .map((line) => {
          const text = line.trim();
          if (!text) return text;
          if (FAKE_OPEN.test(text) && !canClaimOpen) return canonical || '{{status}}';
          if (text === 'ACTIVE' && !canClaimOpen) return canonical || '{{status}}';
          return line;
        })
        .join('\n');
      props.items = items;
    }
    if (type === 'HeroImage' || type === 'Hero') {
      const bg = preservedBackgroundSrc(props.src || props.backgroundImage || props.image);
      if (bg) props.src = bg;
    }
    return { ...block, props };
  });
  const live = content.some((block) => LIVE_SITE_BOARDS.includes(block?.type));
  const hasFace = content.some((block) => SITE_FACE.has(block?.type));
  const incoming = {
    ...((data.root && data.root.props) || {}),
    ui_schema_version: CURRENT_UI_SCHEMA_VERSION,
    renderer_version: CURRENT_RENDERER_VERSION,
  };
  return {
    ...data,
    content,
    root: {
      ...(data.root || {}),
      props: (live || hasFace)
        ? {
            ...incoming,
            contentWidth: 'full',
            pageGutter: 'native',
            blockRhythm: 'native',
            borderWeight: 'none',
            shadowDepth: 'flat',
            surfaceStyle: incoming.surfaceStyle || 'solid',
          }
        : composeStudioRootProps(incoming),
    },
  };
}

export function studioDocumentMeta(data, provenance = '') {
  const rootProps = data?.root?.props || {};
  return {
    ui_schema_version: Number(rootProps.ui_schema_version) || 0,
    renderer_version: Number(rootProps.renderer_version) || 0,
    published_at: rootProps.published_at || null,
    migration_provenance: provenance || rootProps.migration_provenance || '',
  };
}

export { CURRENT_RENDERER_VERSION, CURRENT_UI_SCHEMA_VERSION, PRESERVED_BACKGROUNDS };
