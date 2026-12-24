import { expect, test } from './fixture';

test('salud', async ({ api }) => {
  const response = await api.get('health');
  expect(response.status()).toBe(200);
  const health = await response.json();
  expect(health).toEqual({ database: 'ready' });
});
