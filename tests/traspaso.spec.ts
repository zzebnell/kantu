import { expect, test, verifiedAccount, mailToken } from './fixture';

test('traspaso', async ({ api, page }) => {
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
  const { variantIds: [variantId] } = await (await post('products', { name: 'Café', category: 'Grano',
    variants: [{ sku: 'CAF', cost: 100, price: 200, channels: ['pos'] }] })).json();
  expect((await post('adjustments', { variantId, qty: '10', reason: 'Inicial' })).status()).toBe(201);
  const payload = { variantId, qty: '4', operationId: crypto.randomUUID(), toBranchId: branchId };
  const send = (changes = {}, scope = headers) => post('transfers', { ...payload, ...changes }, scope);
  const [one, two] = await Promise.all([send(), send()]);
  expect(one.status()).toBe(201);
  const { transferId } = await one.json();
  expect(transferId).toBeTruthy();
  expect(await two.json()).toEqual({ transferId });
  const path = root + 'stock/' + variantId;
  const stock = async (scope = headers) => (await (await request.get(path, { headers: scope })).json()).available;
  const denied = await send({ toBranchId: foreign['X-Branch-Id'] });
  expect([await stock(), await stock(other), denied.status()]).toEqual(['6', '4', 403]);
  for (const [scope, qty] of [[headers, '-4'], [other, '4']] as const) {
    const { items } = await (await request.get(path + '/movements', { headers: scope })).json();
    expect(items[0]).toMatchObject({ transferId, qty, origin: 'transfer' });
  }
  expect((await send({ qty: '1' })).status()).toBe(409);
  expect((await send({ toBranchId: headers['X-Branch-Id'] }, other)).status()).toBe(409);
  expect((await send({ toBranchId: headers['X-Branch-Id'] })).status()).toBe(422);
  for (const qty of ['0', '-1', '1.0001', 1]) expect((await send({ qty })).status()).toBe(422);
  const worker = await verifiedAccount(api);
  await post('invites', { email: worker.email, role: 'admin', branchIds: [headers['X-Branch-Id']] });
  const token = await mailToken(api, worker.email, 'Invitación a Kantu');
  expect((await api.post('invites/accept', { headers: worker.headers, data: { token } })).status()).toBe(204);
  expect((await api.post('transfers', { headers: { ...headers, ...worker.headers }, data: payload })).status()).toBe(403);
  const race = await Promise.all([1, 2].map(() => send({ operationId: crypto.randomUUID() })));
  expect(race.map(r => r.status()).sort()).toEqual([201, 409]);
  expect([await stock(), await stock(other)]).toEqual(['2', '8']);

  const opposite = await Promise.all([
    send({ qty: '1', operationId: crypto.randomUUID() }),
    send({ qty: '1', operationId: crypto.randomUUID(), toBranchId: headers['X-Branch-Id'] }, other)
  ]);
  expect(opposite.map(r => r.status())).toEqual([201, 201]);
  expect([await stock(), await stock(other)]).toEqual(['2', '8']);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/negocios');
  await page.getByRole('link', { name: 'Inventario' }).click();
  await page.getByRole('button', { name: 'Traspaso', exact: true }).click();
  await page.getByLabel('Destino').selectOption(branchId);
  await page.getByLabel('Cantidad').fill('0,125');
  await page.context().setOffline(true);
  await expect(page.getByRole('button', { name: 'Registrar traspaso' })).toBeDisabled();
  await page.context().setOffline(false);
  await page.route('**/api/v1/transfers', async route => {
    expect((await route.fetch()).status()).toBe(201);
    await route.abort();
  }, { times: 1 });
  await page.getByRole('button', { name: 'Registrar traspaso' }).click();
  await page.getByRole('button', { name: 'Reintentar traspaso' }).click();
  await expect(page.getByRole('status')).toContainText('Traspaso registrado');
  expect([await stock(), await stock(other)]).toEqual(['1.875', '8.125']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});
