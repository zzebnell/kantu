import { test as base, type APIRequestContext } from '@playwright/test';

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
