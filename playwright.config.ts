import { defineConfig, devices } from "@playwright/test";
export default defineConfig({
  testDir: "./tests",
  timeout: 60000,
  expect: { timeout: 10000 },
  workers: 1,
  fullyParallel: false,
  reporter: [["list"], ["html", { open: "never" }]],
  outputDir: "test-results",
  use: {
    baseURL: "http://127.0.0.1:5174",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium-desktop",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 1000 },
        launchOptions: {
          executablePath: process.env.PW_CHROMIUM_EXECUTABLE,
          args: [
            "--use-fake-device-for-media-stream",
            "--use-fake-ui-for-media-stream",
          ],
        },
      },
    },
    {
      name: "chromium-mobile",
      use: {
        ...devices["Pixel 7"],
        launchOptions: {
          executablePath: process.env.PW_CHROMIUM_EXECUTABLE,
          args: [
            "--use-fake-device-for-media-stream",
            "--use-fake-ui-for-media-stream",
          ],
        },
      },
    },
    { name: "webkit-mobile", use: { ...devices["iPhone 13"] } },
  ],
  webServer: [
    {
      command:
        "npm run build -w apps/api && npx tsx apps/api/test/e2e-server.ts",
      url: "http://127.0.0.1:3101/api/health",
      reuseExistingServer: false,
      env: {
        PORT: "3101",
        HOST: "127.0.0.1",
        DATA_DIR: "./.data/e2e",
        BOOTSTRAP_USER: "e2e_admin",
        BOOTSTRAP_PASSWORD: "E2eInitialAdmin1234!",
        EXTERNAL_CALLS_ENABLED: "false",
        DATABASE_URL: "",
        LLM_API_KEY: "",
        TENCENT_SECRET_ID: "",
        APP_ORIGINS: "http://127.0.0.1:5174",
      },
      timeout: 60000,
    },
    {
      command: "npm run dev -w apps/web -- --port 5174 --strictPort",
      url: "http://127.0.0.1:5174",
      reuseExistingServer: false,
      env: { API_TARGET: "http://127.0.0.1:3101" },
    },
  ],
});
