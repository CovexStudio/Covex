import { readFile } from 'node:fs/promises';
import { test, expect, wallet } from './isolated.js';

test('A1b · setup explains an unverified wallet version without interrupting the form', async ({ page }) => {
  const built = JSON.parse(await readFile(new URL('../../wallet/web/dist/build-info.json', import.meta.url), 'utf8'));
  const status = page.locator('#setup-build-status');
  const build = page.locator('#wallet-build');
  const create = page.getByRole('tab', { name: 'Create new' });
  await page.setViewportSize({ width: 320, height: 844 });
  let releaseCheck;
  const waiting = new Promise(resolve => { releaseCheck = resolve; });
  let checks = 0;
  // Only delay the version read. The isolated fixture handles everything else,
  // including refusal of writes. No account is created, imported or connected.
  await page.route(wallet + '/build-info.json?*', async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    if (++checks > 1) return route.fallback();
    await waiting;
    return route.fulfill({ status: 503, json: { error: 'Offline version check' } });
  });
  await page.goto(wallet, { waitUntil: 'domcontentloaded' });
  try {
    await expect(create).toBeVisible();
    await create.focus();
    await expect(status).toHaveCount(1);
    await expect(status).toBeHidden();
  } finally {
    releaseCheck();
  }
  if (built.release === false) {
    // A local preview has no published version to verify.
    await expect(build).toHaveText('Local preview');
    expect(checks).toBe(0);
    return;
  }
  expect(built.release).toBe(true);
  await expect(status).toBeInViewport();
  await expect(status).toHaveAttribute('role', 'status');
  await expect(status).toHaveAttribute('aria-live', 'polite');
  await expect(status).toHaveAttribute('aria-atomic', 'true');
  await expect(status).toContainText(/could not verify this wallet version/i);
  await expect(status).toContainText(/reload this page/i);
  await expect(create).toBeFocused();
  await expect(build).toHaveText('Reload to verify');
  await page.getByRole('tab', { name: 'Restore existing' }).click();
  await expect(page.getByRole('heading', { name: 'Restore wallet' })).toBeVisible();
  await expect(status).toBeVisible();
  expect(checks).toBe(1);

  await page.reload();
  await expect(page.getByRole('heading', { name: 'New wallet' })).toBeVisible();
  await expect.poll(() => checks).toBe(2);
  await expect(build).toHaveText(built.shell_hash);
  await expect(status).toBeHidden();
  await expect(page.locator('#create-pass')).toHaveValue('');
});
