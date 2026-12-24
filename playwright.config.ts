import { defineConfig } from '@playwright/test';

const host = '127.0.0.1';
const port = 46101;
const databaseUrl = process.env.TEST_DATABASE_URL
  ?? 'postgres://kantu_test:kantu_test@127.0.0.1:45432/kantu_test';

export default defineConfig({
  testDir: './tests',
  // Keep the default aligned with the two-connection integration pool.
  workers: 2,
  use: { baseURL: `http://${host}:46102` },
  webServer: [{
    command: 'cargo run --locked --bin test_server',
    env: {
      API_ADDR: `${host}:${port}`,
      COOKIE_SECURE: 'false',
      SMTP_PORT: '41025',
      TEST_DATABASE_URL: databaseUrl,
    },
    port,
    timeout: 180_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    reuseExistingServer: false,
  }, {
    command: "npm run build -w web && npm run preview -w web -- --host 127.0.0.1 --port 46102 --strictPort",
    env: { API_TARGET: `http://${host}:${port}` },
    port: 46102,
  }],
});
