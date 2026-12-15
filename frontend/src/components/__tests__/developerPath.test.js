import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { DEVELOPER_PATH } from '../DeveloperPath.jsx';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const BANNED = /\b(bet|wager|odds|jackpot|gamble|casino|lottery|pot|gate|winner takes|open a prediction)\b/i;

describe('first-time developer path', () => {
  it('names compile, fund, read, successor, wallet, page in that order', () => {
    expect(DEVELOPER_PATH.map((s) => s.id)).toEqual(['compile', 'fund', 'read', 'successor', 'wallet', 'page']);
  });
  it('states what each step does not do, in plain copy', () => {
    const all = DEVELOPER_PATH.map((s) => `${s.title} ${s.body}`).join(' ');
    expect(all).toContain('Build does not fund a compiled script');
    expect(all).toContain('An empty read stays empty');
    expect(all).toContain('It never invents state bytes');
    expect(all).toContain('does not sign, and does not send KAS');
    expect(all).not.toMatch(/[\u2013\u2014]/);
    expect(all).not.toMatch(BANNED);
  });
  it('is not mounted on Build, Studio or home, and has no link that opens Studio without a covenant', () => {
    expect(read('../../pages/Sandbox.jsx')).not.toContain('<DeveloperPath');
    expect(read('../../pages/StudioCanvas.jsx')).not.toContain('<DeveloperPath');
    expect(read('../../pages/Explorer.jsx')).not.toContain('<DeveloperPath');
    const src = read('../DeveloperPath.jsx');
    expect(src).not.toContain('to="/studio"');
    expect(src).not.toContain('Open an empty Studio canvas');
  });
});
