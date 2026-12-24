import { expect, test, verifiedAccount, mailToken } from './fixture';

test('turno', async ({ api, page }) => {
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
  const { branchId } = await (await post('branches', { name: 'Norte' })).json();
  const other = { ...headers, 'X-Branch-Id': branchId };
  const uuid = () => crypto.randomUUID();
  const deviceId = uuid();
  const open = () => ({ deviceId, shiftId: uuid(), opening: 10000 });
  const candidates = [open(), open()];
  const race = await Promise.all(candidates.map(data => post('shifts', data)));
  expect(race.map(r => r.status()).sort()).toEqual([201, 409]);
  const first = candidates[race.findIndex(r => r.ok())];
  const second = race.find(r => !r.ok())!;
  expect((await post('shifts', first)).status()).toBe(201);
  expect((await post('shifts', { ...first, opening: 1 })).status()).toBe(409);
  const command = (payload: object) => ({ deviceId, shiftId: first.shiftId, operationId: uuid(), payload });
  const expense = command({ amount: 1500, reason: 'Transporte' });
  for (const scope of [other, foreign]) {
    expect((await post('shifts', open(), scope)).status()).toBe(404);
    expect((await post('expenses', expense, scope)).status()).toBe(404);
  }
  for (const amount of [0, -1, 0.5, 2 ** 53]) {
    expect((await post('expenses', command({ amount, reason: 'Taxi' }))).status()).toBe(422);
  }
  const responses = await Promise.all([post('expenses', expense), post('expenses', expense)]);
  expect(responses.map(r => r.status())).toEqual([201, 201]);
  expect(await responses[0].json()).toEqual(await responses[1].json());
  expect((await post('expenses', { ...expense, payload: { amount: 1, reason: 'Taxi' } })).status()).toBe(409);
  expect((await post('shifts/close', command({ counted: 8000, reason: ' ' }))).status()).toBe(422);
  const close = command({ counted: 8000, reason: 'Faltante' });
  const { expected, difference } = await (await post('shifts/close', close)).json();
  expect([second.status(), expected, difference]).toEqual([409, 8500, -500]);
  expect((await post('expenses', { ...expense, operationId: uuid() })).status()).toBe(409);
  expect((await post('shifts', open())).status()).toBe(201);
  expect(await (await post('shifts/close', close)).json()).toEqual({ expected, difference });
  expect((await post('expenses', expense)).status()).toBe(201);

  const worker = await verifiedAccount(api);
  await post('invites', { email: worker.email, role: 'cashier', branchIds: [headers['X-Branch-Id']] });
  const token = await mailToken(api, worker.email, 'Invitación a Kantu');
  expect((await api.post('invites/accept', { headers: worker.headers, data: { token } })).status()).toBe(204);
  const cashier = (path: string, data: unknown) => api.post(path, { headers: { ...headers, ...worker.headers }, data });
  expect((await cashier('shifts', open())).status()).toBe(404);
  expect((await cashier('shifts/close', close)).status()).toBe(404);
  const own = { ...open(), deviceId: uuid() };
  expect((await cashier('shifts', own)).status()).toBe(201);
  const ids = { deviceId: own.deviceId, shiftId: own.shiftId };
  expect((await cashier('expenses', { ...expense, ...ids })).status()).toBe(403);
  expect(await (await cashier('shifts/close', { ...command({ counted: 10000 }), ...ids })).json())
    .toEqual({ expected: 10000, difference: 0 });

  await page.setViewportSize({ width: 375, height: 812 });
  const sibling = await page.context().newPage();
  const tabs = [page, sibling];
  await Promise.all(tabs.map(async tab => {
    // Widen the first-read race between renderer processes.
    await tab.addInitScript(() => {
      const read = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        const value = read.call(this, key);
        if (key.startsWith('kantu.device:') && value === null) {
          const until = performance.now() + 500;
          while (performance.now() < until) { /* simulate a suspended tab */ }
        }
        return value;
      };
    });
    await tab.goto('/negocios');
  }));
  await Promise.all(tabs.map(async tab => {
    await tab.getByRole('link', { name: 'Caja', exact: true }).click();
    await tab.getByLabel('Fondo inicial').fill('100,01');
  }));
  const attempts = await Promise.all(tabs.map(async tab => {
    const response = tab.waitForResponse('**/api/v1/shifts');
    await tab.getByRole('button', { name: 'Abrir turno' }).click();
    return response;
  }));
  expect(attempts.map(r => r.status()).sort()).toEqual([201, 409]);
  const opened = attempts.find(r => r.ok())!;
  const { shiftId } = await opened.json();
  const { deviceId: registered } = opened.request().postDataJSON();
  await Promise.all(tabs.map(async tab => {
    await expect(tab.getByLabel('Importe')).toBeVisible();
    const active = tab.waitForResponse('**/api/v1/shifts/active/' + registered);
    await tab.reload();
    expect((await (await active).json()).shift.shiftId).toBe(shiftId);
    await expect(tab.getByLabel('Importe')).toBeVisible();
  }));
  await sibling.close();
  await page.getByLabel('Importe').fill('15');
  await page.getByLabel('Motivo del egreso').fill('Taxi');
  await page.route('**/api/v1/expenses', async route => {
    expect((await route.fetch()).status()).toBe(201);
    await route.abort();
  }, { times: 1 });
  await page.getByRole('button', { name: 'Registrar egreso' }).click();
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(page.getByText('Bs 85,01', { exact: true })).toBeVisible();
  await page.getByLabel('Efectivo contado').fill('80');
  await page.getByLabel('Motivo de la diferencia').fill('Faltante');
  await page.getByRole('button', { name: 'Cerrar turno' }).click();
  await expect(page.getByRole('status')).toContainText('-5,01');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});
