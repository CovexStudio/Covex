// A fresh Studio workspace opens on code and preview. These helpers reach the canvas from there.
export async function expectCodeView(page) {
  await page.getByTestId('studio-ide').waitFor();
  await page.locator('.ide-editor').first().waitFor();
  if (await page.getByTestId('ide-canvas').count()) throw new Error('A fresh workspace should open on code, not the canvas');
}
export async function openStudioCanvas(page) {
  await expectCodeView(page);
  if (await page.locator('.sw-modes').count()) {
    await page.locator('.sw-modes').getByRole('button', { name: 'Design', exact: true }).click();
    await page.getByRole('button', { name: 'Open canvas', exact: true }).click();
  } else {
    await page.getByRole('group', { name: 'Workspace layout' }).getByRole('button', { name: 'Design', exact: true }).click();
  }
  await page.getByTestId('ide-canvas').waitFor();
}
export async function showPreviewOptions(page) {
  const options = page.getByRole('button', { name: 'Preview options', exact: true });
  if (await options.isVisible() && (await options.getAttribute('aria-expanded')) !== 'true') await options.click();
}
