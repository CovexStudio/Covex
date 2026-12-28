// built-in kinds open nothing new. Their pages stay only so coins opened
// before can finish, refund and claim; every new event is creator code made in Studio.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = (p) => readFileSync(resolve(__dirname, '..', '..', '..', p), 'utf8');

describe('built-in create paths are retired', () => {
  it('the kind site create tab renders no create flow', () => {
    const s = src('src/sites/CovenantSite.jsx');
    expect(s).not.toMatch(/<SiteCreateFlow\b/);
    expect(s).toMatch(/data-create-retired="1"/);
    expect(s).not.toMatch(/Start one: it waits here/);
    expect(s).not.toMatch(/onClick={onStart}/);
    expect(s).toMatch(/\.filter\(\(\[id\]\) => id !== 'create'\)/);
    expect(s).not.toMatch(/>Create a switch</);
  });
  it('the Explore create panel (and the chess open panel inside it) is retired', () => {
    const s = src('src/components/ExploreCovenantGames.jsx');
    expect(s).toMatch(/export const BUILTIN_CREATE_RETIRED = true;/);
    expect(s).toMatch(/if \(BUILTIN_CREATE_RETIRED\) return <RetiredCreate \/>;/);
  });
  it.each(['src/sites/CovenantSite.jsx', 'src/components/ExploreCovenantGames.jsx'])(
    'the retired creator link in %s opens Studio directly', file => {
      const link = src(file).match(/<Link\b[^>]*>Open Studio<\/Link>/);
      expect(link?.[0]).toContain('to="/studio"');
    },
  );
  it('no route opens a built-in create step', () => {
    expect(src('src/sites/StudioKindRoute.jsx')).not.toMatch(/tab=create/);
    const app = src('src/App.jsx');
    expect(app).toMatch(/path="\/studio\/c\/raffle" element={<Navigate to="\/explore" replace \/>}/);
    expect(app).toMatch(/path="\/studio\/games\/chess\/:hash\/:gtx"/);
  });
});
