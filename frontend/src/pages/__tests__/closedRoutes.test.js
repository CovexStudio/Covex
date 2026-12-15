import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const checkers = readFileSync(fileURLToPath(new URL('../Checkers.jsx', import.meta.url)), 'utf8');
const app = readFileSync(fileURLToPath(new URL('../../App.jsx', import.meta.url)), 'utf8');
const explorer = readFileSync(fileURLToPath(new URL('../Explorer.jsx', import.meta.url)), 'utf8');
const interactive = readFileSync(fileURLToPath(new URL('../CovenantInteractive.jsx', import.meta.url)), 'utf8');

describe('checkers is not a spent singlesig wearing a game name', () => {
  it('keeps /checkers on an explanation and does not forward to the old lock', () => {
    expect(checkers).toContain('Checkers is not offered');
    expect(checkers).not.toContain('02fa8e5d680dedeead3d00b6b8a838057c5b8d91f266de451fefdd47deaabc6c');
    expect(checkers).not.toContain('Navigate');
    expect(app).toContain('path="/checkers"');
  });

  it('stops the covenant page from sending a seat deposit or opening /checkers', () => {
    expect(interactive).toContain('this button does not open a table or send KAS');
    expect(interactive).not.toContain('navigate(`/checkers');
    expect(interactive).not.toContain('Checkers seats are random');
  });

  it('stops the explorer from inviting a seat on that record', () => {
    // Owner rule t55u: the house checkers record has no Explore copy at all.
    expect(explorer).not.toContain('It is not a checkers board, and it does not open a table.');
    expect(explorer).not.toContain('Kaspa Checkers');
    expect(explorer).not.toContain("'Kaspa Checkers': 'A checkers match");
    expect(explorer).not.toContain('prur8g2wsh4aarc8qr9zfhl7ukqgdzvedhcdau329cph8tvwf4cf7cu9hdpc0');
  });
});

describe('retired routes say they are closed', () => {
  it('sends the old ZK market address home (t42u: pre-made pages removed)', () => {
    expect(app).toContain('path="/zk-market" element={<Navigate to="/" replace />}');
    expect(app).not.toContain('ZK market is not open');
  });
});
