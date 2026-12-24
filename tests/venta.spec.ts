import { expect, test, verifiedAccount, mailToken } from './fixture';

test('venta', async ({ api, page }) => {
  const owner = await verifiedAccount(page.request);
  const request = page.request;
  const root = '/api/v1/';
  async function business(name: string) {
    const { businessId, branchId } = await (await request.post(root + 'businesses', {
      headers: owner.headers, data: { name, branchName: 'Central' }
    })).json();
    return { ...owner.headers, 'X-Business-Id': businessId, 'X-Branch-Id': branchId };
  }
  const headers = await business('Andes');
  const foreign = await business('Valle');
  const post = (path: string, data: unknown) => request.post(root + path, { headers, data });
  const { branchId } = await (await post('branches', { name: 'Sur' })).json();
  const other = { ...headers, 'X-Branch-Id': branchId };
  const { contactId: customerId } = await (await post('contacts', { name: 'Ana', kind: 'customer' })).json();
  const variant = { price: 101, cost: 50, sku: 'CAF', barcode: '00123', channels: ['pos'] };
  const { productId, variantIds: [variantId, webId] } = await (await post('products', {
    name: 'Café', category: 'Grano', variants: [variant, { ...variant, sku: 'WEB', barcode: '009', channels: ['web'] }]
  })).json();
  const photo = { name: 'qr.png', mimeType: 'image/png', buffer: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') };
  const { photoId } = await (await request.post(root + 'media', { headers, multipart: { file: photo } })).json();
  const qr = root + 'branches/' + headers['X-Branch-Id'] + '/qr';
  expect((await request.put(qr, { headers, data: { photoId } })).status()).toBe(204);
  expect((await request.put(qr, { headers: other, data: { photoId } })).status()).toBe(404);
  expect((await request.put(root + 'branches/' + foreign['X-Branch-Id'] + '/qr',
    { headers: foreign, data: { photoId } })).status()).toBe(404);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/negocios');
  await page.getByRole('link', { name: 'Caja', exact: true }).click();
  await page.getByLabel('Fondo inicial').fill('10');
  await page.getByRole('button', { name: 'Abrir turno' }).click();
  const search = page.getByLabel('Buscar o escanear');
  await search.fill('00123');
  await search.press('Enter');
  await page.getByLabel('Cantidad de Café').fill('1,5');
  await page.getByLabel('Efectivo (Bs)').fill('1');
  await page.getByLabel('QR (Bs)').fill('0,52');
  await expect(page.getByRole('img', { name: 'QR de la sucursal' })).toBeVisible();
  await expect.poll(() => page.getByRole('img', { name: 'QR de la sucursal' })
    .evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(1);
  const confirmed = page.getByLabel('Verifiqué el pago QR');
  await expect(confirmed).not.toBeChecked();
  await confirmed.check();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  const original = page.waitForRequest('**/api/v1/sales');
  await page.route('**/api/v1/sales', async route => {
    expect((await route.fetch()).status()).toBe(201);
    await route.abort();
  }, { times: 1 });
  await page.getByRole('button', { name: 'Confirmar venta' }).click();
  const first = (await original).postDataJSON();
  const again = page.getByRole('button', { name: 'Reintentar' });
  await expect(again).toBeVisible();
  await page.context().clearCookies();
  const expired = page.waitForResponse('**/api/v1/sales');
  await again.click();
  expect((await expired).status()).toBe(401);
  await expect(again).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmar venta' })).toBeDisabled();
  const popup = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Recuperar sesión' }).click();
  const login = await popup;
  await login.getByLabel('Correo electrónico').fill(owner.email);
  await login.getByLabel('Contraseña').fill('Clave de prueba 123');
  await login.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(login.getByText(owner.email)).toBeVisible();
  await login.close();
  headers['X-CSRF-Token'] = (await request.get(root + 'me')).headers()['x-csrf-token'];

  // Otro rechazo, esta vez por un token CSRF desactualizado.
  await page.route('**/api/v1/sales', route => route.continue({
    headers: { ...route.request().headers(), 'x-csrf-token': 'anterior' }
  }), { times: 1 });
  const forbidden = page.waitForResponse('**/api/v1/sales');
  await again.click();
  expect((await forbidden).status()).toBe(403);
  await expect(again).toBeVisible();
  const retry = page.waitForResponse('**/api/v1/sales');
  await page.getByRole('button', { name: 'Reintentar' }).click();
  const response = await retry;
  const command = response.request().postDataJSON();
  expect(command).toEqual(first);
  const { saleId, total, due } = await response.json();
  expect(due).toBe(0);
  const expected = async () => (await (await request.get(root + 'shifts/active/' + command.deviceId, { headers })).json()).shift.expected;
  await expect(page.getByText('Bs 11,00', { exact: true })).toBeVisible();
  const cashDelta = (await expected()) - 1000;
  const receipt = root + 'sales/' + saleId;
  for (const scope of [other, foreign]) {
    expect((await request.get(receipt, { headers: scope })).status()).toBe(404);
  }
  await expect(page.getByText('Café · CAF')).toBeVisible();
  const product = root + 'products/' + productId;
  expect((await request.patch(product, { headers, data: { name: 'Café molido',
    variants: [{ ...variant, variantId, price: 201 }] } })).status()).toBe(204);
  const fetchReceipt = page.waitForResponse('**' + receipt);
  await page.getByRole('button', { name: 'Reimprimir' }).click();
  const reprint = await (await fetchReceipt).json();
  expect(reprint.lines).toMatchObject([{ name: 'Café', sku: 'CAF', qty: '1.5', price: 101, total: 152 }]);
  expect(reprint.payments).toMatchObject([{ method: 'cash', amount: 100, verified: true },
    { method: 'qr', amount: 52, verified: true }]);
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByText('Comprobante interno')).toBeVisible();
  await expect(page.getByText('Arqueo')).toBeHidden();
  await page.emulateMedia({ media: 'screen' });

  // Retrasar una reimpresión hasta que el siguiente comprobante ya esté visible.
  await page.evaluate(() => { window.print = () => { document.body.dataset.stalePrint = 'yes'; }; });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**' + receipt, async route => {
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
  }, { times: 1 });
  const delayed = page.waitForRequest('**' + receipt);
  await page.getByRole('button', { name: 'Reimprimir' }).click();
  await delayed;
  await page.getByRole('button', { name: 'Nueva venta' }).click();
  await search.fill('CAF');
  await search.press('Enter');
  await page.getByLabel('Cliente').selectOption(customerId);
  await page.getByLabel('Tarjeta (Bs)').fill('1');
  await page.getByLabel('Transferencia (Bs)').fill('1,01');
  await page.getByLabel('Verifiqué el pago con tarjeta').check();
  await expect(page.getByLabel('Verifiqué la transferencia')).not.toBeChecked();
  const partial = page.waitForResponse('**/api/v1/sales');
  await page.getByRole('button', { name: 'Confirmar venta' }).click();
  const second = await (await partial).json();
  expect(second).toMatchObject({ total: 201, due: 101 });
  expect(await (await request.get(root + 'sales/' + second.saleId, { headers })).json()).toMatchObject({
    customerId, payments: [{ method: 'card', verified: true }, { method: 'transfer', verified: false }]
  });

  const printed = page.getByRole('article');
  await expect(printed).toContainText('Café molido · CAF');
  const lateResponse = page.waitForResponse('**' + receipt);
  release();
  await (await lateResponse).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await printed.innerText()).toContain('Café molido · CAF');
  expect(await printed.innerText()).toContain(second.saleId);
  expect(await page.evaluate(() => document.body.dataset.stalePrint)).toBeUndefined();

  const line = { variantId, qty: '1', price: 201 };
  const payment = { method: 'qr', amount: 201, verified: false };
  const sale = (lines: object[], payments: object[] = [payment]) => ({
    ...command, operationId: crypto.randomUUID(), payload: { lines, payments }
  });
  expect((await post('sales', { ...command, operationId: crypto.randomUUID() })).status()).toBe(409);
  expect((await post('sales', { ...sale([line]), operationId: command.operationId })).status()).toBe(409);
  expect((await post('sales', sale([{ ...line, variantId: webId, price: 101 }], [{ ...payment, amount: 101 }]))).status()).toBe(409);
  for (const data of [sale([]), sale([line, line]), sale([line], []),
      sale([{ ...line, qty: '1.0001' }]), sale([{ ...line, qty: '999999999999999' }]),
      sale([line], [{ ...payment, amount: 202 }]), sale([line], [{ ...payment, method: 'other' }])]) {
    expect((await post('sales', data)).status()).toBe(422);
  }
  const pending = await (await post('sales', sale([line]))).json();
  expect(pending.due).toBe(201);
  const unverifiedPaid = pending.total - pending.due;
  expect([total,cashDelta,reprint.total,unverifiedPaid]).toEqual([152,100,152,0]);
  const history = await (await request.get(root + 'stock/' + variantId + '/movements', { headers })).json();
  expect(history).toMatchObject({ sum: '-3.5', items: [
    { origin: 'sale', qty: '-1', saleId: pending.saleId }, { saleId: second.saleId }, { origin: 'sale', qty: '-1.5', saleId }
  ] });

  // El arqueo excedería el límite seguro después de descontar stock. Toda la venta debe revertirse.
  const full = { shiftId: crypto.randomUUID(), deviceId: crypto.randomUUID() };
  expect((await post('shifts', { ...full, opening: Number.MAX_SAFE_INTEGER })).status()).toBe(201);
  const overflow = { ...sale([line], [{ method: 'cash', amount: 201, verified: true }]), ...full };
  expect((await post('sales', overflow)).status()).toBe(422);
  expect(await (await request.get(root + 'stock/' + variantId, { headers })).json()).toMatchObject({ onHand: '-3.5' });

  const worker = await verifiedAccount(api);
  await post('invites', { email: worker.email, role: 'cashier', branchIds: [headers['X-Branch-Id']] });
  const token = await mailToken(api, worker.email, 'Invitación a Kantu');
  expect((await api.post('invites/accept', { headers: worker.headers, data: { token } })).status()).toBe(204);
  const cashier = { ...headers, ...worker.headers };
  expect((await api.get(receipt, { headers: cashier })).status()).toBe(404);
  expect((await api.put(qr, { headers: cashier, data: { photoId } })).status()).toBe(403);
  expect((await api.post('sales', { headers: cashier, data: command })).status()).toBe(404);
  const own = { shiftId: crypto.randomUUID(), deviceId: crypto.randomUUID() };
  expect((await api.post('shifts', { headers: cashier, data: { ...own, opening: 0 } })).status()).toBe(201);
  const credit = { ...sale([line], []), ...own, payload: { lines: [line], customerId, payments: [] } };
  expect((await api.post('sales', { headers: cashier, data: credit })).status()).toBe(403);
  const data = { ...sale([line], [{ method: 'card', amount: 100, verified: true },
    { method: 'transfer', amount: 101, verified: true }]), ...own };
  const clerkSale = () => api.post('sales', { headers: cashier, data });
  const race = await Promise.all([clerkSale(), clerkSale()]);
  expect(race.map(r => r.status())).toEqual([201, 201]);
  const sold = await race[0].json();
  expect(sold).toMatchObject({ due: 0, total: 201 });
  expect(await race[1].json()).toEqual(sold);
  expect((await api.get(root + 'sales/' + sold.saleId, { headers: cashier })).status()).toBe(200);
  expect(await (await request.get(root + 'stock/' + variantId, { headers })).json()).toMatchObject({ onHand: '-4.5' });
  expect(await expected()).toBe(1100);
  expect((await post('shifts/close', { ...command, operationId: crypto.randomUUID(), payload: { counted: 1100 } })).status()).toBe(200);
  expect((await post('sales', sale([line]))).status()).toBe(409);
  expect((await (await post('sales', command)).json()).saleId).toBe(saleId);
});
