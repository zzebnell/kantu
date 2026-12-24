import { expect, test, verifiedAccount, mailToken } from './fixture';

test('equipo', async ({ api, page }) => {
  const owner = await verifiedAccount(page.request);
  const worker = await verifiedAccount(api);
  const root = '/api/v1/';
  const create = async (name: string) => (await page.request.post(root + 'businesses', {
    headers: owner.headers, data: { name, branchName: 'Central' }
  })).json();
  const { businessId, branchId } = await create('Andes');
  const foreign = await create('Valle');
  const scope = { 'X-Business-Id': businessId, 'X-Branch-Id': branchId };
  const headers = { ...scope, ...owner.headers };
  const employee = { ...scope, ...worker.headers };
  const branches = root + 'branches';
  const { branchId: north } = await (await page.request.post(branches, { headers, data: { name: 'Norte' } })).json();
  const invites = root + 'invites';
  const members = root + 'members';
  const data = { email: worker.email, role: 'cashier', branchIds: [branchId] };
  expect((await page.request.post(invites, { headers, data: { ...data, role: 'owner' } })).status()).toBe(201);
  const superseded = await mailToken(api, worker.email, 'Invitación a Kantu');
  const invite = await page.request.post(invites, { headers, data });
  expect(invite.status()).toBe(201);
  expect(await invite.json()).toEqual({ inviteId: expect.any(String) });
  const token = await mailToken(api, worker.email, 'Invitación a Kantu');
  const accept = invites + '/accept';
  expect((await page.request.post(accept, { headers: owner.headers, data: { token } })).status()).toBe(409);
  expect((await api.post(accept, { data: { token } })).status()).toBe(403);
  const join = async () => (await api.post(accept, { headers: worker.headers, data: { token } })).status();
  const openNorth = async () => (await api.get(branches, { headers: { ...scope, 'X-Branch-Id': north } })).status();
  const assign = async (userId: string, role: string, branchIds: string[]) => (await page.request.patch(
    members + '/' + userId, { headers, data: { role, branchIds } })).status();
  const statuses = [
    await join(), await join(), await openNorth(),
    (await api.post(invites, { headers: employee, data })).status(),
    await assign(owner.userId, 'admin', [branchId])
  ];
  expect(statuses).toEqual([204,409,403,403,409]);
  expect((await api.get(members, { headers: scope })).status()).toBe(403);
  expect((await api.patch(members + '/' + worker.userId, { headers: employee, data: { ...data, role: 'owner' } })).status()).toBe(403);
  const foreignHeaders = { ...owner.headers, 'X-Business-Id': foreign.businessId, 'X-Branch-Id': foreign.branchId };
  expect((await page.request.patch(members + '/' + worker.userId, {
    headers: foreignHeaders, data: { role: 'admin', branchIds: [foreign.branchId] }
  })).status()).toBe(404);
  expect(await assign(worker.userId, 'admin', [foreign.branchId])).toBe(404);
  expect((await page.request.post(invites, { headers, data: { ...data, branchIds: [foreign.branchId] } })).status()).toBe(404);
  expect(await assign(worker.userId, 'admin', [branchId, north])).toBe(204);
  expect(await openNorth()).toBe(200);
  expect((await api.post(invites, { headers: employee, data })).status()).toBe(403);
  await page.goto('/negocios');
  await page.getByRole('link', { name: 'Equipo' }).click();
  await page.getByLabel('Integrante').selectOption({ label: worker.email });
  await page.getByLabel('Norte').uncheck();
  await page.getByRole('button', { name: 'Guardar permisos' }).click();
  await expect(page.getByRole('status')).toHaveText('Permisos guardados.');
  expect(await openNorth()).toBe(403);
  expect(await assign(worker.userId, 'cashier', [])).toBe(204);
  expect((await api.get(branches, { headers: scope })).status()).toBe(403);
  expect(await join()).toBe(409);
  expect((await api.post(accept, { headers: worker.headers, data: { token: superseded } })).status()).toBe(409);
  await page.reload();
  await page.getByLabel('Correo de la persona invitada').fill(worker.email);
  await page.getByLabel('Norte').check();
  await page.getByRole('button', { name: 'Enviar invitación' }).click();
  await expect(page.getByRole('status')).toContainText('Invitación enviada');
  const second = await mailToken(api, worker.email, 'Invitación a Kantu');
  expect(second).not.toBe(token);
  expect((await api.post(accept, { headers: worker.headers, data: { token: second } })).status()).toBe(204);
  expect(await openNorth()).toBe(200);
  expect(await assign(worker.userId, 'owner', [branchId])).toBe(204);
  expect(await openNorth()).toBe(200);
  expect(await assign(owner.userId, 'cashier', [branchId])).toBe(204);
  expect((await page.request.get(members, { headers })).status()).toBe(403);
});
