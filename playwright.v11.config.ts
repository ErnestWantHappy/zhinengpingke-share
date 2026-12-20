import { defineConfig } from '@playwright/test';
import base from './playwright.config';
export default defineConfig({
  ...base,
  testMatch: /v11\.spec\.ts/,
  outputDir: 'test-results/v11',
  webServer: [
    {
      command: 'npm run build -w apps/api && npx tsx apps/api/test/v11-e2e-server.ts',
      url: 'http://127.0.0.1:3101/api/health',
      reuseExistingServer: false,
      env: { PORT: '3101', HOST: '127.0.0.1', DATA_DIR: './.data/v11-e2e', BOOTSTRAP_USER: 'e2e_admin', BOOTSTRAP_PASSWORD: 'E2eInitialAdmin1234!', EXTERNAL_CALLS_ENABLED: 'false', DATABASE_URL: '', LLM_API_KEY: '', TENCENT_SECRET_ID: '', APP_ORIGINS: 'http://127.0.0.1:5174' },
      timeout: 60000,
    },
    { command: 'npm run dev -w apps/web -- --port 5174 --strictPort', url: 'http://127.0.0.1:5174', reuseExistingServer: false, env: { API_TARGET: 'http://127.0.0.1:3101' } },
  ],
});
