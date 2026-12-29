import { test, expect, wallet } from './isolated.js';

test('hosted setup starts unconnected and switches modes by keyboard', async ({page}) => {
  await page.goto(wallet);
  await expect(page.locator('#create-submit')).toBeDisabled();
  await page.locator('#setup-tab-restore').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#import-form')).toBeVisible();
  await expect(page.locator('#create-form')).toBeHidden();
  await page.locator('#setup-tab-create').click();
  await expect(page.locator('#create-pass')).toHaveValue('');
  await expect(page.locator('#import-form')).toBeHidden();
});
