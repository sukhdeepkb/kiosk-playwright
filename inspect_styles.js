const { chromium } = require('playwright');

(async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage();

    // Set viewport to match test config
    await page.setViewportSize({ width: 1024, height: 768 });

    console.log('Navigating...');
    await page.goto('https://development.d6thwph7yu0mh.amplifyapp.com/kiosk/rest/1184');

    // Tap anywhere to start
    await page.waitForTimeout(3000);
    await page.mouse.click(512, 384);

    // Select Dine In
    const dineIn = page.locator('text=/^\\s*Dine\\s*-?\\s*In\\s*$/i').first();
    await dineIn.click();

    console.log('Waiting for menu...');
    await page.waitForTimeout(5000); // Wait for menu load

    // Inspect all potential "add" buttons
    const buttons = await page.evaluate(() => {
        const all = Array.from(document.querySelectorAll('button, [role="button"], div, span'));
        const candidates = [];

        for (const el of all) {
            const r = el.getBoundingClientRect();
            // Filter for item area
            if (r.top < 180 || r.left < 100) continue;
            if (r.width < 20 || r.width > 100) continue;
            if (r.height < 20 || r.height > 100) continue;

            const s = window.getComputedStyle(el);
            const bg = s.backgroundColor;
            const col = s.color;
            const br = s.borderRadius;
            const val = el.innerText;

            // We are looking for things that *might* be the add button
            // So let's dump anything that has a background color that isn't transparent/white/black logic

            candidates.push({
                tag: el.tagName,
                text: val ? val.substring(0, 10) : '',
                bg,
                br,
                w: r.width,
                h: r.height,
                x: r.x,
                y: r.y
            });
        }
        return candidates;
    });

    console.log('Found candidates:', JSON.stringify(buttons, null, 2));

    await browser.close();
})();
