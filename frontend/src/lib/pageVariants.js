// Designs are inert data. A preview state cannot update a covenant or wallet.
import { siteConfigOf } from './siteDesign.js';

const guard = (condition, msg) => { if (!condition) throw new Error(msg); };

export const stages = {
  base: 'Default design', draft: 'Draft', upcoming: 'Upcoming', waiting: 'Waiting for participants', unfunded: 'Before funding',
  active: 'Active', action: 'Awaiting action', approval: 'Awaiting signature', pending: 'Awaiting confirmation',
  external: 'Awaiting a condition', completed: 'Completed', resolved: 'Resolved', refunded: 'Refunded', expired: 'Expired', cancelled: 'Cancelled', refund: 'Refund available', error: 'Error',
};

export function normalizePages(pages) {
  guard(pages && typeof pages === 'object' && Object.hasOwn(pages,'base'), 'An application needs a default design.');
  return Object.fromEntries(Object.entries(pages).map(([id, config]) => {
    guard(Object.hasOwn(stages,id) && config?.version === 1, 'Unknown view or design version. Keep your original file.');
    const clean = siteConfigOf(config);
    guard(!clean.design.links.some(link => {
      const url = new URL(link.url);
      return url.username || url.password;
    }), 'Remove credentials from public links.');
    return [id, clean];
  }));
}
