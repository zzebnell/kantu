import { expect, test, verifiedAccount } from './fixture';

test('cola', async ({ page, context }) => {
  const api = page.request;
  const owner = await verifiedAccount(api);
  const { businessId, branchId } = await (await api.post('/api/v1/businesses', {
    headers: owner.headers, data: { name: 'Cordillera', branchName: 'Central' }
  })).json();
  const headers = { ...owner.headers, 'X-Business-Id': businessId, 'X-Branch-Id': branchId };
  expect((await api.post('/api/v1/products', { headers, data: {
    name: 'Pan', category: 'Pan', variants: [{ sku: 'PAN', barcode: '123', price: 235, cost: 50, channels: ['pos'] }]
  } })).ok()).toBeTruthy();
  expect((await api.post('/api/v1/contacts', { headers, data: { name: 'Ana', kind: 'customer' } })).ok()).toBeTruthy();
  const photo = { name: 'qr.png', mimeType: 'image/png', buffer: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') };
  const { photoId } = await (await api.post('/api/v1/media', { headers, multipart: { file: photo } })).json();
  const qr = '/api/v1/branches/' + branchId + '/qr';
  expect((await api.put(qr, { headers, data: { photoId } })).status()).toBe(204);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  async function open(value: string) {
    await page.getByLabel('Fondo inicial').fill(value);
    await button('Abrir turno').click();
    await expect(page.getByText('Turno abierto', { exact: true })).toBeVisible();
  }
  await page.goto('/caja');
  await open('10');
  await button('Preparar sin conexión').click();
  await expect(page.getByText('Caja preparada', { exact: true })).toBeVisible();
  // Recreate a previously prepared cashier's v1 database using the downloaded data.
  await page.evaluate(async () => {
    const { userId, businessId, branchId, deviceId } = JSON.parse(localStorage['kantu.prepared']);
    const name = ['kantu.device', userId, businessId, branchId, deviceId].join(':');
    const request = indexedDB.open(name);
    await new Promise(resolve => request.onsuccess = resolve);
    const tx = request.result.transaction(['snapshot', 'variants']);
    const snapshot = tx.objectStore('snapshot').get('current');
    const variants = tx.objectStore('variants').getAll();
    await new Promise(resolve => tx.oncomplete = resolve);
    request.result.close();
    const drop = indexedDB.deleteDatabase(name);
    await new Promise(resolve => drop.onsuccess = resolve);
    const legacy = indexedDB.open(name, 1);
    legacy.onupgradeneeded = () => {
      delete snapshot.result.pendingCount;
      snapshot.result.permissions.canCredit = false;
      legacy.result.createObjectStore('snapshot').put(snapshot.result, 'current');
      const store = legacy.result.createObjectStore('variants', { keyPath: 'variantId' });
      store.createIndex('sku', 'sku');
      store.createIndex('barcode', 'barcode');
      for (const variant of variants.result) store.put(variant);
    };
    await new Promise(resolve => legacy.onsuccess = resolve);
    legacy.result.close();
  });
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText(/Sin conexión · 0 pendientes/)).toBeVisible();
  const scan = async (tab: typeof page) => {
    const input = tab.getByLabel('Buscar o escanear');
    await expect(input).toBeEnabled();
    await input.fill('123');
    await input.press('Enter');
    await tab.getByLabel('Efectivo (Bs)').fill('1');
  };
  await scan(page);
  const confirm = button('Confirmar venta');
  await page.getByRole('combobox', { name: 'Cliente' }).selectOption({ label: 'Ana' });
  await expect(page.getByLabel(/Autorizar fiado/)).toHaveCount(0);
  await expect(confirm).toBeDisabled();
  await page.getByLabel('QR (Bs)').fill('1');
  await context.setOffline(false);
  await expect(page.getByText(/En línea · 0 pendientes/)).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Cliente' })).toHaveValue(/.+/);
  await expect(page.getByLabel('Efectivo (Bs)')).toHaveValue('1');
  await expect(page.getByLabel('Autorizar fiado de Bs 0,35')).toBeVisible();
  await expect.poll(() => page.locator('img[alt="QR de la sucursal"]').evaluateAll(
    images => images.some(image => (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
  await button('Actualizar copia').click();
  await expect(button('Actualizar copia')).toBeEnabled();
  await context.setOffline(true);
  await page.reload();
  await scan(page);
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Cantidad de Pan').fill('1,5');
  await page.getByRole('combobox', { name: 'Cliente' }).selectOption({ label: 'Ana' });
  await page.getByLabel('QR (Bs)').fill('1');
  await expect(page.getByLabel('Verifiqué el pago QR')).toHaveCount(0);
  await page.getByLabel('Autorizar fiado de Bs 1,53').check();
  await confirm.click();
  const receipt = page.locator('.receipt');
  await expect(receipt).toContainText('Bs 3,53');
  await expect(receipt).toContainText('Bs 2,53');
  await page.evaluate(() => { window.print = () => document.title = 'Impreso'; });
  await button('Reimprimir').click();
  await expect(page).toHaveTitle('Impreso');
  await page.getByLabel('Buscar producto o cliente').fill('PAN');
  await expect(page.locator('article p').first()).toContainText('Disponible -1.5');
  await page.getByLabel('Efectivo contado').fill('11');
  await button('Cerrar turno').click();
  await expect(page.getByRole('status')).toContainText('provisional');
  await open('8');
  await page.reload();
  await expect(page.getByText(/Sin conexión · 3 pendientes/)).toBeVisible();
  await expect(page.getByText('Fondo inicial Bs 8,00')).toBeVisible();
  const canPayDebt = await page.getByRole('link', { name: 'Deudas' }).isVisible();
  await page.getByRole('combobox', { name: 'Comprobantes locales' }).selectOption({ index: 1 });
  await expect(receipt).toContainText('Bs 3,53');
  await button('Nueva venta').click();
  await scan(page);
  await page.getByLabel('Efectivo (Bs)').fill('2,35');
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      if (this.name === 'commands') {
        IDBObjectStore.prototype.add = add;
        throw new DOMException('full', 'QuotaExceededError');
      }
      return add.apply(this, args);
    };
  });
  await confirm.click();
  await expect(page.getByRole('alert')).toContainText('almacenamiento');
  const falseSuccess = await receipt.isVisible();
  const read = () => page.evaluate(async () => {
    const { userId, businessId, branchId, deviceId } = JSON.parse(localStorage['kantu.prepared']);
    const request = indexedDB.open(['kantu.device', userId, businessId, branchId, deviceId].join(':'));
    await new Promise(resolve => request.onsuccess = resolve);
    const tx = request.result.transaction(['commands', 'receipts', 'snapshot']);
    const commands = tx.objectStore('commands').getAll();
    const receipts = tx.objectStore('receipts').getAll();
    const snapshot = tx.objectStore('snapshot').get('current');
    await new Promise(resolve => tx.oncomplete = resolve);
    request.result.close();
    return { commands: commands.result, receipts: receipts.result, snapshot: snapshot.result };
  });
  const { commands, receipts, snapshot } = await read();
  const kinds = commands.map(c => c.kind);
  expect([kinds, receipts.length - 1, falseSuccess, canPayDebt]).toEqual([['sale','close','open'],0,false,false]);
  expect(snapshot.shift.expected).toBe(800);
  expect(snapshot.stock[0].onHand).toBe('-1.5');
  expect(commands[0].payload.lines[0]).toMatchObject({ qty: '1.5', price: 235 });
  expect(commands[0].payload.customerId).toBe(snapshot.customers[0].contactId);
  expect(receipts[0]).toMatchObject({ saleId: commands[0].operationId, total: 353, due: 253 });
  // Hold synchronization while exercising unsent recovery across tabs and sessions.
  await context.route("**/api/v1/sync", route => route.abort());
  const other = await context.newPage();
  await other.goto('/caja');
  await scan(other);
  await other.getByLabel('Efectivo (Bs)').fill('2,35');
  await Promise.all([confirm.click(), other.getByRole('button', { name: 'Confirmar venta' }).click()]);
  await expect(receipt).toBeVisible();
  await expect(other.locator('.receipt')).toBeVisible();
  const result = await read();
  expect(result.commands.map(c => c.sequence)).toEqual([1,2,3,4,5]);
  for (const c of result.commands) expect(c.operationId).toMatch(/^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  expect(result.snapshot.shift.expected).toBe(1270);
  expect(result.receipts).toHaveLength(3);
  await context.setOffline(false);
  await page.reload();
  await expect(page.getByText(/5 pendientes/)).toBeVisible();
  await expect(page.getByText('Bs 12,70')).toBeVisible();
  await other.goto('/cuenta');
  await other.getByRole('button', { name: 'Cerrar sesión' }).click();
  await expect(page.getByRole('alert')).toContainText('Conéctate');
  await expect(page.getByText('Bs 12,70')).toHaveCount(0);
  expect((await api.post('/api/v1/auth/login', { data: {
    email: owner.email, password: 'Clave de prueba 123'
  } })).status()).toBe(204);
  await page.reload();
  await expect(button('Preparar sin conexión')).toBeVisible();
  await expect(page.getByLabel('Buscar o escanear')).toHaveCount(0);
  await button('Preparar sin conexión').click();
  await expect(page.getByText(/5 pendientes/)).toBeVisible();
  await expect(page.getByText('Bs 12,70')).toBeVisible();
  expect((await read()).commands).toEqual(result.commands);
});
