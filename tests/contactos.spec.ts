import { expect, test, verifiedAccount, mailToken } from './fixture';

test('contactos', async ({ api, page }) => {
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
  const contacts = root + 'contacts';
  const customer = { kind: 'customer', name: 'Rosa' };
  const supplier = { kind: 'supplier', name: 'Rosa' };
  const created = await request.post(contacts, { headers, data: customer });
  expect(created.status()).toBe(201);
  const { contactId: clientId } = await created.json();
  expect((await request.post(contacts, { headers, data: supplier })).status()).toBe(201);
  const path = contacts + '/' + clientId;
  const data = { phone: '+591 71234567' };
  expect((await request.patch(path, { headers: foreign, data })).status()).toBe(404);
  expect((await (await request.get(contacts + '?kind=customer', { headers: foreign })).json()).items).toEqual([]);
  expect((await request.patch(path, { headers, data: { kind: 'supplier' } })).status()).toBe(422);
  expect((await request.patch(path, { headers, data })).status()).toBe(204);
  expect((await request.post(contacts, { headers, data: { ...customer, name: ' ' } })).status()).toBe(422);
  const worker = await verifiedAccount(api);
  await request.post(root + 'invites', { headers, data: { email: worker.email, role: 'cashier',
    branchIds: [headers['X-Branch-Id']] } });
  const token = await mailToken(api, worker.email, 'Invitación a Kantu');
  expect((await api.post('invites/accept', { headers: worker.headers, data: { token } })).status()).toBe(204);
  const cashier = { ...headers, ...worker.headers };
  const { items, canEdit } = await (await api.get('contacts?kind=customer', { headers: cashier })).json();
  const clientIds = items.map((item: { contactId: string }) => item.contactId);
  const suppliers = await api.get('contacts?kind=supplier', { headers: cashier });
  expect([clientIds, suppliers.status()]).toEqual([[clientId], 403]);
  expect(items[0]).toMatchObject(data);
  expect(canEdit).toBe(false);
  expect((await api.patch(path, { headers: cashier, data: { archived: true } })).status()).toBe(403);
  expect((await api.post('contacts', { headers: cashier, data: supplier })).status()).toBe(403);
  expect((await api.post('contacts', { headers: cashier, data: customer })).status()).toBe(201);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/negocios');
  await page.getByRole('link', { name: 'Contactos' }).click();
  await expect(page.getByText(data.phone)).toBeVisible();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Proveedores').click();
  await expect(button('Proveedores')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('article')).toContainText('Rosa');
  await button('Nuevo proveedor').click();
  await page.getByLabel('Nombre').fill('Sol');
  await button('Guardar').click();
  const sol = page.getByRole('article').filter({ hasText: 'Sol' });
  await sol.getByRole('button', { name: 'Editar' }).click();
  await page.getByLabel('Teléfono').fill('76543210');
  await button('Guardar').click();
  await expect(sol).toContainText('76543210');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  page.once('dialog', dialog => dialog.accept());
  await sol.getByRole('button', { name: 'Archivar' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Contacto archivado.' })).toBeVisible();
  await page.reload();
  await button('Proveedores').click();
  await expect(button('Proveedores')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('article')).toContainText('Rosa');
});
