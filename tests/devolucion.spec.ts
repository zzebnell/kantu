import { expect, test, verifiedAccount, mailToken } from './fixture';

test('devolucion', async ({ api, page }) => {
  const request = page.request;
  const owner = await verifiedAccount(request);
  const root = '/api/v1/';
  async function business(name: string) {
    const { businessId, branchId } = await (await request.post(root + 'businesses', {
      headers: owner.headers, data: { name, branchName: 'Central' }
    })).json();
    return { ...owner.headers, 'X-Business-Id': businessId, 'X-Branch-Id': branchId };
  }
  const headers = await business('Andes');
  const post = (path: string, data: unknown) => request.post(root + path, { headers, data });
  const { contactId: customerId } = await (await post('contacts', { name: 'Ana', kind: 'customer' })).json();
  const { variantIds: [variantId] } = await (await post('products', {
    name: 'Café', category: 'Grano', variants: [{ price: 5000, cost: 50, sku: 'CAF', barcode: '00123', channels: ['pos'] }]
  })).json();
  const worker = await verifiedAccount(api);
  await post('invites', { email: worker.email, role: 'cashier', branchIds: [headers['X-Branch-Id']] });
  const token = await mailToken(api, worker.email, 'Invitación a Kantu');
  expect((await api.post('invites/accept', { headers: worker.headers, data: { token } })).status()).toBe(204);
  const clerk = { ...headers, ...worker.headers };
  const register = () => ({ shiftId: crypto.randomUUID(), deviceId: crypto.randomUUID() });
  const a = register(), b = register();
  expect((await post('shifts', { ...a, opening: 0 })).status()).toBe(201);
  expect((await api.post('shifts', { headers: clerk, data: { ...b, opening: 0 } })).status()).toBe(201);
  const get = async (path: string) => (await request.get(root + path, { headers })).json();
  const sell = async (payments: object[], qty = '2') => (await post('sales', {
    ...a, operationId: crypto.randomUUID(), payload: { customerId, lines: [{ variantId, price: 5000, qty }], payments }
  })).json();
  const cash = [{ method: 'cash', verified: true, amount: 10000 }];
  const { saleId } = await sell(cash);
  const command = (qty = '', refundMethod = 'cash') => ({
    ...a, operationId: crypto.randomUUID(), payload: { kind: qty ? 'return' : 'void',
      lines: qty ? [{ variantId, qty }] : [], reason: 'Cambio', refundMethod }
  });
  const path = (id: string) => 'sales/' + id + '/returns';
  const first = command('1');
  const result = await post(path(saleId), first);
  expect(result.status()).toBe(201);
  const receipt = await result.json();
  expect(receipt).toMatchObject({ refund: 5000 });
  expect(await (await post(path(saleId), first)).json()).toEqual(receipt);
  expect((await post(path(saleId), command('2'))).status()).toBe(409);
  expect((await post(path(saleId), command())).status()).toBe(201);
  expect(await get('sales/' + saleId)).toMatchObject({ lines: [{ qty: '2', remainingQty: '0' }] });
  const extra = await post(path(saleId), command());
  const history = await get('stock/' + variantId + '/movements');
  expect(history.items).toMatchObject([{ origin: 'void', qty: '1', saleId },
    { origin: 'return', reason: 'Cambio', returnId: receipt.returnId, saleId, qty: '1' }, { origin: 'sale', qty: '-2' }]);
  const restored = Number(history.sum) + 2;
  const expected = async () => (await get('shifts/active/' + a.deviceId)).shift.expected;
  const netCash = await expected();
  const attempt = (id: string) => api.post(path(id), { headers: clerk, data: { ...command(), ...b } });
  expect((await attempt(saleId)).status()).toBe(403);
  const live = await sell(cash);
  const denied = await attempt(live.saleId);
  expect([restored,netCash,extra.status(),denied.status()]).toEqual([2,0,409,403]);

  const mixed = await sell([{ method: 'qr', verified: true, amount: 3000 },
    { method: 'transfer', verified: false, amount: 1000 }]);
  const target = path(mixed.saleId);
  const payment = { ...a, operationId: receipt.returnId, payload: { amount: 1500, method: 'cash' } };
  expect(await (await post('debts/' + mixed.saleId + '/payments', payment)).json()).toEqual({ due: 5500 });
  expect(await (await post(target, command('1'))).json()).toMatchObject({ refund: 0 });
  expect(await get('debts')).toMatchObject({ items: [{ due: 500, credit: 500 }] });
  expect((await post(target, command('', 'transfer'))).status()).toBe(409);
  expect((await post(target, command())).status()).toBe(409);
  expect(await (await post(target, command('', 'original'))).json()).toMatchObject({
    refund: 4500, refunds: { cash: 1500, qr: 3000 }
  });
  expect(await expected()).toBe(10000);
  expect(await get('debts')).toEqual({ items: [] });
  expect(await get('sales/' + mixed.saleId)).toMatchObject({ total: 10000, due: 7000 });
  const c = register();
  await post('shifts', { ...c, opening: 0 });
  const race = await Promise.all([post(path(live.saleId), command()), post(path(live.saleId), { ...command(), ...c })]);
  expect(race.map(r => r.status()).sort()).toEqual([201,409]);

  const unpaid = await sell([]);
  const [paid, voided] = await Promise.all([
    api.post('debts/' + unpaid.saleId + '/payments', { headers: clerk, data: {
      ...b, operationId: crypto.randomUUID(), payload: { amount: 10000, method: 'cash' }
    } }),
    post(path(unpaid.saleId), command())
  ]);
  expect([200,409]).toContain(paid.status());
  expect(voided.status()).toBe(201);
  expect((await voided.json()).refund).toBe(paid.ok() ? 10000 : 0);
  expect(await get('debts')).toEqual({ items: [] });

  // Dos mitades de Bs 1,01 conservan el centavo de redondeo.
  const { variantIds: [fraction] } = await (await post('products', {
    name: 'Arroz', category: 'Grano', variants: [{ price: 101, cost: 20, sku: 'ARR', barcode: '003', channels: ['pos'] }]
  })).json();
  const { saleId: weighed } = await (await post('sales', {
    ...a, operationId: crypto.randomUUID(), payload: { lines: [{ variantId: fraction, qty: '1', price: 101 }],
      payments: [{ method: 'cash', verified: true, amount: 101 }] }
  })).json();
  const half = command('0.5');
  half.payload.lines[0].variantId = fraction;
  expect((await post(path(weighed), { ...half, payload: { ...half.payload, reason: ' ' } })).status()).toBe(422);
  expect(await (await post(path(weighed), half)).json()).toMatchObject({ refund: 51 });
  expect(await (await post(path(weighed), command())).json()).toMatchObject({ refund: 50 });

  const last = await sell(cash);
  const { branchId } = await (await post('branches', { name: 'Sur' })).json();
  const other = { ...headers, 'X-Branch-Id': branchId };
  const remote = register();
  expect((await request.post(root + 'shifts', { headers: other, data: { ...remote, opening: 0 } })).status()).toBe(201);
  expect((await request.post(root + path(last.saleId), { headers: other, data: { ...command(), ...remote } })).status()).toBe(404);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/caja');
  await page.getByLabel('Fondo inicial').fill('100');
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  await page.getByRole('link', { name: 'Devoluciones' }).click();
  await page.getByLabel('Código de venta').fill(last.saleId);
  await page.getByRole('button', { name: 'Buscar venta' }).click();
  await page.getByLabel('Devolver Café').fill('1');
  await page.getByLabel('Motivo').fill('Cambio');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await page.route('**/' + path(last.saleId), async route => {
    expect((await route.fetch()).status()).toBe(201);
    await route.abort();
  }, { times: 1 });
  await page.getByRole('button', { name: 'Confirmar devolución' }).click();
  await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible();
  const secondTab = await page.context().newPage();
  await secondTab.goto('/ventas');
  const secondRetry = secondTab.getByRole('button', { name: 'Reintentar' });
  await expect(secondRetry).toBeVisible();
  let extraRequests = 0;
  secondTab.on('request', req => {
    if (req.url().endsWith(path(last.saleId))) extraRequests++;
  });
  await page.reload();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const endpoint = '**/' + path(last.saleId);
  await page.route(endpoint, async route => {
    await gate;
    await route.continue();
  }, { times: 1 });
  const sending = page.waitForRequest(endpoint);
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await sending;
  await secondRetry.click();
  release();
  await expect(page.getByText(/Reembolso.*Bs 50,00/)).toBeVisible();
  await expect(secondTab.getByRole('alert')).toContainText('otra pestaña');
  await expect(secondTab.getByText(/Reembolso.*Bs/)).toHaveCount(0);
  expect(extraRequests).toBe(0);
  await secondTab.close();
  await page.getByRole('link', { name: 'Volver a caja' }).click();
  await expect(page.getByText('Bs 50,00', { exact: true })).toBeVisible();

  await page.goto('/inventario');
  await page.getByLabel('Producto, SKU o código de barras').fill('CAF');
  await page.getByRole('button', { name: 'Buscar' }).click();
  const movements = page.getByRole('article').filter({ hasText: saleId });
  await expect(movements.filter({ hasText: 'Devolución' })).toContainText('Cambio');
  await expect(movements.filter({ hasText: 'Anulación' })).toContainText('Cambio');
});
