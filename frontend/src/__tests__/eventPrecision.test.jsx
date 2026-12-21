import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { formatDaaDeadline, formatUtc } from '../lib/daa.js';
import { formatUsdFromE8 } from '../lib/eventBoard.js';
import { settlementRows, timingRows } from '../lib/platform/detailsCategories.js';
import { buildEventDetails, utcText } from '../lib/platform/eventDetails.js';
import { detailsFixture } from '../lib/platform/__tests__/eventDetailsFixture.js';
import { daaText } from '../lib/platform/kindView.js';
import { countdown, rangeLabels, usdOfE8 } from '../sites/siteKinds.js';
import { PriceChart } from '../sites/siteBoards.jsx';
import { daaUtc } from '../components/details/CovenantDetails.jsx';

const tip = { daa: '610000000', at: Date.UTC(2026, 11, 5) };
const facts = (name, text) => ({ contracts: [{ ctor: [{ name, text }] }] });

describe('Event prices and deadlines', () => {
  it.each([
    ['1', '0.00000001'], ['3000001', '0.03000001'], ['5000000', '0.05'],
    ['9223372036854775807', '92233720368.54775807'],
  ])('preserves the full constructor threshold %s', (n, usd) => {
    const project = detailsFixture();
    const contract = project.record.contracts[0];
    contract.source = contract.source.replaceAll('init_deadline', 'init_threshold_e8');
    contract.ctor_args[1].value = n;
    expect(settlementRows(buildEventDetails(project))).toContainEqual({ label: 'Price threshold', value: usd + ' USD per KAS' });
    expect(formatUsdFromE8(n)).toBe('$' + usd);
  });
  it.each(['', null, false, '1.2', '1e8', -1, Number.MAX_SAFE_INTEGER + 2])('never infers a price from %s', value => {
    expect(settlementRows(facts('threshold_e8', value))[0].value).toBe('Unavailable');
    expect(formatUsdFromE8(value)).toBe('');
    expect(usdOfE8(value)).toBeNull();
  });
  it('distinguishes adjacent chart lines and range labels', () => {
    const lines = [100000001, 100000002, 100000003].map(usdOfE8);
    const chart = renderToStaticMarkup(<PriceChart lines={lines} points={[[1, 0.00000001]]} />);
    for (const price of ['$1.00000001', '$1.00000002', '$1.00000003']) {
      expect(chart).toContain(price);
      expect(rangeLabels(lines).join(' ')).toContain(price);
    }
    expect(chart).toContain('$0.00000001');
  });
  it('retains the exact target when the calendar cannot describe it', () => {
    const n = '9223372036854775807';
    expect(timingRows(facts('close_daa', n), tip)[0].value).toBe('DAA ' + n);
    expect(formatDaaDeadline(n, 610000000).line).toBe('DAA score 9,223,372,036,854,775,807');
    expect(daaUtc(n, null)).toBe('DAA score 9,223,372,036,854,775,807');
    expect(timingRows(facts('resolve_ts', n))[0].value).toBe(n + ' Unix seconds');
    expect(utcText(n)).toBe('');
    expect(formatUtc(Number(n))).toBe('');
  });
  it('keeps Unix seconds distinct from estimated DAA minutes', () => {
    expect(timingRows(facts('resolve_ts', '1796421354'), tip)[0].value).toBe('2026-12-04 21:55:54 UTC');
    expect(timingRows(facts('init_deadline', '610000600'), tip)[0].value).toBe('DAA 610000600 (about 2026-12-05 00:01 UTC)');
  });
  it('does not count down from zero or extrapolate a missing or expired tip', () => {
    expect(countdown(100, null)).toEqual({ left: null, text: '', done: false });
    expect(formatDaaDeadline(610000600, null).utc).toBe('');
    for (const sample of [null, { ...tip, expiresAt: 1 }, { ...tip, at: 'invalid' }, { ...tip, daa: 'bad' }]) {
      expect(daaText('610000600', sample)).toBe('DAA 610000600');
    }
    expect(daaText('1.2', tip)).toBe('DAA unavailable');
  });
});
