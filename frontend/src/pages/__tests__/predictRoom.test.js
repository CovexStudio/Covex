import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

describe('named-attestor prediction tool', () => {
  it('loads hashes then deploys binary_oracle_select', () => {
    const page = read('../PredictRoom.jsx');
    expect(page).toContain('loadAttestorBooking');
    expect(page).toContain("maker: 'predict'");
    expect(page).toContain('/covenant/p2sh/prepare-deploy');
    expect(page).toContain('signCovenantDeploy');
    expect(page).toContain('payerFromClick');
    expect(page).not.toMatch(/\b(bet|wager|odds|jackpot|casino)\b/i);
  });

  it('is no longer mounted: /predict redirects home (t42u), the file stays', () => {
    const app = read('../../App.jsx');
    const meta = read('../../components/RouteMeta.jsx');
    const markets = read('../Markets.jsx');
    expect(app).toContain('path="/predict" element={<Navigate to="/" replace />}');
    expect(app).not.toContain('PredictRoom');
    expect(meta).not.toContain("{ p: '/predict'");
    expect(markets).toContain('const MARKET_ACTIONS_OFFERED = false;');
  });
});
