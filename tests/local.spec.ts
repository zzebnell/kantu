import { expect, test, verifiedAccount } from './fixture';

test('local', async ({ page, context }) => {
  const api = page.request;
  const owner = await verifiedAccount(api);
  const root = '/api/v1/';
  async function prepare(name: string, barcode: string) {
    const { businessId, branchId } = await (await api.post(root + 'businesses', {
      headers: owner.headers, data: { name, branchName: 'Central' }
    })).json();
    const headers = { ...owner.headers, 'X-Business-Id': businessId, 'X-Branch-Id': branchId };
    const variant = { sku: 'SKU-' + name, barcode, price: 234, cost: 50, channels: ['pos'] };
    expect((await api.post(root + 'products', { headers, data: {
      name: 'Pan ' + name, category: 'Pan', variants: [variant, { ...variant, sku: 'WEB', barcode: '99', channels: ['web'] }]
    } })).ok()).toBeTruthy();
    expect((await api.post(root + 'contacts', { headers, data: { name: 'Ana ' + name, kind: 'customer' } })).ok()).toBeTruthy();
    await page.goto('/cuenta');
    await page.evaluate(({ key, scope }) => sessionStorage.setItem(key, JSON.stringify(scope)),
      { key: 'scope:' + owner.userId, scope: { businessId, branchId } });
    await page.goto('/caja');
    await page.getByLabel('Fondo inicial').fill('10');
    await page.getByRole('button', { name: 'Abrir turno' }).click();
    await expect(page.getByRole('heading', { name: 'Turno abierto' })).toBeVisible();
    const key = ['kantu.device', owner.userId, businessId, branchId].join(':');
    const deviceId = await page.evaluate(key => localStorage.getItem(key)!, key);
    const snapshot = (id: string) => api.get(root + 'bootstrap', { headers: { ...headers, 'X-Device-Id': id } });
    expect((await api.get(root + 'bootstrap', { headers })).status()).toBe(422);
    const response = await snapshot(deviceId);
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toContain('no-store');
    expect(await response.json()).toMatchObject({
      cursor: expect.any(Number), variants: [{ sku: variant.sku, price: 234, barcode }],
      customers: [{ name: 'Ana ' + name }], stock: [{ onHand: '0' }],
      permissions: { canExpense: true }, shift: { expected: 1000 }
    });
    expect((await snapshot(crypto.randomUUID())).status()).toBe(404);
    await page.getByRole('button', { name: 'Preparar sin conexión' }).click();
    await expect(page.getByText('Caja preparada', { exact: true })).toBeVisible();
    return { key, deviceId };
  }
  await prepare('Andes', '001');
  const { key, deviceId } = await prepare('Valle', '002');
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText(/Sin conexión · 0 pendientes/)).toBeVisible();
  await expect(page.getByText('Turno abierto')).toBeVisible();
  const search = page.getByLabel('Buscar producto o cliente');
  for (const query of ['SKU-Andes', 'Ana Andes']) {
    await search.fill(query);
    await expect(page.getByText('Sin coincidencias')).toBeVisible();
  }
  await expect(page.getByText(/Andes/)).toHaveCount(0);
  const hitsA = await page.getByText(/Andes/).count();
  for (const query of ['002', 'SKU-Valle', 'Ana Valle']) {
    await search.fill(query);
    await expect(page.getByText(query === 'Ana Valle' ? 'Ana Valle' : /Pan Valle/)).toBeVisible();
  }
  const localB = await search.isVisible();
  expect(await page.evaluate(async () => {
    const keys = await Promise.all((await caches.keys()).map(async key => (await caches.open(key)).keys()));
    return keys.flat().filter(r => new URL(r.url).pathname.startsWith('/api/')).length;
  })).toBe(0);
  await page.evaluate(key => localStorage.setItem(key, crypto.randomUUID()), key);
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('Conéctate');
  const newDeviceReady = await search.isVisible();
  expect([hitsA, localB, newDeviceReady]).toEqual([0, true, false]);
  await context.setOffline(false);
  await page.evaluate(({ key, deviceId }) => localStorage.setItem(key, deviceId), { key, deviceId });
  await page.reload();
  await expect(page.getByText('Caja preparada', { exact: true })).toBeVisible();
  const account = await context.newPage();
  await account.goto('/cuenta');
  await account.getByRole('button', { name: 'Cerrar sesión' }).click();
  await expect(account.getByRole('button', { name: 'Entrar', exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Conéctate');
  await expect(page.getByText(/Valle/)).toHaveCount(0);
  await context.setOffline(true);
  await page.goto('/caja');
  await expect(page.getByRole('alert')).toContainText('Conéctate');
  await expect(search).toHaveCount(0);
});
