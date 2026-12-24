import { test, expect, verifiedAccount, mailToken } from './fixture';
import type { Command } from '../web/src/lib/outbox';

test('sync', async ({ page, context, api }) => {
  const owner = await verifiedAccount(api);
  const worker = await verifiedAccount(page.request);
  const { businessId, branchId } = await (await api.post('businesses', {
    headers: owner.headers, data: { name: 'Andes', branchName: 'Central' }
  })).json();
  const scope = { 'X-Business-Id': businessId, 'X-Branch-Id': branchId };
  const headers = { ...scope, ...owner.headers };
  const employee = { ...scope, ...worker.headers };
  const { variantIds: [variantId] } = await (await api.post('products', { headers, data: {
    name: 'Pan', category: 'Pan', variants: [{ sku: 'PAN', barcode: '123', price: 200, cost: 50, channels: ['pos'] }]
  } })).json();
  await api.post('invites', { headers, data: { email: worker.email, role: 'admin', branchIds: [branchId] } });
  const token = await mailToken(api, worker.email, 'Invitación a Kantu');
  expect((await page.request.post('/api/v1/invites/accept', { headers: worker.headers, data: { token } })).status()).toBe(204);
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await page.goto('/caja');
  await page.getByLabel('Fondo inicial').fill('10');
  await click('Abrir turno');
  await click('Preparar sin conexión');
  await expect(page.getByText('Caja preparada')).toBeVisible();
  const snapshot = () => page.evaluate(async () => {
    const { userId, businessId, branchId, deviceId } = JSON.parse(localStorage['kantu.prepared']);
    const request = indexedDB.open(['kantu.device', userId, businessId, branchId, deviceId].join(':'));
    await new Promise(resolve => request.onsuccess = resolve);
    const tx = request.result.transaction('snapshot');
    const saved = tx.objectStore('snapshot').get('current');
    await new Promise(resolve => tx.oncomplete = resolve);
    request.result.close();
    return saved.result;
  });
  const initial = await snapshot();
  expect(initial.permissions.canExpense).toBe(true);
  expect((await page.request.post('/api/v1/expenses', { headers: employee, data: {
    operationId: crypto.randomUUID(), deviceId: initial.deviceId, shiftId: initial.shift.shiftId,
    payload: { amount: 100, reason: 'Taxi' }
  } })).status()).toBe(201);
  await page.reload();
  await expect.poll(async () => (await snapshot()).shift.expected).toBe(900);
  expect((await api.patch('members/' + worker.userId, {
    headers, data: { role: 'cashier', branchIds: [branchId] }
  })).status()).toBe(204);
  await page.reload();
  await expect.poll(async () => (await snapshot()).permissions).toEqual({ canCredit: false, canExpense: false });
  await expect(page.getByText(/Efectivo esperado Bs 9,00/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Registrar egreso' })).toHaveCount(0);
  const sell = async () => {
    await context.setOffline(true);
    await page.reload();
    const scan = page.getByLabel('Buscar o escanear');
    await scan.fill('123');
    await scan.press('Enter');
    await page.getByLabel('Efectivo (Bs)').fill('2');
    await click('Confirmar venta');
    await expect(page.locator('.receipt')).toBeVisible();
  };
  await sell();
  await page.getByLabel('Efectivo contado').fill('11');
  await click('Cerrar turno');
  await expect(page.getByRole('status')).toContainText('provisional');
  await page.getByLabel('Fondo inicial').fill('3');
  await click('Abrir turno');
  await expect(page.getByText(/3 pendientes/)).toBeVisible();
  let batch: Command[] = [];
  let committed = false;
  let drop = true;
  await page.route('**/api/v1/sync', async route => {
    if (!drop) return route.continue();
    batch = route.request().postDataJSON().commands;
    if (!committed) committed = (await route.fetch()).ok();
    await route.abort();
  });
  await context.setOffline(false);
  await expect.poll(() => committed).toBe(true);
  drop = false;
  await page.reload();
  await expect(page.getByText(/En línea · 0 pendientes/)).toBeVisible();
  await expect(page.getByText('Fondo inicial Bs 3,00')).toBeVisible();
  const send = (commands: Command[]) => page.request.post('/api/v1/sync', { headers: employee, data: { commands } });
  const again = await (await send(batch)).json();
  expect(again.results.map((r: {state:string}) => r.state)).toEqual(['confirmed','confirmed','confirmed']);
  const sale = batch[0];
  const { sequence, kind, ...online } = sale;
  expect((await (await page.request.post('/api/v1/sales', { headers: employee, data: online })).json()).saleId)
    .toBe(again.results[0].result.saleId);
  const altered = await send([{ ...sale, payload: { ...sale.payload, payments: [] } } as Command]);
  const history = await (await api.get('stock/' + variantId + '/movements', { headers })).json();
  const movements = history.items.length;
  const changes = async (after: number) => (await api.get('changes?limit=1&after=' + after, { headers })).json();
  let cursor = 0;
  const seen = [];
  const create = (name: string) => api.post('contacts', { headers, data: { kind: 'customer', name } });
  for (let i = 0; i < 40; i++) {
    const { items, next } = await changes(cursor);
    if (!items.length) break;
    expect(items).toHaveLength(1);
    expect(next).toBeGreaterThan(cursor);
    seen.push(items[0]);
    cursor = next;
    if (!i) await Promise.all([create('Ana'), create('Luz')]);
  }
  const missing = 2 - seen.filter(item => item.kind === 'contacts').length;
  const sales = seen.filter(item => item.operationId === sale.operationId).length;
  const north = (await (await api.post('branches', { headers, data: { name: 'Norte' } })).json()).branchId;
  const other = { ...headers, 'X-Branch-Id': north };
  const events = await (await api.get('changes?after=0', { headers: other })).json();
  expect(events.items.every((item: {operationId: string | null}) => !item.operationId)).toBe(true);
  expect((await page.request.get('/api/v1/sync/reviews', { headers: employee })).status()).toBe(403);
  await expect((await api.get('sync/reviews', { headers: other })).json()).resolves.toEqual({ items: [] });
  const invalid = { ...sale, sequence: 4, shiftId: batch[2].shiftId, operationId: crypto.randomUUID(),
    payload: { lines: [{ variantId, price: 200, qty: '1' }], payments: [{ method: 'qr', amount: 200, verified: true }] }
  } as Command;
  const dependent = { ...batch[1], shiftId: invalid.shiftId, sequence: 5,
    operationId: crypto.randomUUID(), payload: { counted: 300, reason: '' } } as Command;
  expect(await (await send([invalid, dependent])).json()).toMatchObject({
    results: [{ operationId: invalid.operationId, state: 'review' }]
  });
  expect((await send([{ ...invalid, payload: sale.payload } as Command])).status()).toBe(409);
  expect(await (await page.request.get('/api/v1/shifts/active/' + invalid.deviceId, { headers: employee })).json())
    .toMatchObject({ shift: { expected: 300 } });
  await sell();
  await page.getByLabel('Buscar producto o cliente').fill('PAN');
  await expect(page.locator('article p').first()).toContainText('Disponible -2');
  expect((await api.patch('members/' + worker.userId, { headers, data: { role: 'cashier', branchIds: [] } })).status()).toBe(204);
  await context.setOffline(false);
  await expect(page.getByText(/revisión del propietario/i)).toBeVisible();
  const { items } = await (await api.get('sync/reviews', { headers })).json();
  const { state: revokedState, command: revoked } = items.find((item: {reason:string}) => item.reason === 'forbidden');
  expect(await (await send([revoked])).json()).toMatchObject({ results: [{ state: 'review' }] });
  expect((await send([{ ...revoked, payload: { ...revoked.payload, payments: [] } }])).status()).toBe(409);
  const race = { ...revoked, operationId: crypto.randomUUID() };
  const concurrent = await Promise.all([send([race]), send([{ ...race, payload: { ...race.payload, payments: [] } }])]);
  expect(concurrent.map(response => response.status()).sort()).toEqual([200, 409]);
  const reviews = await (await api.get('sync/reviews', { headers })).json();
  expect(reviews.items.filter((item: {command: Command}) => item.command.operationId === revoked.operationId))
    .toMatchObject([{ command: revoked }]);
  expect([sales,movements,altered.status(),revokedState,missing]).toEqual([1,1,409,'review',0]);
});
