import { expect, test, verifiedAccount, mailToken } from './fixture';

test('deuda', async ({ api, page }) => {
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
  const lines = [{ variantId, price: 5000, qty: '1' }];
  const sale = { ...a, operationId: crypto.randomUUID(), payload: { lines, payments: [], customerId } };
  const anonymous = await post('sales', { ...sale, payload: { lines, payments: [] } });
  expect((await api.post('sales', { headers: clerk, data: { ...sale, ...b } })).status()).toBe(403);
  const { saleId } = await (await post('sales', sale)).json();
  const path = 'debts/' + saleId + '/payments';
  const pay = (device: typeof a, amount = 5000, method = 'cash') =>
    ({ ...device, operationId: crypto.randomUUID(), payload: { amount, method } });
  const first = pay(a), second = pay(b);
  const clerkPay = (data: object) => api.post(path, { headers: clerk, data });
  const race = await Promise.all([post(path, first), clerkPay(second)]);
  const statuses = race.map(r => r.status());
  expect(statuses.slice().sort()).toEqual([200, 409]);
  const { due } = await race.find(r => r.ok())!.json();
  expect(await (await (race[0].ok() ? post(path, first) : clerkPay(second))).json()).toEqual({ due: 0 });
  const cash = async () => (await (await request.get(root + 'shifts/active/' + a.deviceId, { headers })).json()).shift.expected
    + (await (await api.get('shifts/active/' + b.deviceId, { headers: clerk })).json()).shift.expected;
  const cashDelta = await cash();
  expect([statuses.sort(),due,cashDelta,anonymous.status()]).toEqual([[200,409],0,5000,422]);
  expect((await clerkPay(pay(a))).status()).toBe(404);
  const mixed = await (await post('sales', { ...sale, operationId: crypto.randomUUID(), payload: {
    ...sale.payload, payments: [{ method: 'qr', amount: 2000, verified: false }]
  } })).json();
  const target = 'debts/' + mixed.saleId + '/payments';
  const debts = async () => (await api.get('debts', { headers: clerk })).json();
  expect(await debts()).toMatchObject({ items: [{ saleId: mixed.saleId, customerId, due: 5000, pending: 2000, credit: 3000 }] });
  expect((await post(target, pay(a, 0))).status()).toBe(422);
  expect((await post(target, pay(a, 5001))).status()).toBe(409);
  const qr = pay(b, 2000, 'qr');
  expect(await (await api.post(target, { headers: clerk, data: qr })).json()).toEqual({ due: 3000 });
  expect((await clerkPay(qr)).status()).toBe(409);
  expect(await cash()).toBe(5000);
  expect(await debts()).toMatchObject({ items: [{ due: 3000, pending: 0, credit: 3000 }] });
  expect((await api.get('sales/' + mixed.saleId, { headers: clerk })).status()).toBe(404);
  expect((await post(target, pay(a, 100, 'other'))).status()).toBe(422);
  expect((await api.post(target, { headers: clerk, data: { ...qr, payload: { amount: 1, method: 'qr' } } })).status()).toBe(409);
  const full = register();
  expect((await post('shifts', { ...full, opening: Number.MAX_SAFE_INTEGER })).status()).toBe(201);
  expect((await post(target, pay(full, 100))).status()).toBe(422);
  expect(await (await post(target, pay(a, 3000, 'card'))).json()).toEqual({ due: 0 });
  expect(await debts()).toEqual({ items: [] });
  expect(await cash()).toBe(5000);
  expect(await (await request.get(root + 'sales/' + mixed.saleId, { headers })).json()).toMatchObject({
    due: 5000, payments: [{ method: 'qr', amount: 2000, verified: false }]
  });
  // El cajero puede aceptar un cobro pendiente sin convertirlo en fiado anónimo.
  const manual = await (await api.post('sales', { headers: clerk, data: {
    ...b, operationId: crypto.randomUUID(), payload: { lines, payments: [{ method: 'qr', amount: 5000, verified: false }] }
  } })).json();
  expect(await debts()).toMatchObject({ items: [{ saleId: manual.saleId, customerId: null, due: 5000, pending: 5000, credit: 0 }] });
  expect(await (await post('debts/' + manual.saleId + '/payments', pay(a, 5000, 'transfer'))).json()).toEqual({ due: 0 });
  expect(await cash()).toBe(5000);
  const closed = { ...b, operationId: crypto.randomUUID(), payload: { counted: 0, reason: 'Entrega' } };
  expect((await api.post('shifts/close', { headers: clerk, data: closed })).status()).toBe(200);
  expect(await (await api.post(target, { headers: clerk, data: qr })).json()).toEqual({ due: 3000 });
  expect(await (await api.post(target, { headers: clerk, data: pay(b) })).json()).toEqual({ code: 'shift_closed' });

  // Desde una caja nueva, la autorización de fiado es explícita e independiente del QR pendiente.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/caja');
  await page.getByLabel('Fondo inicial').fill('5');
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  const search = page.getByLabel('Buscar o escanear');
  await search.fill('CAF');
  await search.press('Enter');
  const confirm = page.getByRole('button', { name: 'Confirmar venta' });
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Cliente').selectOption(customerId);
  await page.getByLabel('QR (Bs)').fill('10');
  await expect(confirm).toBeDisabled();
  await page.getByLabel(/Autorizar fiado/).check();
  const sold = page.waitForResponse('**/api/v1/sales');
  await confirm.click();
  const current = await (await sold).json();
  expect(await debts()).toMatchObject({ items: [{ saleId: current.saleId, pending: 1000, credit: 4000, due: 5000 }] });
  await page.getByRole('link', { name: 'Deudas' }).click();
  await expect(page.getByText('Ana', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /Abonar/ }).click();
  const submit = page.getByRole('button', { name: 'Registrar abono' });
  await page.getByLabel('Medio de pago').selectOption('qr');
  await page.getByLabel('Importe del abono').fill('10');
  await expect(submit).toBeDisabled();
  await page.getByLabel(/Verifiqué/).check();
  await expect(submit).toBeEnabled();
  await page.getByLabel('Medio de pago').selectOption('cash');
  await page.getByLabel('Importe del abono').fill('12,34');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await page.context().setOffline(true);
  await expect(submit).toBeDisabled();
  await page.context().setOffline(false);
  const endpoint = '**/debts/' + current.saleId + '/payments';
  await page.route(endpoint, async route => {
    expect((await route.fetch()).status()).toBe(200);
    await route.abort();
  }, { times: 1 });
  const original = page.waitForRequest(endpoint);
  await submit.click();
  const sent = (await original).postDataJSON();
  const retry = page.getByRole('button', { name: 'Reintentar' });
  await expect(retry).toBeVisible();
  await page.reload();
  await expect(retry).toBeVisible();
  await page.route(endpoint, route => route.continue({
    headers: { ...route.request().headers(), 'x-csrf-token': 'anterior' }
  }), { times: 1 });
  const forbidden = page.waitForResponse(endpoint);
  await retry.click();
  expect((await forbidden).status()).toBe(403);
  await expect(retry).toBeVisible();
  const repeated = page.waitForResponse(endpoint);
  await retry.click();
  const replay = await repeated;
  expect(replay.request().postDataJSON()).toEqual(sent);
  expect(await replay.json()).toEqual({ due: 3766 });
  await expect(page.getByText('Bs 37,66', { exact: true }).first()).toBeVisible();
  expect(await debts()).toMatchObject({ items: [{ due: 3766, pending: 0, credit: 3766 }] });
  await page.getByRole('link', { name: 'Caja', exact: true }).click();
  await expect(page.getByText('Bs 17,34', { exact: true })).toBeVisible();
  const { branchId } = await (await post('branches', { name: 'Sur' })).json();
  expect((await api.get('debts', { headers: { ...clerk, 'X-Branch-Id': branchId } })).status()).toBe(403);
  for (const scope of [{ ...headers, 'X-Branch-Id': branchId }, await business('Valle')]) {
    const c = register();
    expect((await request.post(root + 'shifts', { headers: scope, data: { ...c, opening: 0 } })).status()).toBe(201);
    expect(await (await request.get(root + 'debts', { headers: scope })).json()).toEqual({ items: [] });
    expect((await request.post(root + 'debts/' + current.saleId + '/payments', { headers: scope, data: pay(c, 100) })).status()).toBe(404);
  }
});
