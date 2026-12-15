import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { exploreCardFace, siteFaceFromLive } from '../exploreCardFace.js';

const source = readFileSync(new URL('../exploreCardFace.js', import.meta.url), 'utf8');

describe('exploreCardFace', () => {
  it('keeps one card for every published page', () => {
    const samples = [
      { name: 'Lucky Kaspian', live: { meter: { filled: 2, total: 50 } } },
      { name: 'Raffle King', live: { meter: { filled: 1, total: 10 } } },
      { catalog: { blocks: [{ type: 'SwitchBoard' }] } },
      { catalog: { blocks: [{ type: 'OutcomeBoard' }] } },
      { catalog: { blocks: [{ type: 'TicketBoard' }] } },
      { catalog: { blocks: [{ type: 'NamesBoard' }] } },
      { catalog: { blocks: [{ type: 'ChessBoard' }] } },
      { name: 'Kaspa Chess', kind: 'chess' },
      { name: 'Chess', kind: 'chess_clock' },
      { name: 'Chess Table', kind: 'chess_clock' },
      {
        name: 'Open board',
        catalog: { blocks: [{ type: 'ChessLobby', props: { openHall: 'yes' } }] },
      },
      { name: 'Owner or heir' },
      { name: 'Conditional outcome' },
    ];
    for (const sample of samples) {
      expect(exploreCardFace(sample).id).toBe('lock');
    }
    expect(source).not.toMatch(/chess-hall|chess-open|Stake · DAA|Set stake and clock|3,000 DAA/);
  });

  it('uses the accent the builder saved', () => {
    const face = exploreCardFace({
      name: 'Courier Seal',
      catalog: { accent: '#38BDF8', theme: { accentColor: '#112233' } },
      kind: 'htlc',
    });
    expect(face.id).toBe('lock');
    expect(face.accent).toBe('#38BDF8');
  });
});

describe('siteFaceFromLive', () => {
  it('does not brand a hosted page from its kind', () => {
    expect(siteFaceFromLive({ raffle_tickets: '50', redeem_kind: 'raffle_lucky' })).toBe('lock');
    expect(siteFaceFromLive({ raffle_tickets: '10', redeem_kind: 'raffle_ten' })).toBe('lock');
    expect(siteFaceFromLive({ redeem_kind: 'deadman:572000000' })).toBe('lock');
    expect(siteFaceFromLive({ redeem_kind: 'binary_oracle_select:864000' })).toBe('lock');
    expect(siteFaceFromLive({ redeem_kind: 'htlc:120' })).toBe('lock');
    expect(siteFaceFromLive({ redeem_kind: 'timelock:580000000' })).toBe('lock');
    expect(siteFaceFromLive({ has_names_board: true, redeem_kind: 'singlesig' })).toBe('lock');
    expect(siteFaceFromLive({ redeem_kind: 'chess_clock' })).toBe('lock');
  });
});
