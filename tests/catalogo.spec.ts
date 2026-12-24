import { expect, test, verifiedAccount, mailToken } from './fixture';

test('catalogo', async ({ api, page }) => {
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
  const products = root + 'products';
  const variant = { sku: 'PAN', price: 250, cost: 100, channels: ['pos'] };
  const data = { name: 'Pan', category: 'Horno', variants: [variant] };
  const simple = await request.post(products, { headers, data });
  expect(simple.status()).toBe(201);
  const sizes = await request.post(products, { headers, data: { ...data, name: 'Torta',
    variants: [{ ...variant, sku: 'T-S', barcode: '00123' }, { ...variant, sku: 'T-L' }] } });
  const { productId, variantIds } = await sizes.json();
  expect(variantIds).toHaveLength(2);
  const search = async (q: string, scope = headers) =>
    (await (await request.get(root + 'variants', { headers: scope, params: { q } })).json()).items;
  const matches = (await search('00123')).length;
  const duplicate = await request.post(products, { headers, data });
  const other = await request.post(products, { headers: foreign, data });
  expect(await search('Torta', foreign)).toEqual([]);
  const path = products + '/' + productId;
  const archive = { archived: true };
  expect((await request.patch(path, { headers: foreign, data: archive })).status()).toBe(404);
  const edit = { ...variant, variantId: variantIds[0], sku: 'T-S', price: 351, cost: 152, channels: ['web'] };
  expect((await request.patch(path, { headers, data: { variants: [edit] } })).status()).toBe(204);
  expect(await search('t-s')).toMatchObject([edit]);
  expect(await search('torta')).toHaveLength(2);
  expect((await request.patch(path, { headers, data: archive })).status()).toBe(204);
  const archivedHits = (await search('Torta')).length;
  expect([matches,duplicate.status(),other.status(),archivedHits]).toEqual([1,409,201,0]);

  const photo = { name: 'pan.png', mimeType: 'image/png', buffer: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64') };
  const media = root + 'media';
  for (const buffer of [photo.buffer.subarray(0, 12), Buffer.alloc(2200000)]) {
    expect((await request.post(media, { headers, multipart: { file: { ...photo, buffer } } })).status()).toBe(422);
  }
  const { photoId } = await (await request.post(media, { headers, multipart: { file: photo } })).json();
  expect(photoId).toBeTruthy();
  expect(await (await request.get(media + '/' + photoId, { headers })).body()).toEqual(photo.buffer);
  expect((await request.get(media + '/' + photoId, { headers: foreign })).status()).toBe(404);
  const bread = products + '/' + (await simple.json()).productId;
  expect((await request.patch(bread, { headers, data: { photoId } })).status()).toBe(204);
  expect((await request.post(products, { headers: foreign, data: { ...data, photoId } })).status()).toBe(404);
  const worker = await verifiedAccount(api);
  await request.post(root + 'invites', { headers, data: { email: worker.email, role: 'cashier',
    branchIds: [headers['X-Branch-Id']] } });
  const token = await mailToken(api, worker.email, 'Invitación a Kantu');
  expect((await api.post('invites/accept', { headers: worker.headers, data: { token } })).status()).toBe(204);
  const cashier = { ...headers, ...worker.headers };
  const items = (await (await api.get('variants', { headers: cashier })).json()).items;
  expect(items).toMatchObject([{ sku: 'PAN', photoId }]);
  expect(items[0]).not.toHaveProperty('cost');
  expect((await api.post('products', { headers: cashier, data })).status()).toBe(403);
  expect((await api.patch(bread, { headers: cashier, data: archive })).status()).toBe(403);
  expect((await api.post('media', { headers: cashier, multipart: { file: photo } })).status()).toBe(403);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/negocios');
  await page.getByRole('link', { name: 'Productos' }).click();
  await page.getByRole('button', { name: 'Nuevo producto' }).click();
  await page.getByLabel('Nombre').fill('Café');
  await page.getByLabel('Categoría').fill('Bebidas');
  await page.getByLabel('SKU', { exact: true }).fill('CAF');
  await page.getByLabel('Precio').fill('12,30');
  await page.getByLabel('Costo').fill('4');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await page.getByLabel('Foto opcional').setInputFiles(photo);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/v1/media', async route => {
    await gate;
    await route.continue();
  }, { times: 1 });
  const upload = page.waitForRequest('**/api/v1/media');
  await page.getByRole('button', { name: 'Guardar' }).click();
  await upload;
  try {
    expect.soft(await page.getByLabel('Precio').isDisabled()).toBe(true);
    expect.soft(await page.getByLabel('Costo').isDisabled()).toBe(true);
    // Simula eventos pendientes incluso si se bloqueó la edición durante la carga.
    for (const [label, value] of [['Precio', ''], ['Costo', '1,239']]) {
      await page.getByLabel(label).evaluate((input: HTMLInputElement, value) => {
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }, value);
    }
  } finally { release(); }
  await expect(page.getByText('Café', { exact: true })).toBeVisible();
  expect(await search('CAF')).toMatchObject([{ price: 1230, cost: 400 }]);

  const coffee = page.getByRole('article').filter({ hasText: 'Café' });
  await coffee.getByRole('button', { name: 'Editar' }).click();
  await page.getByLabel('Tienda web').check();
  await page.getByLabel('Costo').fill('5.01');
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(coffee).toContainText('Tienda web');
  expect(await search('CAF')).toMatchObject([{ cost: 501, channels: ['pos', 'web'] }]);
  await coffee.getByRole('button', { name: 'Editar' }).click();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Archivar producto' }).click();
  await expect(page.getByRole('status')).toContainText('archivado');
  expect(await search('CAF')).toEqual([]);

  const variants = Array.from({ length: 51 }, (_, i) => ({ ...variant, sku: 'LOTE-' + i }));
  expect((await request.post(products, { headers, data: { ...data, variants } })).status()).toBe(201);
  const url = root + 'variants?q=LOTE-&cursor=';
  const first = await (await request.get(url, { headers })).json();
  expect(first.items).toHaveLength(50);
  const last = await (await request.get(url + first.next, { headers })).json();
  expect(last.next).toBeNull();
  expect(new Set([...first.items, ...last.items].map(v => v.sku)).size).toBe(51);
});
