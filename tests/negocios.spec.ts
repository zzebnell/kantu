import { expect, test, verifiedAccount } from './fixture';

test('negocios', async ({ api, page }) => {
  const a = await verifiedAccount(api);
  const b = await verifiedAccount(page.request);
  const path = '/api/v1/businesses';
  const data = { name: 'Andes', branchName: 'Central' };
  const created = await api.post(path, { headers: a.headers, data });
  expect(created.status()).toBe(201);
  const branchA = await created.json();
  const scope = ({ businessId, branchId }: typeof branchA) =>
    ({ 'X-Business-Id': businessId, 'X-Branch-Id': branchId });
  expect((await page.request.post(path, { data })).status()).toBe(403);
  expect((await page.request.post(path, { headers: b.headers, data: { ...data, branchName: ' ' } })).status()).toBe(422);
  expect(await (await page.request.get(path)).json()).toEqual({ items: [] });
  async function submitDelayed(endpoint: string, button: string, fields: string[]) {
    const pending = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await page.route(endpoint, async route => {
      const response = await route.fetch();
      pending.resolve();
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await page.getByRole('button', { name: button }).click();
    await pending.promise;
    try {
      for (const label of fields) await expect(page.getByLabel(label)).toBeDisabled();
    } finally {
      release.resolve();
    }
  }

  await page.goto('/cuenta');
  await page.getByRole('link', { name: 'Mis negocios' }).click();
  await page.getByLabel('Nombre del negocio').fill('Altura');
  await page.getByLabel('Primera sucursal').fill('Sur');
  await submitDelayed(path, 'Crear negocio', ['Nombre del negocio', 'Primera sucursal']);
  await expect(page.getByLabel('Negocio activo').locator('option:checked')).toHaveText('Altura');
  await expect(page.getByLabel('Sucursal activa')).toHaveValue(/.+/);
  const [branchB] = (await (await page.request.get(path)).json()).items;
  const branches = '/api/v1/branches';
  for (let i = 0; i < 2; i++) {
    expect((await (await api.get(branches, { headers: scope(branchA) })).json()).items)
      .toEqual([{ branchId: branchA.branchId, name: 'Central' }]);
    const foreign = await page.request.get(branches, { headers: scope(branchA) });
    const visible = await page.request.get(branches, { headers: scope(branchB) });
    const visibleIds = (await visible.json()).items.map((item: { branchId: string }) => item.branchId);
    expect([foreign.status(), ...visibleIds]).toEqual([403, branchB.branchId]);
  }
  const mixed = scope({ ...branchB, branchId: branchA.branchId });
  expect((await page.request.get(branches, { headers: mixed })).status()).toBe(403);
  expect((await page.request.post(branches, { headers: { ...b.headers, ...scope(branchA) }, data: { name: 'Otra' } })).status()).toBe(403);
  await page.getByLabel('Nueva sucursal').fill('Norte');
  await submitDelayed(branches, 'Crear sucursal', ['Nueva sucursal']);
  await expect(page.getByLabel('Sucursal activa').locator('option:checked')).toHaveText('Norte');
  await page.getByLabel('Sucursal activa').selectOption({ label: 'Sur' });
  await expect(page.getByLabel('Sucursal activa')).toHaveValue(branchB.branchId);
  await page.getByLabel('Nombre del negocio').fill('Valle');
  await page.getByLabel('Primera sucursal').fill('Mercado');
  await page.getByRole('button', { name: 'Crear negocio' }).click();
  const selected = page.getByLabel('Sucursal activa');
  await expect(selected.locator('option')).toHaveText(['Mercado']);
  await page.getByLabel('Negocio activo').selectOption({ label: 'Altura' });
  await expect(selected.locator('option')).toHaveText(['Norte', 'Sur']);
  await page.reload();
  await expect(selected).toHaveValue(branchB.branchId);
});
