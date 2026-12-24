import { defineConfig } from '@playwright/test';

const host = '127.0.0.1';
const port = 46101;
const databaseUrl = process.env.TEST_DATABASE_URL
  ?? 'postgres://kantu_test:kantu_test@127.0.0.1:45432/kantu_test';

export default defineConfig({
  testDir: './tests',
  use: { baseURL: `http://${host}:${port}` },
  webServer: {
    command: 'cargo run --locked --package kantu-api',
    env: {
      API_ADDR: `${host}:${port}`,
      DATABASE_URL: databaseUrl,
    },
    port,
    timeout: 180_000,
    reuseExistingServer: false,
  },
});
