import { test, chromium, expect } from '@playwright/test';
import { realpathSync } from 'node:fs';

test('installed Chromium wallet opens a fresh popup with no pending approval', async () => {
  const dir = realpathSync('../wallet/extension/dist');
  const context = await chromium.launchPersistentContext('', {
    // A cross-engine project may supply its own executable. The extension
    // always runs in the installed Chromium, even under a WebKit project.
    executablePath: chromium.executablePath(), headless:true, offline:true,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir],
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const page = await context.newPage();
    await page.goto(new URL('/popup.html',worker.url()).href);
    await expect(page.locator('#create-form')).toBeVisible();
    await expect(page.locator('#pending')).toBeHidden();
    await page.locator('summary').first().click();
    await expect(page.locator('#import-form')).toBeVisible();
    await expect(page.locator('#import-mnemonic')).toHaveValue('');
  } finally { await context.close(); }
});
