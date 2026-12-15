import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SHELL = readFileSync(fileURLToPath(new URL('../LearnShell.jsx', import.meta.url)), 'utf8');
const EXPLORER = readFileSync(fileURLToPath(new URL('../../pages/Explorer.jsx', import.meta.url)), 'utf8');

describe('hero DAG scrim', () => {
  it('LearnHero paints no plate and Explore keeps the DAG visible', () => {
    expect(SHELL).toContain('export function HeroScrim');
    expect(SHELL).toContain('return null;');
    expect(SHELL).toContain('relative isolate mx-auto max-w-5xl');
    expect(SHELL).toContain('{scrim ? <HeroScrim /> : null}');
    const pin = 'pointer-events-none absolute inset-0 rounded-[1.5rem] bg-[#07080c] shadow-[0_0_18px_8px_#07080c]';
    expect(SHELL).not.toContain(pin);
    expect(EXPLORER).not.toContain(pin);
  });
});
