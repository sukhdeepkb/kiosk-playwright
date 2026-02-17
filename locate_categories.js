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

    const categories = await page.evaluate(() => {
        const targets = ['SIDES', 'DRINKS', 'BURRITOS', 'TACOS'];
        const candidates = [];

        // Scan all potential elements
        const all = Array.from(document.querySelectorAll('*'));

        for (const el of all) {
            const txt = (el.innerText || '').trim().toUpperCase();
            if (!targets.includes(txt)) continue;

            const r = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);

            candidates.push({
                text: txt,
                tag: el.tagName,
                role: el.getAttribute('role'),
                y: r.y,
                x: r.x,
                w: r.width,
                h: r.height,
                display: style.display,
                visible: style.visibility !== 'hidden'
            });
        }
        // minimal dedupe
        return candidates.filter(c => c.w > 0 && c.h > 0);
    });

    console.log('Found categories:', JSON.stringify(categories, null, 2));

    await browser.close();
})();
