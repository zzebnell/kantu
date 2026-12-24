import { expect, test as base, type APIRequestContext } from '@playwright/test';

export { expect } from '@playwright/test';

export const test = base.extend<{ api: APIRequestContext }>({
  api: async ({ playwright, baseURL }, use) => {
    const api = await playwright.request.newContext({ baseURL: new URL('/api/v1/', baseURL).href });
    try {
      await use(api);
    } finally {
      await api.dispose();
    }
  },
});

export async function mailToken(api: APIRequestContext, email: string, subject: string) {
  const box = 'http://127.0.0.1:48025/api/v1';
  let id: string | undefined;
  await expect.poll(async () => {
    const { messages } = await (await api.get(box + '/search', { params: { query: 'to:' + email } })).json();
    id = messages.find((m: { Subject: string }) => m.Subject === subject)?.ID;
    return id;
  }).toBeTruthy();
  const { Text } = await (await api.get(box + '/message/' + id)).json();
  return Text.match(/[a-f0-9]{64}/)[0] as string;
}

export async function verifiedAccount(api: APIRequestContext) {
  const email = crypto.randomUUID() + '@example.com';
  const data = { email, password: 'Clave de prueba 123' };
  const auth = '/api/v1/auth/';
  expect((await api.post(auth + 'register', { data })).status()).toBe(204);
  const token = await mailToken(api, email, 'Verifica tu correo');
  expect((await api.post(auth + 'verify', { data: { token } })).status()).toBe(204);
  expect((await api.post(auth + 'login', { data })).status()).toBe(204);
  const me = await api.get('/api/v1/me');
  return { ...await me.json(), headers: { 'X-CSRF-Token': me.headers()['x-csrf-token'] } };
}
