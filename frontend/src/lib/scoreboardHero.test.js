import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { heroFigures, holdingKas, formatHoldingKas, formatHoldingKasShort } from './explorerResponse';

describe('heroFigures', () => {
  it('reads the three display facts and keeps sompi as text', () => {
    const figures = heroFigures({
      indexed_count: 2,
      holding_count: 1,
      holding_sompi: '29450261033000000',
      deploy_amount_sompi: '48295655256438625',
      unchecked_count: 0,
      tvl_kas: 999,
      verified_balance_kas: 1,
    });
    expect(figures.holding_sompi).toBe('29450261033000000');
    expect(figures.indexed_count).toBe(2);
    expect(figures.holding_count).toBe(1);
    expect(holdingKas(figures.holding_sompi)).toBe('294502610.33');
    expect(formatHoldingKas(figures.holding_sompi)).toBe('294,502,610.33');
    expect(holdingKas('25703231944002300')).toBe('257032319.440023');
    expect(formatHoldingKas('25703231944002300')).toBe('257,032,319.44');
    expect(formatHoldingKas('100000000')).toBe('1');
    expect(formatHoldingKas('199500000')).toBe('2');
    expect(formatHoldingKasShort('29450261033000000')).toBe('294.5M');
    expect(formatHoldingKasShort('10866392459000000')).toBe('108.7M');
    expect(formatHoldingKasShort('1260000000000000')).toBe('12.6M');
    expect(formatHoldingKasShort('100000000')).toBe('1');
    expect(formatHoldingKasShort('199500000')).toBe('2');
  });

  it('does not fall back to the deploy-time total or a third-party count', () => {
    expect(heroFigures({ tvl_kas: 5, verified_balance_kas: 9, indexed: 3 })).toBeNull();
    expect(heroFigures({ tvl_kas: 405570465.77, network_covenants: { covenants: 321289 } })).toBeNull();
    expect(heroFigures(null)).toBeNull();
    expect(heroFigures({ indexed_count: 1, holding_count: 1 })).toBeNull();
  });

  it('reads the local index when the integer sompi keys are absent', () => {
    const figures = heroFigures({
      indexed: 312679,
      verified_funded: 14128,
      verified_balance_kas: 83272643.48,
      tvl_kas: 405570465.77,
      network_covenants: { covenants: 321289, source: 'indexer.kaspa.com' },
    });
    expect(figures.indexed_count).toBe(312679);
    expect(figures.holding_count).toBe(14128);
    expect(figures.holding_sompi).toBe('8327264348000000');
    expect(formatHoldingKas(figures.holding_sompi)).toBe('83,272,643.48');
    expect(formatHoldingKasShort(figures.holding_sompi)).toBe('83.3M');
  });

  it('keeps an exact sompi payload ahead of the rounded KAS column', () => {
    const figures = heroFigures({
      indexed_count: 2,
      holding_count: 1,
      holding_sompi: '100000000',
      indexed: 9,
      verified_funded: 8,
      verified_balance_kas: 50,
    });
    expect(figures.holding_sompi).toBe('100000000');
    expect(figures.holding_count).toBe(1);
    expect(figures.indexed_count).toBe(2);
  });

  it('rejects a sompi value that is not an integer string', () => {
    expect(heroFigures({
      indexed_count: 1,
      holding_count: 1,
      holding_sompi: 294502610.33,
    })).toBeNull();
  });
});

describe('hero and treasury source', () => {
  it('heroFigures does not mention the retired balance names', () => {
    const src = readFileSync(new URL('./explorerResponse.js', import.meta.url), 'utf8');
    const start = src.indexOf('export function heroFigures');
    const end = src.indexOf('export function holdingKas');
    const body = src.slice(start, end);
    expect(body).toContain('indexed_count');
    expect(body).toContain('holding_count');
    expect(body).toContain('holding_sompi');
    expect(body).toContain('verified_funded');
    expect(body).toContain('verified_balance_kas');
    expect(body).not.toContain('tvl_kas');
    expect(body).not.toContain('network_covenants');
  });

  it('the treasury page names the on-chain balance and the inflow differently', () => {
    const src = readFileSync(new URL('../pages/Treasury.jsx', import.meta.url), 'utf8');
    expect(src).toContain('Treasury balance');
    expect(src).toContain('Confirmed tier payments');
    expect(src).toContain('treasury_inflow_kas');
    expect(src).not.toContain('Treasury balance treasury');
  });
});
