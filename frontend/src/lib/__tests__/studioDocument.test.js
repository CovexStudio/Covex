import { describe, expect, it } from 'vitest';
import {
  adaptLegacyStudioDocument,
  composeStudioRootProps,
  isLiveSiteDocument,
  preservedBackgroundSrc,
  splitLiveSiteDocument,
  studioDocumentMeta,
} from '../studioDocument.js';

describe('legacy Studio document compatibility', () => {
  it('keeps the creator-chosen background asset', () => {
    expect(preservedBackgroundSrc('/bg-kas.jpg')).toBe('/bg-kas.jpg');
    expect(preservedBackgroundSrc('/bg-eth.jpg')).toBe('/bg-eth.jpg');
    expect(preservedBackgroundSrc('/bg-btc.jpg')).toBe('/bg-btc.jpg');
    expect(preservedBackgroundSrc('/fomc-bg.jpg')).toBe('/fomc-bg.jpg');
  });

  it('replaces stored ACTIVE chips when canonical lifecycle is not open', () => {
    const adapted = adaptLegacyStudioDocument({
      root: { props: {} },
      content: [
        { type: 'HeroImage', props: { src: '/bg-eth.jpg', title: 'Ether 2500' } },
        { type: 'GlowCard', props: { headline: 'Old glow' } },
        { type: 'ChipRow', props: { items: 'ACTIVE\nmainnet' } },
      ],
    }, {
      event_lifecycle: 'resolved_recovery_only',
      buy_actions_enabled: false,
      label: 'Resolved, recovery or settlement needed',
    });
    expect(adapted.content[0].props.src).toBe('/bg-eth.jpg');
    expect(adapted.content[1].props.variant).toBe('plain');
    expect(adapted.content[2].props.items).toContain('Resolved, recovery or settlement needed');
    expect(adapted.content[2].props.items).not.toContain('ACTIVE');
    expect(studioDocumentMeta(adapted).ui_schema_version).toBe(2);
    expect(adapted.root.props.contentWidth).toBe('full');
    expect(adapted.root.props.pageGutter).toBe('native');
    expect(adapted.root.props.surfaceStyle).toBe('solid');
  });

  it('keeps a live board as the full public site and moves other blocks aside', () => {
    const page = {
      root: { props: { contentWidth: 'full', pageGutter: 'native', blockRhythm: 'native' } },
      content: [
        { type: 'NamesBoard', props: { id: 'nb', title: 'Inscribe .k domain' } },
        { type: 'OpcodeActionBar', props: { id: 'op' } },
        { type: 'Footer', props: { id: 'ft' } },
      ],
    };
    expect(isLiveSiteDocument(page)).toBe(true);
    const adapted = adaptLegacyStudioDocument(page, {});
    expect(adapted.root.props.contentWidth).toBe('full');
    expect(adapted.root.props.pageGutter).toBe('native');
    const split = splitLiveSiteDocument(adapted);
    expect(split.leadType).toBe('NamesBoard');
    expect(split.site.content.map((block) => block.type)).toEqual(['NamesBoard']);
    expect(split.rest.content.map((block) => block.type)).toEqual(['OpcodeActionBar', 'Footer']);
  });

  it('keeps a cover with the tic-tac-toe lobby as one site', () => {
    const grid = {
      root: { props: {} },
      content: [
        { type: 'CoverStage', props: { id: 'cv' } },
        { type: 'TicTacToeLobby', props: { id: 'lb' } },
        { type: 'TicTacToeBoard', props: { id: 'bd' } },
      ],
    };
    expect(isLiveSiteDocument(grid)).toBe(true);
    const gridSplit = splitLiveSiteDocument(grid);
    expect(gridSplit.leadType).toBe('TicTacToeLobby');
    expect(gridSplit.rest).toBe(null);
  });

  it('keeps chess lobby and board as one hall', () => {
    const page = {
      root: { props: {} },
      content: [
        { type: 'ChessBoard', props: { id: 'b' } },
        { type: 'ChessLobby', props: { id: 'l', openHall: 'yes' } },
        { type: 'ChessClaim', props: { id: 'c' } },
      ],
    };
    const split = splitLiveSiteDocument(page);
    expect(split.rest).toBe(null);
    expect(split.site.content.map((block) => block.type)).toEqual(['ChessBoard', 'ChessLobby', 'ChessClaim']);
  });

  it('keeps a cover with the live board as one site', () => {
    const page = {
      root: { props: {} },
      content: [
        { type: 'CoverStage', props: { id: 'cv' } },
        { type: 'StatsBand', props: { id: 'st' } },
        { type: 'TicketBoard', props: { id: 'tb' } },
        { type: 'ProcessFlow', props: { id: 'pf' } },
      ],
    };
    const split = splitLiveSiteDocument(page);
    expect(split.leadType).toBe('TicketBoard');
    expect(split.rest).toBe(null);
    expect(split.site.content.map((block) => block.type)).toEqual([
      'CoverStage', 'StatsBand', 'TicketBoard', 'ProcessFlow',
    ]);
  });

  it('gives a cover-only page the same full-bleed root as a live board', () => {
    const adapted = adaptLegacyStudioDocument({
      root: { props: { contentWidth: 'wide', pageGutter: 'comfortable' } },
      content: [{ type: 'CoverStage', props: { id: 'cv', title: 'Courier Seal' } }],
    }, {});
    expect(adapted.root.props.contentWidth).toBe('full');
    expect(adapted.root.props.pageGutter).toBe('native');
    expect(adapted.root.props.blockRhythm).toBe('native');
    expect(adapted.root.props.borderWeight).toBe('none');
  });

  it('composes dump layouts and keeps an explicit focused column', () => {
    const dump = composeStudioRootProps({ backgroundPreset: 'midnight' });
    expect(dump.contentWidth).toBe('standard');
    expect(dump.pageGutter).toBe('comfortable');
    expect(dump.blockRhythm).toBe('comfortable');
    expect(dump.surfaceStyle).toBe('solid');
    expect(dump.motion).toBe('gentle');
    const kept = composeStudioRootProps({
      contentWidth: 'focused',
      pageGutter: 'generous',
      blockRhythm: 'compact',
      surfaceStyle: 'outline',
    });
    expect(kept.contentWidth).toBe('focused');
    expect(kept.pageGutter).toBe('generous');
    expect(kept.blockRhythm).toBe('compact');
    expect(kept.surfaceStyle).toBe('outline');
  });
});
