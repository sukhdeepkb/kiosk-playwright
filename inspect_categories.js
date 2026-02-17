const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage();

    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('https://development.d6thwph7yu0mh.amplifyapp.com/kiosk/rest/1184');

    await page.waitForTimeout(3000);
    await page.mouse.click(512, 384);

    // Select Dine In
    const dineIn = page.locator('text=/^\\s*Dine\\s*-?\\s*In\\s*$/i').first();
    await dineIn.click();

    await page.waitForTimeout(5000);

    const buttons = await page.evaluate(() => {
        // Look for potential category buttons (top of page)
        const all = Array.from(document.querySelectorAll('button, [role="button"], div, span'));
        const candidates = [];

        for (const el of all) {
            const r = el.getBoundingClientRect();

            // Specifically look at things in the top region
            if (r.top > 500) continue;

            const txt = (el.innerText || '').trim();
            if (!txt) continue;
            if (txt.length > 20) continue; // Category labels usually short

            candidates.push({
                tag: el.tagName,
                text: txt,
                y: r.y,
                x: r.x,
                w: r.width,
                h: r.height
            });
        }
        return candidates;
    });

    console.log('Top buttons:', JSON.stringify(buttons, null, 2));

    await browser.close();
})();
