import { expect, test, verifiedAccount, mailToken } from './fixture';

test('stock', async ({ api, page }) => {
  const owner = await verifiedAccount(page.request);
  const root = '/api/v1/';
  const request = page.request;
  async function business(name: string) {
    const { businessId, branchId } = await (await request.post(root + 'businesses', {
      headers: owner.headers, data: { name, branchName: 'Central' }
    })).json();
    return { ...owner.headers, 'X-Business-Id': businessId, 'X-Branch-Id': branchId };
  }
  const headers = await business('Andes');
  const foreign = await business('Valle');
  const post = (path: string, data: unknown, scope = headers) => request.post(root + path, { headers: scope, data });
  const { branchId } = await (await post('branches', { name: 'Sur' })).json();
  const other = { ...headers, 'X-Branch-Id': branchId };
  const { variantIds: [variantId] } = await (await post('products', { name: 'Café', category: 'Grano',
    variants: [{ sku: 'CAF', cost: 100, price: 200, channels: ['pos'] }] })).json();
  const contact = async (kind: string, scope = headers) =>
    (await (await post('contacts', { name: 'Andina', kind }, scope)).json()).contactId;
  const supplierId = await contact('supplier');
  const line = { variantId, qty: '10', cost: 120 };
  const purchase = { supplierId, lines: [line] };
  const buy = await post('purchases', purchase);
  expect(buy.status()).toBe(201);
  const { purchaseId } = await buy.json();
  expect(purchaseId).toBeTruthy();
  const adjustment = { variantId, qty: '-0.125', reason: 'Merma' };
  const { movementId } = await (await post('adjustments', adjustment)).json();
  expect(movementId).toBeTruthy();
  const invalid = await post('adjustments', { ...adjustment, reason: '  ' });
  for (const qty of ['0', '-0.000', '1e3', '1.0001', '.5', '1.', 1]) {
    expect((await post('adjustments', { ...adjustment, qty })).status()).toBe(422);
  }
  for (const lines of [[], [{ ...line, qty: '-1' }], [{ ...line, cost: -1 }]]) {
    expect((await post('purchases', { supplierId, lines })).status()).toBe(422);
  }
  const archived = await contact('supplier');
  await request.patch(root + 'contacts/' + archived, { headers, data: { archived: true } });
  for (const id of [archived, await contact('customer'), await contact('supplier', foreign)]) {
    expect((await post('purchases', { ...purchase, supplierId: id })).status()).toBe(404);
  }
  expect((await post('purchases', { supplierId, lines: [line, { ...line, variantId: 'ffffffff-ffff-ffff-ffff-ffffffffffff' }] })).status()).toBe(404);
  const path = root + 'stock/' + variantId;
  const history = path + '/movements';
  expect((await request.get(path, { headers: foreign })).status()).toBe(404);
  expect((await post('adjustments', adjustment, foreign)).status()).toBe(404);
  expect(await (await request.get(path, { headers: other })).json()).toEqual({ onHand: '0', available: '0' });
  expect(await (await request.get(history, { headers: other })).json()).toMatchObject({ items: [], sum: '0' });
  const { onHand: balance, available } = await (await request.get(path, { headers })).json();
  const { sum, items } = await (await request.get(history, { headers })).json();
  expect([balance, sum, invalid.status()]).toEqual(['9.875', '9.875', 422]);
  expect(available).toBe(balance);
  expect(items).toMatchObject([{ movementId, reason: 'Merma', qty: '-0.125', userId: owner.userId },
    { purchaseId, cost: 120, qty: '10', branchId: headers['X-Branch-Id'] }]);
  const worker = await verifiedAccount(api);
  await request.post(root + 'invites', { headers, data: { email: worker.email, role: 'cashier',
    branchIds: [headers['X-Branch-Id']] } });
  const token = await mailToken(api, worker.email, 'Invitación a Kantu');
  expect((await api.post('invites/accept', { headers: worker.headers, data: { token } })).status()).toBe(204);
  const cashier = { ...headers, ...worker.headers };
  expect(await (await api.get(path, { headers: cashier })).json()).toEqual({ onHand: balance, available });
  expect((await api.get(history, { headers: cashier })).status()).toBe(403);
  expect((await api.post('purchases', { headers: cashier, data: purchase })).status()).toBe(403);
  expect((await api.post('adjustments', { headers: cashier, data: adjustment })).status()).toBe(403);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/negocios');
  await page.getByRole('link', { name: 'Inventario' }).click();
  await expect(page.getByText('Merma')).toBeVisible();
  await page.getByLabel('Proveedor').selectOption(supplierId);
  await page.getByLabel('Cantidad').fill('0,125');
  await page.getByLabel('Costo').fill('3,09');
  await page.getByRole('button', { name: 'Registrar compra' }).click();
  await expect(page.getByRole('status')).toContainText('Compra registrada');
  await page.getByRole('button', { name: 'Ajuste', exact: true }).click();
  await page.getByLabel('Cantidad').fill('-0,001');
  await page.getByLabel('Motivo').fill('Muestra');
  await page.getByRole('button', { name: 'Registrar ajuste' }).click();
  await expect(page.getByText('Muestra')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  const after = await (await request.get(history, { headers })).json();
  expect(after.sum).toBe('9.999');
  expect(after.items[1]).toMatchObject({ cost: 309, qty: '0.125' });
});
