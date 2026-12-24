import { expect, test, verifiedAccount } from './fixture';

test('cupos', async ({ api, browser }) => {
  const owner = await verifiedAccount(api);
  const { businessId, branchId } = await (await api.post('businesses', {
    headers: owner.headers, data: { name: 'Andes', branchName: 'Central' }
  })).json();
  const headers = { ...owner.headers, 'X-Business-Id': businessId, 'X-Branch-Id': branchId };
  const post = (path: string, data = {}) => api.post(path, { headers, data });
  const get = async (path: string) => (await api.get(path, { headers })).json();
  const { variantIds: [bread, rice] } = await (await post('products', { name: 'Alimento', category: 'Venta',
    variants: ['PAN','ARROZ'].map(sku => ({ sku, price: 100, cost: 50, channels: ['pos'] })) })).json();
  for (const variantId of [bread, rice])
    expect((await post('adjustments', { variantId, qty: '10', reason: 'Inicial' })).status()).toBe(201);
  const policy = (data: object) => api.put('policy', { headers, data });
  expect((await policy({ mode: 'strict' })).status()).toBe(204);
  expect((await policy({ mode: 'optimistic', variantId: bread })).status()).toBe(204);
  async function register(qty: string) {
    const ctx = await browser.newContext({ storageState: await api.storageState() });
    const page = await ctx.newPage();
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
    await page.goto('/caja');
    await page.getByLabel('Fondo inicial').fill('0');
    await click('Abrir turno');
    await expect(page.getByText('Turno abierto', { exact: true })).toBeVisible();
    const deviceId = await page.evaluate(key => localStorage.getItem(key)!,
      ['kantu.device', owner.userId, businessId, branchId].join(':'));
    const grant = await post('quotas', { deviceId, variantId: rice, qty });
    expect(grant.status()).toBe(201);
    const { quotaId } = await grant.json();
    await click('Preparar sin conexión');
    await expect(page.getByText('Caja preparada')).toBeVisible();
    async function disconnect() {
      await ctx.setOffline(true);
      await page.reload();
      await expect(page.getByText(/Sin conexión · 0 pendientes/)).toBeVisible();
    }
    async function sell(sku: string, qty: string) {
      const scan = page.getByLabel('Buscar o escanear');
      await scan.fill(sku);
      await scan.press('Enter');
      await page.getByLabel('Cantidad de Alimento').fill(qty);
      await page.getByLabel('Efectivo (Bs)').fill(qty);
      await click('Confirmar venta');
      await expect(page.locator('.receipt').or(page.getByRole('alert'))).toBeVisible();
      return page.locator('.receipt').isVisible();
    }
    return { ctx, page, disconnect, sell, click, deviceId, quotaId };
  }
  const a = await register('7'), b = await register('3');
  // Delay a pause until after reactivation and lose the first activation
  // acknowledgement after commit. Reload to prove retry survives a restart.
  let latePause: object = {};
  await a.page.route('**/api/v1/copies', route => {
    latePause = route.request().postDataJSON();
    return route.abort();
  }, { times: 1 });
  await a.click('Pausar copia');
  await expect(a.page.getByRole('alert')).toContainText('reintentar la pausa');
  await a.page.route('**/api/v1/copies', async route => {
    expect((await route.fetch()).status()).toBe(204);
    await route.abort();
  }, { times: 1 });
  await a.click('Preparar sin conexión');
  await expect(a.page.getByRole('alert')).toContainText('No se pudo preparar');
  await a.page.reload();
  await a.click('Preparar sin conexión');
  await expect(a.page.getByText('Caja preparada')).toBeVisible();
  expect((await post('copies', latePause)).status()).toBe(409);
  expect((await post('quotas/' + a.quotaId + '/release')).status()).toBe(409);
  expect(await get('stock/' + rice)).toEqual({ onHand: '10', available: '0' });
  expect((await post('adjustments', { variantId: rice, qty: '-1', reason: 'Merma' })).status()).toBe(409);
  const { branchId: toBranchId } = await (await post('branches', { name: 'Sur' })).json();
  expect((await post('transfers', { operationId: crypto.randomUUID(), toBranchId, variantId: rice, qty: '1' })).status()).toBe(409);
  const { shift } = await get('shifts/active/' + a.deviceId);
  expect((await post('sales', { operationId: crypto.randomUUID(), deviceId: a.deviceId, shiftId: shift.shiftId,
    payload: { lines: [{ variantId: rice, qty: '1', price: 100 }], payments: [{ method: 'cash', amount: 100, verified: true }] }
  })).status()).toBe(409);
  for (const d of [a,b]) {
    await d.disconnect();
    expect(await d.sell('PAN', d === a ? '7' : '5')).toBe(true);
    await d.click('Nueva venta');
  }
  expect(await a.sell('ARROZ','7')).toBe(true);
  const secondAllowed = await b.sell('ARROZ','5');
  expect((await post('copies', { deviceId: a.deviceId, token: crypto.randomUUID(), paused: true })).status()).toBe(409);
  const release = await post('quotas/' + a.quotaId + '/release');
  expect((await policy({ mode: 'strict', variantId: bread })).status()).toBe(409);
  for (const d of [a,b]) {
    await d.ctx.setOffline(false);
    await expect(d.page.getByText(/En línea · 0 pendientes/)).toBeVisible();
  }
  const balance = Number((await get('stock/' + bread)).onHand);
  const alerts = (await get('quotas')).alerts.length;
  expect([balance,alerts,secondAllowed,release.status()]).toEqual([-2,1,false,409]);
  expect(await get('stock/' + rice)).toEqual({ onHand: '3', available: '0' });
  await a.click('Pausar copia');
  await expect(a.page.getByText('Copia pausada.')).toBeVisible();
  expect((await post('quotas/' + a.quotaId + '/release')).status()).toBe(204);
  await a.ctx.setOffline(true);
  await a.page.reload();
  await expect(a.page.getByLabel('Buscar o escanear')).toHaveCount(0);
  await a.ctx.setOffline(false);
  await b.disconnect();
  expect(await b.sell('ARROZ','2')).toBe(true);
  expect((await post('copies/' + b.deviceId + '/recover', { reason: 'Equipo extraviado' })).status()).toBe(204);
  await b.ctx.setOffline(false);
  await expect.poll(async () => (await get('sync/reviews')).items[0]?.reason).toBe('device_lost');
  expect(await get('stock/' + rice)).toEqual({ onHand: '3', available: '3' });
  expect((await get('quotas')).lost[0].reason).toBe('Equipo extraviado');
  const fresh = crypto.randomUUID();
  expect((await post('shifts', { deviceId: fresh, shiftId: crypto.randomUUID(), opening: 0 })).status()).toBe(201);
  const race = await Promise.all([a.deviceId, fresh].map(deviceId => post('quotas', { deviceId, variantId: rice, qty: '3' })));
  expect(race.map(r => r.status()).sort()).toEqual([201,409]);
  await a.page.goto('/inventario');
  await expect(a.page.getByText(/Faltante.*-2/)).toBeVisible();
  await a.ctx.close();
  await b.ctx.close();
});
