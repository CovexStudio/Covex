import { test, site, expect } from './isolated.js';

// Synthetic display records only. The isolated fixture blocks sockets and writes.
// None of these kits supplies the information needed to verify a live output.
const address = 'fictional-address';
const script = { redeem_kind: 'singlesig', redeem_script_hex: '51' };

async function openKit(page, kit) {
  await page.setViewportSize({ width: 390, height: 840 });
  await page.goto(site + '/recover');
  await page.getByLabel('Paste your recovery kit').fill(JSON.stringify(kit));
  await page.getByRole('button', { name: 'Load recovery kit' }).click();
  await expect(page.getByRole('heading', { name: 'Locked outputs' })).toBeVisible();
  return page.locator('section').filter({ has: page.getByRole('heading', { name: 'Locked outputs' }) }).last();
}

for (const [label, kit, reason] of [
  ['address alone', { address }, 'This kit does not specify a network.'],
  ['script alone', { ...script, network: 'mainnet' }, 'This kit has no P2SH address.'],
  ['unsupported network', { ...script, address, network: 'example-network' }, 'This page cannot check balances on example-network.'],
]) {
  test('Recovery explains missing output evidence for ' + label, async ({ page }) => {
    const reads = [];
    page.on('request', request => {
      if (/\/address(es)?\//.test(new URL(request.url()).pathname)) reads.push(request.url());
    });
    const outputs = await openKit(page, kit);
    await expect(outputs).toContainText('Balance check unavailable');
    await expect(page.locator('.recover-page')).not.toContainText(/Nothing is wrong|exactly what settles|where the funds are locked|no public node this page can read/i);
    await expect(outputs).toContainText(reason);
    await expect(outputs).toContainText('Verify the address, network and redeem script against the original funding output.');
    if (kit.redeem_script_hex) {
      await expect(page.getByText('Not ready yet:').locator('..')).toContainText(reason);
      await expect(page.getByRole('button', { name: 'Sign & export' })).toBeDisabled();
    } else {
      await expect(page.getByText(/This kit has no redeem script\./)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Sign & export' })).toHaveCount(0);
    }
    await expect(outputs.getByRole('button', { name: 'Refresh outputs' })).toHaveCount(0);
    expect(reads).toEqual([]);
  });
}

test('Recovery distinguishes a failed output check from a verified balance', async ({ page }) => {
  const reads = [];
  await page.route(/\/address(es)?\//, route => {
    reads.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 400, json: { error: 'Fictional unavailable record' } });
  });
  const outputs = await openKit(page, { ...script, address, network: 'mainnet' });
  await expect(outputs).toContainText('Could not verify the current address outputs.');
  await expect(page.locator('.recover-page')).not.toContainText(/Funds locked here|No public Kaspa node could be reached|no balance at this address|already settled/i);
  await expect(page.getByText('Not ready yet:').locator('..')).toContainText('This page could not verify the unspent outputs.');
  await expect(page.getByRole('button', { name: 'Sign & export' })).toBeDisabled();
  await expect(outputs.getByRole('button', { name: 'Refresh outputs' })).toBeEnabled();
  expect(reads.some(path => path.endsWith('/utxos'))).toBe(true);
});
