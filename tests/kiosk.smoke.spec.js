const { test, expect } = require('@playwright/test');

test('Kiosk loads start screen', async ({ page }) => {
  await page.goto('https://development.d6thwph7yu0mh.amplifyapp.com/kiosk/rest/1184', {
    waitUntil: 'domcontentloaded',
  });

  // Temporary wait so we can visually confirm the kiosk loads
  await page.waitForTimeout(3000);

  await expect(page).toHaveURL(/kiosk\/rest\/1184/);
});
