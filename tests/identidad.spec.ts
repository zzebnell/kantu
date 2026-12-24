import { randomUUID } from 'node:crypto';
import { expect, test, mailToken } from './fixture';

test('identidad', async ({ page, api }) => {
  const email = randomUUID() + '@example.com';
  const password = 'Clave de prueba 123';
  const updated = 'Clave de reemplazo 456';
  const post = (path: string, data: object) => api.post('auth/' + path, { data });
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  const field = (label: string) => page.getByLabel(label, { exact: true });

  await page.goto('/cuenta');
  await expect(page.getByRole('button', { name: 'Crear cuenta' })).toBeVisible();
  await click('Crear cuenta');
  await field('Correo electrónico').fill(email);
  await field('Contraseña').fill(password);
  await click('Registrarme');
  const token = await mailToken(api, email, 'Verifica tu correo');
  expect((await post('login', { email, password })).status()).toBe(401);
  expect((await post('reset', { token, password })).status()).toBe(409);
  await field('Código').fill(token);
  await click('Verificar');
  await expect(page.getByRole('heading', { name: 'Iniciar sesión' })).toBeVisible();
  expect((await post('verify', { token })).status()).toBe(409);
  await field('Contraseña').fill(password);
  await click('Entrar');
  await expect(page.getByText(email)).toBeVisible();
  const me = () => page.request.get('/api/v1/me');
  expect(await (await me()).json()).toMatchObject({ email });
  expect((await page.request.post('/api/v1/auth/logout')).status()).toBe(403);
  expect((await me()).status()).toBe(200);
  expect((await post('recover', { email: 'unknown-' + email })).status()).toBe(204);
  const second = await page.context().browser()!.newPage({ baseURL: page.url() });
  await second.goto('/cuenta');
  await second.getByRole('button', { name: 'Olvidé mi contraseña' }).click();
  await second.getByLabel('Correo electrónico').fill(email);
  await second.getByRole('button', { name: 'Enviar código' }).click();
  const reset = { token: await mailToken(api, email, 'Recupera tu cuenta'), password: updated };
  await second.getByLabel('Código').fill(reset.token);
  await second.getByLabel('Contraseña').fill(updated);
  await second.getByRole('button', { name: 'Guardar contraseña' }).click();
  await expect(second.getByText(/Contraseña actualizada/)).toBeVisible();
  await second.close();
  const replay = await post('reset', reset);
  const oldSession = await me();
  expect([replay.status(), oldSession.status()]).toEqual([409, 401]);
  expect((await post('login', { email, password })).status()).toBe(401);
  expect((await post('login', { email, password: updated })).status()).toBe(204);
  const csrf = (await api.get('me')).headers()['x-csrf-token'];
  expect((await api.post('auth/logout', { headers: { 'X-CSRF-Token': csrf } })).status()).toBe(204);
  expect((await api.get('me')).status()).toBe(401);
  for (let i = 0; i < 6; i++) {
    expect((await post('login', { email: 'other-' + email, password })).status()).toBe(i < 5 ? 401 : 429);
  }
});
