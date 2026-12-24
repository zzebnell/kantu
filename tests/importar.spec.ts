import { request as streamRequest } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, mailToken, test, verifiedAccount } from './fixture';

test('importar', async ({ api, baseURL, page }) => {
  const request = page.request;
  const owner = await verifiedAccount(request);
  const root = '/api/v1/';
  async function business(name: string) {
    const response = await request.post(root + 'businesses', {
      headers: owner.headers, data: { name, branchName: 'Central' }
    });
    expect(response.status()).toBe(201);
    const { businessId, branchId } = await response.json();
    return { ...owner.headers, 'X-Business-Id': businessId, 'X-Branch-Id': branchId };
  }
  const headers = await business('Andes');
  const foreign = await business('Valle');
  const file = (sku: string, cost: string) => ({
    name: 'catálogo.csv', mimeType: 'text/csv', buffer: Buffer.from(
      '\uFEFF Precio , Nombre , SKU , Categoría , Costo , Código de barras\r\n' +
      '"12,30","Piña, ""dulce""",PINA,Fruta,4.05,00123\r\n' +
      `1.09,Pañuelo,${sku},Textil,0.04,\r\n` +
      `3.20,Tejido,TEJ,Textil,${cost},\r\n`)
  });
  const bad = file('PINA', '-1');
  const corrected = file('PANUELO', '1.15');
  const send = (path: string, csv = corrected, scope = headers) =>
    request.post(root + 'imports/' + path, { headers: scope, multipart: { file: csv } });
  const entries = async (scope = headers) =>
    (await (await request.get(root + 'variants', { headers: scope })).json()).items;
  const badPreview = await send('preview', bad);
  expect(badPreview.status()).toBe(200);
  const { errors, validCount } = await badPreview.json();
  expect(validCount).toBe(1);
  expect(errors).toEqual([{ row: 3, code: 'duplicate_sku' }, { row: 4, code: 'invalid_cost' }]);
  const errorRows = errors.map((error: { row: number }) => error.row);
  const malformed = { ...bad, buffer: Buffer.from(
    'Nombre,Categoría,SKU,Precio,Costo,Código de barras\n\n' +
    'Té,Bebidas,TE,1.234,1,\nCafé,Bebidas,CAF,1.20,1,"0123') };
  const malformedPreview = await send('preview', malformed);
  expect(malformedPreview.status()).toBe(200);
  expect(await malformedPreview.json()).toEqual({
    errors: [{ row: 3, code: 'invalid_price' }, { row: 4, code: 'invalid_row' }], validCount: 0
  });
  const rejected = await send('commit', bad);
  expect(rejected.status()).toBe(422);
  const partial = (await entries()).length;

  expect((await send('preview')).status()).toBe(200);
  expect(await entries()).toEqual([]);
  const committed = await send('commit');
  expect(committed.status()).toBe(201);
  const { created } = await committed.json();
  expect([errorRows, partial, created]).toEqual([[3, 4], 0, 3]);
  expect(await entries()).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'Piña, "dulce"', price: 1230, cost: 405, barcode: '00123' }),
    expect.objectContaining({ sku: 'PANUELO', price: 109, cost: 4 }),
  ]));
  const foreignPreview = await send('preview', corrected, foreign);
  expect(foreignPreview.status()).toBe(200);
  expect((await foreignPreview.json()).validCount).toBe(3);
  expect((await (await send('preview')).json()).validCount).toBe(0);
  expect((await send('commit')).status()).toBe(422);

  const admin = await verifiedAccount(api);
  const branchIds = [foreign['X-Branch-Id']];
  expect((await request.post(root + 'invites', {
    headers: foreign, data: { email: admin.email, role: 'admin', branchIds }
  })).status()).toBe(201);
  const token = await mailToken(api, admin.email, 'Invitación a Kantu');
  expect((await api.post(root + 'invites/accept', { headers: admin.headers, data: { token } })).status()).toBe(204);
  const adminHeaders = { ...foreign, ...admin.headers };
  expect((await api.post('imports/preview', {
    headers: adminHeaders, multipart: { file: corrected }
  })).status()).toBe(200);
  const cookie = (await api.storageState()).cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
  const boundary = 'catalog-test-boundary';
  const upload = streamRequest(new URL(root + 'imports/commit', baseURL), {
    method: 'POST',
    headers: { ...adminHeaders, Cookie: cookie, 'Content-Type': `multipart/form-data; boundary=${boundary}` }
  });
  const uploadStatus = new Promise<number | undefined>(resolve => {
    upload.once('response', response => {
      response.resume();
      resolve(response.statusCode);
    });
    upload.once('error', () => resolve(undefined));
  });
  try {
    upload.write(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="catalogo.csv"\r\n\r\n`);
    upload.write(corrected.buffer);
    // Give the server time to receive the first chunk while the closing boundary is withheld.
    await delay(300);
    const edit = await request.patch(root + 'members/' + admin.userId, {
      headers: foreign, data: { role: 'cashier', branchIds }, timeout: 2000
    });
    expect(edit.status()).toBe(204);
    upload.end(`\r\n--${boundary}--\r\n`);
    expect(await uploadStatus).toBe(403);
    expect(await entries(foreign)).toEqual([]);
  } finally {
    upload.destroy();
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/negocios');
  await page.getByLabel('Negocio activo').selectOption({ label: 'Valle' });
  await page.getByRole('link', { name: 'Productos' }).click();
  await page.getByRole('button', { name: 'Importar CSV' }).click();
  const input = page.getByLabel('Archivo CSV', { exact: true });
  const preview = page.getByRole('button', { name: 'Revisar archivo' });
  const confirm = page.getByRole('button', { name: 'Confirmar importación' });
  await input.setInputFiles(bad);
  await preview.click();
  await expect(page.getByText(/Fila 3/)).toBeVisible();
  await expect(page.getByText(/Fila 4/)).toBeVisible();
  await expect(confirm).toBeDisabled();

  await input.setInputFiles(corrected);
  await preview.click();
  await expect(confirm).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let submissions = 0;
  await page.route('**/api/v1/imports/commit', async route => {
    submissions++;
    await gate;
    await route.continue();
  });
  const submission = page.waitForRequest('**/api/v1/imports/commit');
  await confirm.click();
  await submission;
  try {
    await expect(input).toBeDisabled();
    await expect(confirm).toBeDisabled();
    await confirm.dispatchEvent('click');
    expect(submissions).toBe(1);
  } finally { release(); }
  await expect(page.getByText('Se importaron 3 productos.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Piña, "dulce"' })).toBeVisible();
});
