const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests',
  timeout: 180000,
  use: {
    headless: false,
    viewport: { width: 1080, height: 1920 },
    ignoreHTTPSErrors: true,
    trace: 'on-first-retry',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',

   
    launchOptions: {
      slowMo: 200, // milliseconds (500 = very visible)
    },
  },
});
