import { describe, it, expect } from 'vitest';
import { siteTabLabels, SITE_KIND_KEYS } from '../siteKinds.js';

// Owner 2026-12-09: the old built-in sites no longer show a tab called History; it lists chain transactions.
describe('built-in site tab for chain transactions', () => {
  it('is labelled Transactions on every kind that has an instance, id history kept', () => {
    for (const kind of SITE_KIND_KEYS) {
      const tabs = siteTabLabels(kind, { instance: true });
      expect(tabs).toContainEqual(['history', 'Transactions']);
      expect(tabs.some(([, label]) => label === 'History')).toBe(false);
    }
  });
});
