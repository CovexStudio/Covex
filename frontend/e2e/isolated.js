import { test as base, expect } from '@playwright/test';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';

export const site = 'https://covex.studio';
export const wallet = 'https://wallet.covex.studio';

// Never pass a request through to the real origin. Empty test profiles and
// blocked service workers keep requests visible to the offline fixture.
export const test = base.extend({
  page: async ({ context, page }, use) => {
    const errors = [], writes = [];
    page.on('pageerror', e => errors.push(e.message));
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', route => {
      const req = route.request();
      const {origin, pathname} = new URL(req.url());
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method())) {
        writes.push(req.method() + ' ' + pathname);
        return route.abort();
      }
      if (![site, wallet].includes(origin) || /^\/(api|ws)(\/|$)/.test(pathname)) {
        return route.fulfill({status:503, json:{error:'No external services in this test'}});
      }
      // The DAG viewer has its own document. It must never boot a nested copy of the app.
      if (origin === site && /^\/dag(?:\/|$)/.test(pathname)) {
        return route.fulfill({status:404, contentType:'text/html', body:'<!doctype html><title>DAG unavailable offline</title>'});
      }
      const root = realpathSync(origin === wallet ? '../wallet/web/dist' : process.env.COVEX_TEST_SITE_DIST || 'dist');
      const fixedShell = /^\/[a-z-]+$/.test(pathname) && existsSync(resolve(root, '.' + pathname + '/index.html'));
      const path = req.isNavigationRequest() ? (fixedShell ? pathname + '/index.html' : '/index.html') : decodeURIComponent(pathname);
      let file;
      try { file = realpathSync(resolve(root, '.' + path)); }
      catch { return route.fulfill({status:404}); }
      if (!file.startsWith(root + sep) || !statSync(file).isFile()) return route.abort();
      return route.fulfill({path:file});
    });
    await use(page);
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  },
});
export { expect };
