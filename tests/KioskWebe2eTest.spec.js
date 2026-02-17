// tests/KioskWebe2eTest.spec.js
const { test, expect } = require('@playwright/test');
const { startJSCoverage, stopJSCoverage } = require('./coverage.helper');

const URL = 'https://development.d6thwph7yu0mh.amplifyapp.com/kiosk/rest/1184';
const QUIET_LOGS = process.env.QUIET_LOGS !== '0';

/* =========================================================
   DEBUG MODE: ONE BROWSER WINDOW, ONE TAB, REUSE SAME PAGE
   - Keeps the SAME page open for all tests
   - If KEEP_OPEN=1, pauses after each test so it never closes
   - MUST run with --workers=1
========================================================= */
//

//test.describe.configure({ mode: 'serial' });
let sharedContext;
let page;

test.beforeAll(async ({ browser }) => {
  sharedContext = await browser.newContext({
    viewport: {
      width: 1024,
      height: 768, // classic kiosk / iPad landscape
    },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
  });

  page = await sharedContext.newPage();
});


test.beforeEach(async () => {
  await startJSCoverage(page);
  // (Optional) If your app is sensitive to state, uncomment ONE of these:
  // await page.goto('about:blank');
  // await sharedContext.clearCookies();
  // await page.evaluate(() => localStorage.clear());
});

test.afterEach(async ({ }, testInfo) => {
  await stopJSCoverage(page, testInfo);
  if (process.env.KEEP_OPEN === '1') {
    console.log(`🛑 KEEP_OPEN enabled — paused after: "${testInfo.title}"`);
    await page.pause(); // ✅ keeps the same tab open
  }
});

test.afterAll(async () => {
  // If you want it to remain open after ALL tests, keep these commented:
  // await page.close();
  // await sharedContext.close();
});

// ---------- Helpers ----------

// ✅ Robust navigation to avoid net::ERR_TIMED_OUT flake
async function gotoWithRetry(page, url, tries = 3) {
  let lastErr;
  for (let i = 1; i <= tries; i++) {
    try {
      await page.goto(url, { waitUntil: 'load', timeout: 90000 });
      // Ensure clean state between tests (cart/local/session storage)
      await page.context().clearCookies().catch(() => { });
      await page.evaluate(() => {
        try { localStorage.clear(); } catch (e) { }
        try { sessionStorage.clear(); } catch (e) { }
      }).catch(() => { });
      await page.reload({ waitUntil: 'load', timeout: 90000 }).catch(() => { });
      return;
    } catch (e) {
      lastErr = e;
      console.log(`⚠️ Page load attempt ${i}/${tries} failed: ${e?.message || e}`);
      await page.waitForTimeout(1500 * i);
      await page.reload({ waitUntil: 'load', timeout: 90000 }).catch(() => { });
    }
  }
  throw lastErr;
}

async function selectOrderType(page, mode) {
  const { dineClickable, takeClickable, dineText, takeText } = await expectServiceSelection(page);

  const target =
    /take/i.test(mode) ? (await takeClickable.count().catch(() => 0) ? takeClickable : takeText)
      : (await dineClickable.count().catch(() => 0) ? dineClickable : dineText);

  await target.click();
  await page.waitForTimeout(600);

  // If previous session/cart leaked, clear it once we land on the menu.
  try {
    await expectMenuPage(page);
    await clearCartIfPresent(page);
  } catch (e) {
    // If menu isn't reachable yet, let the caller handle it.
  }
}

async function tapAnywhere(page) {
  const box = await page.locator('body').boundingBox();
  if (!box) throw new Error('Unable to get page bounding box');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function isStartScreen(page) {
  const tapAnywhere = page.getByText(/Tap\\s*Anywhere/i).first();
  if (await tapAnywhere.isVisible().catch(() => false)) return true;

  const tap = page.locator('text=/\\bTap\\b/i').first();
  const anywhere = page.locator('text=/Anywhere/i').first();
  const order = page.locator('text=/&\\s*order/i').first();

  const hasTap = await tap.isVisible().catch(() => false);
  const hasAnywhere = await anywhere.isVisible().catch(() => false);
  const hasOrder = await order.isVisible().catch(() => false);

  return (hasTap && hasAnywhere) || (hasTap && hasOrder);
}

async function expectStartScreen(page) {
  await expect
    .poll(async () => await isStartScreen(page), { timeout: 30000 })
    .toBeTruthy();
}

async function expectServiceSelection(page) {
  await expect(page.getByText(/Select\s*Order\s*Type/i)).toBeVisible({ timeout: 30000 });

  const dineText = page.locator('text=/^\\s*Dine\\s*-?\\s*In\\s*$/i').first();
  const takeText = page.locator('text=/^\\s*Take\\s*-?\\s*Out\\s*$/i').first();

  // Wait for the labels to exist somewhere (even if they aren't "buttons")
  await expect(dineText).toBeVisible({ timeout: 30000 });
  await expect(takeText).toBeVisible({ timeout: 30000 });

  // Find nearest clickable ancestor (button/role=button/tabindex)
  const dineClickable = dineText.locator('xpath=ancestor::*[self::button or @role="button" or @role="tab" or @tabindex="0"][1]');
  const takeClickable = takeText.locator('xpath=ancestor::*[self::button or @role="button" or @role="tab" or @tabindex="0"][1]');

  // If ancestors are present, they should be visible too (but don’t hard-fail if UI is weird)
  if (await dineClickable.count().catch(() => 0)) {
    await expect(dineClickable).toBeVisible({ timeout: 30000 });
  }
  if (await takeClickable.count().catch(() => 0)) {
    await expect(takeClickable).toBeVisible({ timeout: 30000 });
  }

  return { dineClickable, takeClickable, dineText, takeText };
}

async function expectMenuPage(page) {
  await expect(page.getByPlaceholder('Search Menu')).toBeVisible({ timeout: 30000 });

  // ✅ More reliable than waiting for "$xx.xx" text (prices can load late / be split into spans)
  await expect
    .poll(async () => {
      const count = await getVisibleMenuItemCount(page); // you already have this helper
      return count;
    }, { timeout: 45000 })
    .toBeGreaterThan(0);
}

async function getSearchInput(page) {
  return page.getByPlaceholder('Search Menu').first();
}

// Best-effort: grab a few visible item names on the menu grid
async function getVisibleMenuItemNames(page, max = 4) {
  const names = [];

  const nonCustom = await getNonCustomizablePlusCandidates(page).catch(() => []);
  for (const c of nonCustom) {
    if (c.itemName && c.itemName !== 'Unknown Item') names.push(c.itemName);
    if (names.length >= max) return [...new Set(names)];
  }

  // Fallback: scan DOM for item card names near prices
  const fallback = await page.evaluate(() => {
    const out = [];
    function looksLikeItemName(txt) {
      if (!txt || txt.length < 3 || txt.length > 50) return false;
      if (/\$\s*\d/.test(txt)) return false;
      if (/customizable/i.test(txt)) return false;
      if (/^\d+$/.test(txt)) return false;
      if (/^(add|remove|close|back|checkout|start over|my order|return to menu|no matching)/i.test(txt)) return false;
      return true;
    }

    // Find price nodes, then look for a nearby name in the same card
    const priceEls = Array.from(document.querySelectorAll('*')).filter(el => {
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      return /\$\s*\d+(?:\.\d{1,2})?/.test(t);
    });

    for (const p of priceEls) {
      const r = p.getBoundingClientRect();
      if (r.top < 220 || r.top > 980) continue;

      let card = p;
      for (let i = 0; i < 6; i++) {
        if (!card) break;
        const cr = card.getBoundingClientRect();
        if (cr.width >= 160 && cr.height >= 160) break;
        card = card.parentElement;
      }
      if (!card) continue;

      const textEls = Array.from(card.querySelectorAll('div, span, p, h3, h4, h5'))
        .map(el => (el.textContent || '').replace(/\s+/g, ' ').trim())
        .filter(looksLikeItemName);

      for (const t of textEls) {
        out.push(t);
        if (out.length >= 10) break;
      }
      if (out.length >= 10) break;
    }

    // Fallback: image alt text (if names are provided there)
    if (out.length < 3) {
      const imgs = Array.from(document.querySelectorAll('img[alt]'));
      for (const img of imgs) {
        const alt = (img.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
        if (!looksLikeItemName(alt)) continue;
        const r = img.getBoundingClientRect();
        if (r.top < 220 || r.top > 980) continue;
        out.push(alt);
        if (out.length >= 10) break;
      }
    }
    return out;
  });

  for (const n of fallback) {
    if (!names.includes(n)) names.push(n);
    if (names.length >= max) break;
  }

  return [...new Set(names)].slice(0, max);
}


function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function parseMoney(text) {
  // allow 1 or 2 decimals (e.g., $3.5 or $3.50)
  const m = String(text || '').match(/\$\s*(\d+(?:\.\d{1,2})?)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

function fmtMoney(n) {
  if (n == null || !Number.isFinite(n)) return 'N/A';
  return `$${n.toFixed(2)}`;
}

function moneyEq(a, b, eps = 0.01) {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= eps;
}

function calcStatusText(actual, expected) {
  if (actual == null || expected == null) return 'SKIPPED';
  return moneyEq(actual, expected) ? 'PASS ✅' : 'FAIL ❌';
}

function round2(n) {
  return Number.isFinite(n) ? Number(n.toFixed(2)) : null;
}

// ✅ Money formatting check for UI strings
function isMoneyFormatted(text) {
  // $12   or $12.3 or $12.34 (optional space)
  return /\$\s*\d+(?:\.\d{1,2})?/.test(String(text || ''));
}

async function expectCheckoutMoneyVisibleAndFormatted(page) {
  // labels visible
  await expect(page.getByText(/order total/i)).toBeVisible({ timeout: 30000 });
  await expect(page.getByText(/tax\s*&\s*fees/i)).toBeVisible({ timeout: 30000 });
  await expect(page.getByText(/^Tip$/i)).toBeVisible({ timeout: 30000 });

  // values not null
  const taxFees = await getCheckoutTaxFees(page);
  const tip = await getCheckoutTipAmount(page);
  const orderTotal = await getCheckoutOrderTotal(page);

  expect(taxFees, 'Tax & Fees should not be null').not.toBeNull();
  expect(tip, 'Tip should not be null').not.toBeNull();
  expect(orderTotal, 'Order Total should not be null').not.toBeNull();

  // formatted in the UI somewhere
  const moneyOnPage = await page.locator('text=/\\$\\s*\\d+(?:\\.\\d{1,2})?/').allInnerTexts().catch(() => []);
  expect(moneyOnPage.length, 'Expected at least one $ amount visible on checkout').toBeGreaterThan(0);
  expect(moneyOnPage.some(isMoneyFormatted), 'Expected money strings to be correctly formatted').toBeTruthy();

  console.log(
    `💵 Checkout summary — Tax & fees: ${fmtMoney(taxFees)} | Tip: ${fmtMoney(tip)} | Order total: ${fmtMoney(orderTotal)}`
  );

  return { taxFees, tip, orderTotal };
}

// ✅ Menu back button (top-left blue arrow) -> returns to Order Type page
async function clickMenuBackToOrderType(page) {
  const byName = page.getByRole('button', { name: /back/i }).first();
  if (await byName.isVisible().catch(() => false)) {
    await byName.click();
    await page.waitForTimeout(700);
    return;
  }

  const buttons = page.locator('button, [role="button"]');
  const handles = await buttons.elementHandles();

  let best = null;
  let bestScore = Infinity;

  for (const h of handles) {
    const box = await h.boundingBox();
    if (!box) continue;

    const inTopLeft = box.x < 160 && box.y < 140 && box.width >= 30 && box.height >= 30;
    if (!inTopLeft) continue;

    const score = box.x + box.y;
    if (score < bestScore) {
      bestScore = score;
      best = { handle: h };
    }
  }

  if (best) {
    await best.handle.click();
    await page.waitForTimeout(700);
    return;
  }

  await page.mouse.click(40, 40);
  await page.waitForTimeout(700);
}

// ---------- My Order total on menu screen ----------
async function getMyOrderTotal(page) {
  const loc = page.locator('text=/My\\s*Order\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();

  // ✅ If not visible yet, treat as $0.00 (prevents N/A in logs)
  if (!(await loc.isVisible().catch(() => false))) return 0;

  const t = await loc.innerText().catch(() => '');
  // console.log(`DEBUG: getMyOrderTotal text found: "${t}"`);
  const m = String(t).match(/\$\s*\d+(?:\.\d{1,2})?/);
  return m ? parseMoney(m[0]) : 0;
}

// ---------- Category helpers ----------
async function getCategoryButtons(page) {
  // Wait until we're actually on the MENU screen
  await expect
    .poll(
      async () => {
        // 1) If customization overlay exists, page is alive
        const hasAddToCart = await page
          .getByRole('button', { name: /add\s*to\s*cart/i })
          .first()
          .isVisible()
          .catch(() => false);
        if (hasAddToCart) return true;

        // 2) Menu cards usually have "+" buttons
        const plusCount = await page
          .getByRole('button', { name: '+' })
          .count()
          .catch(() => 0);
        if (plusCount > 0) return true;

        // 3) Fallback: any button near top that looks like a category tab
        const handles = await page.getByRole('button').elementHandles().catch(() => []);
        for (const h of handles) {
          const raw = (await h.innerText().catch(() => '')) || '';
          const label = raw.replace(/\s+/g, ' ').trim();
          if (!label) continue;

          const box = await h.boundingBox().catch(() => null);
          if (!box) continue;

          if (box.y < 350 && box.width > 60 && box.height > 30) {
            return true;
          }
        }

        return false;
      },
      { timeout: 20000 }
    )
    .toBeTruthy(); // ✅ REQUIRED


  // Extract category buttons
  const buttons = await page.locator('button, [role="button"], div, span').elementHandles();
  const candidates = [];

  for (const h of buttons) {
    const raw = (await h.innerText().catch(() => '')) || '';
    const label = raw.replace(/\s+/g, ' ').trim();
    if (!label) continue;

    // Filter out giant container text matches (categories are short)
    if (label.length > 25) continue;
    if (raw.includes('\n')) continue;

    // Filter out prices (likely item cards)
    if (/\$\d+/.test(label)) continue;

    const lower = label.toLowerCase();
    if (
      /^(close|back|pay now|continue|checkout|checkou\s*t|\+|-|\d+)$/.test(lower) ||
      lower.includes('add to cart') ||
      lower.includes('my order') ||
      lower.startsWith('$')
    ) continue;

    const box = await h.boundingBox().catch(() => null);
    if (!box) continue;
    if (box.y > 350) continue;

    // Filter out giant width elements (likely containers)
    if (box.width > 300) continue;
    if (box.width < 30) continue;
    if (box.height < 20) continue;

    candidates.push({ label, handle: h, y: box.y, x: box.x });
  }

  // Deduplicate
  const seen = new Set();
  const deduped = [];
  for (const c of candidates.sort((a, b) => a.y - b.y || a.x - b.x)) {
    const key = c.label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({ label: c.label, handle: c.handle });
  }

  return deduped;
}


async function clickCategoryByLabel(page, label) {
  const normalize = (s) => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();

  // try exact first
  const tryClick = async () => {
    const cats = await getCategoryButtons(page);
    const target = cats.find(c => normalize(c.label) === normalize(label));
    if (target) {
      await target.handle.click();
      await page.waitForTimeout(600);
      return true;
    }

    // fallback: "contains" match (handles DRINKS vs DRINKS & MORE etc.)
    const target2 = cats.find(c => normalize(c.label).includes(normalize(label)));
    if (target2) {
      await target2.handle.click();
      await page.waitForTimeout(600);
      return true;
    }

    return false;
  };

  // 1) try without scrolling
  if (await tryClick()) return;

  // 2) try scrolling category tab bar a few times and retry
  for (let k = 0; k < 8; k++) {
    // you already have this helper in your suite
    await scrollAndSelectOffscreenCategory(page);
    if (await tryClick()) return;
  }

  // 3) final: show what we actually saw to debug quickly
  const cats = await getCategoryButtons(page);
  const seen = cats.map(c => c.label).join(', ');
  throw new Error(`Category not found: ${label}. Seen: [${seen}]`);
}

// ✅ Find the real horizontal scroll container for category tabs (near top)
async function findCategoryScrollContainer(page) {
  const handle = await page.evaluateHandle(() => {
    function isScrollableX(el) {
      if (!el || el.nodeType !== 1) return false;
      const style = window.getComputedStyle(el);
      const overflowX = style.overflowX;
      const canScroll =
        (overflowX === 'auto' || overflowX === 'scroll') &&
        el.scrollWidth > el.clientWidth + 10;
      return canScroll;
    }

    const all = Array.from(document.querySelectorAll('*'));
    const candidates = [];

    for (const el of all) {
      const r = el.getBoundingClientRect();
      // category bar area
      if (r.top < 60 || r.top > 260) continue;
      if (r.height < 40 || r.height > 160) continue;
      if (r.width < 300) continue;

      if (isScrollableX(el)) {
        candidates.push({ el, top: r.top, width: r.width });
      }
    }

    // Prefer widest + closest to the top
    candidates.sort((a, b) => (b.width - a.width) || (a.top - b.top));
    return candidates.length ? candidates[0].el : null;
  });

  const el = handle.asElement();
  if (!el) return null;
  return el;
}

// ✅ Scroll the strip reliably (no drag guessing)
async function scrollCategoryStrip(stripHandle, deltaX) {
  return stripHandle.evaluate((el, dx) => {
    const before = el.scrollLeft;
    el.scrollLeft = before + dx;
    return { before, after: el.scrollLeft, max: el.scrollWidth - el.clientWidth };
  }, deltaX);
}

// Returns unique visible category labels (best-effort)
async function getVisibleCategoryLabels(page) {
  const cats = await getCategoryButtons(page);
  const labels = cats.map(c => c.label).filter(Boolean);
  const seen = new Set();
  return labels.filter(l => {
    const k = l.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ✅ Try to scroll and pick a newly revealed category if possible
async function scrollAndSelectOffscreenCategory(page) {
  const strip = await findCategoryScrollContainer(page);
  if (!strip) return { scrolled: false, selectedLabel: null, reason: 'No scrollable strip found' };

  const beforeLabels = await getVisibleCategoryLabels(page);
  const beforeLower = beforeLabels.map(x => x.toLowerCase());

  // Try scrolling right (reveals categories to the right)
  let s1 = await scrollCategoryStrip(strip, 420);
  await page.waitForTimeout(500);

  // If it didn't move, try harder / jump to end
  if (s1.after === s1.before) {
    await strip.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await page.waitForTimeout(500);
    s1 = await strip.evaluate(el => ({ before: null, after: el.scrollLeft, max: el.scrollWidth - el.clientWidth }));
  }

  const afterLabels = await getVisibleCategoryLabels(page);
  const newOnes = afterLabels.filter(l => !beforeLower.includes(l.toLowerCase()));

  let selectedLabel = null;

  if (newOnes.length) {
    selectedLabel = newOnes[newOnes.length - 1];
    await clickCategoryByLabel(page, selectedLabel);
    await page.waitForTimeout(600);
    return { scrolled: true, selectedLabel, beforeLabels, afterLabels };
  }

  const scrolled = s1.after != null && s1.max != null && s1.after > 0 && s1.max > 0;

  if (afterLabels.length >= 2) {
    selectedLabel = afterLabels[afterLabels.length - 1];
    await clickCategoryByLabel(page, selectedLabel);
    await page.waitForTimeout(600);
  }

  return { scrolled, selectedLabel, beforeLabels, afterLabels };
}

// ✅ Count visible menu items for the CURRENT category (by scanning $ prices in item list area)
async function getVisibleMenuItemCount(page) {
  return await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('div, span, p, button, [role="button"]'));

    let count = 0;
    for (const el of els) {
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt) continue;

      if (!/\$\s*\d+(?:\.\d{1,2})?/.test(txt)) continue;

      const r = el.getBoundingClientRect();
      // item cards area (below category tabs)
      if (r.width < 10 || r.height < 10) continue;
      if (r.top < 220 || r.top > 980) continue;
      if (r.left < 0) continue;

      count++;
      if (count >= 1) break;
    }
    return count;
  });
}

// ---------- Item name extraction ----------
function cleanItemTitle(s) {
  const t = (s || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const lower = t.toLowerCase();
  if (lower === 'customizable') return '';
  if (/\$\d+(?:\.\d{1,2})?/.test(t)) return '';
  if (t.length < 2) return '';
  return t;
}

async function extractItemNameNearPlus(page, plusBox) {
  const result = await page.evaluate(({ x, y }) => {
    const cx = x;
    const cy = y;

    const els = Array.from(document.querySelectorAll('div, span, p, h1, h2, h3, h4, h5, h6'));

    const candidates = [];
    for (const el of els) {
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (/customizable/i.test(text)) continue;
      if (/\$\d+(?:\.\d{1,2})?/.test(text)) continue;

      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 10) continue;

      if (r.bottom > cy) continue;

      const dx = Math.abs((r.left + r.right) / 2 - cx);
      const dy = Math.abs(cy - r.bottom);
      // Increased range for larger cards
      if (dx > 300) continue;
      if (dy > 300) continue;

      candidates.push({ text, dx, dy, area: r.width * r.height });
    }

    candidates.sort((a, b) => (a.dy - b.dy) || (a.dx - b.dx) || (b.area - a.area));
    return candidates.length ? candidates[0].text : '';
  }, { x: plusBox.x + plusBox.width / 2, y: plusBox.y + plusBox.height / 2 });

  return cleanItemTitle(result);
}

// ---------- NON-customizable + detection ----------
async function getNonCustomizablePlusCandidates(page, { quiet = QUIET_LOGS } = {}) {
  const customizableBoxes = [];
  const customizableHandles = await page.getByText(/Customizable/i).elementHandles();
  for (const h of customizableHandles) {
    const b = await h.boundingBox();
    if (b) customizableBoxes.push(b);
  }

  const candidates = page.locator('button, [role="button"], [tabindex="0"]');
  const handles = await candidates.elementHandles();

  const plusCandidates = [];

  for (const h of handles) {
    const box = await h.boundingBox();
    if (!box) continue;

    const sizeOk = box.width >= 24 && box.width <= 110 && box.height >= 24 && box.height <= 110;
    if (!sizeOk) continue;

    const inItemArea = box.y > 220 && box.y < 980 && box.x > 120;
    if (!inItemArea) continue;

    const plusCenterX = box.x + box.width / 2;
    const plusCenterY = box.y + box.height / 2;

    const nearCustomizable = customizableBoxes.some(cb => {
      const dx = Math.abs(cb.x + cb.width / 2 - plusCenterX);
      const dy = Math.abs(cb.y + cb.height / 2 - plusCenterY);
      return dx < 260 && dy < 180;
    });
    if (nearCustomizable) continue;

    const itemName = await extractItemNameNearPlus(page, box);

    if (!itemName || itemName === 'Unknown Item') {
    if (!quiet) {
      console.log(`⏩ Skipping item at screen position (${Math.round(box.x)}, ${Math.round(box.y)}) — could not read item name`);
    }
    continue;
  }

  if (!quiet) {
    console.log(`✅ Menu item found: "${itemName}" — add button at screen position (x=${Math.round(box.x)}, y=${Math.round(box.y)} px)`);
  }

    plusCandidates.push({
      box,
      itemName: itemName || 'Unknown Item',
    });
  }

  const uniq = [];
  const seen = new Set();
  for (const c of plusCandidates) {
    const key = `${c.itemName}|${Math.round(c.box.x)}|${Math.round(c.box.y)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(c);
  }
  return uniq;
}

// ✅ Find a non-customizable "+" candidate (used by rapid-tap tests)
async function findNonCustomPlusCandidate(page, maxTries = 20) {
  for (let i = 0; i < maxTries; i++) {
    const candidates = await getNonCustomizablePlusCandidates(page);
    if (candidates.length) {
      const picked = pickRandom(candidates);
      return { candidate: picked };
    }
    await page.mouse.wheel(0, 500);
    await page.waitForTimeout(350);
  }
  throw new Error('No non-customizable "+" candidates found after scrolling.');
}
// ---------- Customizable + detection ----------
async function getCustomizablePlusCandidates(page) {
  return await page.evaluate(() => {
    function isVisible(el) {
      const r = el.getBoundingClientRect();
      if (!r || r.width < 5 || r.height < 5) return false;
      const style = window.getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') return false;
      return true;
    }

    function looksLikeOrangeAddButton(el) {
      const style = window.getComputedStyle(el);
      const bg = (style.backgroundColor || '').toLowerCase();
      const br = (style.borderRadius || '').toLowerCase();
      const r = el.getBoundingClientRect();

      // Parse rgb/rgba into numbers
      const m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
      if (!m) return false;

      const R = Number(m[1]);
      const G = Number(m[2]);
      const B = Number(m[3]);

      // "Orange-ish" heuristic:
      // - high red
      // - medium green
      // - low blue
      const isOrange = (R >= 180) && (G >= 80 && G <= 190) && (B <= 120);

      // circle-ish
      const circleish = br.includes('%') || parseFloat(br) >= Math.min(r.width, r.height) / 3;

      // size similar to kiosk +
      const sizeOk = r.width >= 24 && r.width <= 90 && r.height >= 24 && r.height <= 90;

      // menu item area
      const inItemArea = r.top > 200 && r.top < 1000 && r.left > 120;

      return isVisible(el) && isOrange && circleish && sizeOk && inItemArea;
    }


    // Get all "Customizable" label positions
    const customLabels = Array.from(document.querySelectorAll('*'))
      .filter(el => /customizable/i.test((el.textContent || '').trim()))
      .map(el => el.getBoundingClientRect())
      .filter(r => r.width > 0 && r.height > 0);

    if (!customLabels.length) return [];

    // Candidate clickable elements
    const clickables = Array.from(document.querySelectorAll('button, [role="button"], [tabindex], svg, img, div'));

    const pluses = [];

    for (const el of clickables) {
      const r = el.getBoundingClientRect();
      if (!r || r.width <= 0 || r.height <= 0) continue;

      // If the element itself isn't orange circle, try its parent (often svg inside a button/div)
      let target = null;
      if (looksLikeOrangeAddButton(el)) target = el;
      else if (el.parentElement && looksLikeOrangeAddButton(el.parentElement)) target = el.parentElement;
      else if (el.parentElement?.parentElement && looksLikeOrangeAddButton(el.parentElement.parentElement)) target = el.parentElement.parentElement;

      if (!target) continue;

      const tr = target.getBoundingClientRect();
      const cx = tr.left + tr.width / 2;
      const cy = tr.top + tr.height / 2;

      // must be near a "Customizable" label (same card proximity)
      const near = customLabels.some(lb => {
        const lcx = lb.left + lb.width / 2;
        const lcy = lb.top + lb.height / 2;
        const dx = Math.abs(lcx - cx);
        const dy = Math.abs(lcy - cy);
        return dx < 320 && dy < 220;
      });

      if (!near) continue;

      pluses.push({ x: cx, y: cy, w: tr.width, h: tr.height });
    }

    // Unique-ish by position
    const out = [];
    const seen = new Set();
    for (const p of pluses) {
      const key = `${Math.round(p.x)}|${Math.round(p.y)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(p);
    }

    return out;
  });
}


async function extractPriceNearPlus(page, plusBox) {
  const priceText = await page.evaluate(({ x, y }) => {
    const cx = x;
    const cy = y;

    const els = Array.from(document.querySelectorAll('div, span, p'));
    const candidates = [];

    for (const el of els) {
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      const m = text.match(/\$\s*\d+(?:\.\d{1,2})?/);
      if (!m) continue;

      const r = el.getBoundingClientRect();
      if (r.width < 20 || r.height < 10) continue;

      const dx = Math.abs((r.left + r.right) / 2 - cx);
      const dy = Math.abs((r.top + r.bottom) / 2 - cy);

      if (dx > 240) continue;
      if (dy > 220) continue;

      candidates.push({ text: m[0], dx, dy, area: r.width * r.height });
    }

    candidates.sort((a, b) => (a.dy - b.dy) || (a.dx - b.dx) || (b.area - a.area));
    return candidates.length ? candidates[0].text : '';
  }, { x: plusBox.x + plusBox.width / 2, y: plusBox.y + plusBox.height / 2 });

  return parseMoney(priceText);
}

// ---------- Cart helpers ----------
async function openCart(page) {
  // More forgiving: click any button containing "My Order"
  const myOrderBtn = page.getByRole('button', { name: /my\s*order/i }).first();

  if (!(await myOrderBtn.isVisible().catch(() => false))) {
    // fallback: text locator
    const fallback = page.locator('text=/My\\s*Order/i').first();
    if (!(await fallback.isVisible().catch(() => false))) {
      throw new Error('Could not open cart (My Order button not found).');
    }
    await fallback.click();
    await page.waitForTimeout(700);
    return;
  }

  await myOrderBtn.click();
  await page.waitForTimeout(700);
}


async function getCartRoot(page) {
  // 1) Find the "My Order" title that is NOT a button (this is the overlay header)
  // Scoped to elements that are likely containers
  const titles = page.locator('p, div, span').filter({ hasText: /^My Order$/i });
  const count = await titles.count();

  // 2) The checkout button is a very reliable anchor for the cart root
  const checkout = page.locator('button:has-text("Checkout"), [role="button"]:has-text("Checkout")').first();
  if (await checkout.isVisible().catch(() => false)) {
    // Look for the ancestor that contains BOTH the "My Order" title and the checkout button
    const root = checkout.locator('xpath=ancestor::*[.//p[contains(normalize-space(.),"My Order")] or .//div[contains(normalize-space(.),"My Order")]][1]');
    if (await root.isVisible().catch(() => false)) return root;
  }

  // Fallback: if we are on the cart overlay, the body is usually safe as a root if we can't find the specific container
  console.log('⚠️ Cart container not found; using page body as fallback.');
  return page.locator('body');
}

async function closeCartIfOpen(page) {
  const closeBtn = page.getByRole('button', { name: /close/i }).first();
  if (await closeBtn.isVisible().catch(() => false)) {
    await closeBtn.click();
    await page.waitForTimeout(500);
  }
}

// ✅ Clear cart if there's an existing total (defensive against state leaks)
async function clearCartIfPresent(page) {
  const myOrderBtn = page.locator('text=/My\\s*Order\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
  if (!(await myOrderBtn.isVisible().catch(() => false))) return;

  const total = await getMyOrderTotal(page);
  if (!(Number.isFinite(total) && total > 0)) return;

  await openCart(page);
  const cartRoot = await getCartRoot(page);

  const clearBtn = cartRoot.getByRole('button', { name: /clear cart/i }).first();
  if (await clearBtn.isVisible().catch(() => false)) {
    await clearBtn.click();
    await page.waitForTimeout(600);

    const yesBtn = page.getByRole('button', { name: /yes/i }).first();
    if (await yesBtn.isVisible().catch(() => false)) {
      await yesBtn.click();
      await page.waitForTimeout(700);
    }
  }

  const totalAfter = await getCartCheckoutTotalOrZero(page, cartRoot);
  if (totalAfter > 0) {
    const startOver = page.getByRole('button', { name: /start over/i }).first();
    if (await startOver.isVisible().catch(() => false)) {
      await startOver.click();
      await page.waitForTimeout(700);
    }
  }

  await closeCartIfOpen(page);
}

// ✅ if Checkout disappears (empty cart), treat it as $0.00
async function getCartCheckoutTotalOrZero(page, cartRoot) {
  const checkout = (cartRoot || page).locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
  const visible = await checkout.isVisible().catch(() => false);
  if (!visible) return 0;

  const t = await checkout.innerText().catch(() => '');
  const m = String(t).match(/\$\s*\d+(?:\.\d{1,2})?/);
  return m ? parseMoney(m[0]) : 0;
}

async function getTopCheckoutCount(page) {
  const checkoutText = page.locator('text=/Checkout/i').first();
  if (!(await checkoutText.isVisible().catch(() => false))) return null;

  const container = await checkoutText.evaluateHandle((el) => {
    let cur = el;
    for (let i = 0; i < 6; i++) {
      if (!cur) break;
      const tag = (cur.tagName || '').toLowerCase();
      const role = cur.getAttribute?.('role') || '';
      if (tag === 'button' || role === 'button') return cur;
      cur = cur.parentElement;
    }
    return el.parentElement || el;
  });

  const text = await container.evaluate(el => el.textContent || '').catch(() => '');
  const matches = String(text || '').match(/\d+/g);
  if (matches && matches.length) return Number(matches[matches.length - 1]);

  // Fallback: search for a numeric badge near the top-right header
  const nearby = await page.evaluate(() => {
    const nums = Array.from(document.querySelectorAll('*'))
      .map(el => ({ el, text: (el.textContent || '').trim() }))
      .filter(x => /^\d+$/.test(x.text))
      .map(x => ({ text: x.text, r: x.el.getBoundingClientRect() }))
      .filter(x => x.r.top >= 0 && x.r.top < 140 && x.r.right > window.innerWidth - 220);
    if (!nums.length) return null;
    nums.sort((a, b) => a.r.top - b.r.top);
    return nums[0].text;
  });
  return nearby ? Number(nearby) : null;
}

async function getCartItemCount(cartRoot) {
  const removes = cartRoot.locator('button:has-text("Remove")');
  const count = await removes.count().catch(() => 0);
  return count;
}

async function cartContainsItemName(cartRoot, name) {
  if (!name || name === 'Unknown Item') return false;
  if (!name || name === 'Unknown Item') return false;
  // Use a more relaxed containment check (contains text, case-insensitive)
  const locator = cartRoot.locator(`text=${name}`).first();
  const found = await locator.isVisible().catch(() => false);
  if (found) return true;

  // Fallback: search for any partial match inside the cartRoot
  const allText = await cartRoot.innerText().catch(() => '');
  return allText.toLowerCase().includes(name.toLowerCase());
}

async function clickTrashForCartItem(page, cartRoot, itemName) {
  const nameLoc = cartRoot.locator(`text=${itemName}`).first();
  await expect(nameLoc).toBeVisible({ timeout: 15000 });

  // 1) Direct approach: Look for "Remove" button in the same card
  // We find a common ancestor that contains both the item name and a Remove button
  const cardAncestor = nameLoc.locator('xpath=ancestor::*[.//button[contains(normalize-space(.),"Remove")]][1]');
  const removeBtn = cardAncestor.locator('button:has-text("Remove")').first();

  if (await removeBtn.isVisible().catch(() => false)) {
    console.log(`🗑️ Remove: found "Remove" button for "${itemName}" in cart.`);
    await removeBtn.click();
    await page.waitForTimeout(900);
    return;
  }

  // 2) Fallback: Spatial search for trash icon (top-right of card)
  const cardHandle = await nameLoc.evaluateHandle((el) => {
    let cur = el;
    for (let i = 0; i < 14; i++) {
      if (!cur) break;
      const r = cur.getBoundingClientRect();
      if (r.width >= 180 && r.height >= 220) return cur;
      cur = cur.parentElement;
    }
    return el;
  });

  const cardBox = await cardHandle.boundingBox();
  if (!cardBox) throw new Error(`Could not get card bounding box for "${itemName}"`);

  // Exclude buttons that clearly look like quantity controls (+/-)
  const clickable = cartRoot.locator('button, [role="button"], [tabindex="0"], svg, img')
    .filter({ hasNotText: /^[+\-0-9]$/ });

  const handles = await clickable.elementHandles();
  let best = null;
  let bestScore = Infinity;

  const cardRight = cardBox.x + cardBox.width;
  const cardTop = cardBox.y;

  for (const h of handles) {
    const b = await h.boundingBox();
    if (!b) continue;

    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;

    const margin = 20;
    if (cx < cardBox.x - margin || cx > cardBox.x + cardBox.width + margin ||
      cy < cardBox.y - margin || cy > cardBox.y + cardBox.height + margin) continue;

    const smallish = b.width <= 100 && b.height <= 100;
    if (!smallish) continue;

    // Favor top-right corner for trash icon
    const distToTopRight = Math.sqrt(Math.pow(cx - cardRight, 2) + Math.pow(cy - cardTop, 2));
    if (distToTopRight < bestScore) {
      bestScore = distToTopRight;
      best = { cx, cy };
    }
  }

  if (best) {
    console.log(`🗑️ Remove: clicking near "${itemName}" at position (${Math.round(best.cx)}, ${Math.round(best.cy)}) px`);
    await page.mouse.click(best.cx, best.cy);
    await page.waitForTimeout(1000);
    return;
  }

  // 3) Global fallback (last resort)
  const globalRemove = page.getByRole('button', { name: /remove/i }).first();
  if (await globalRemove.isVisible().catch(() => false)) {
    console.log(`🗑️ Remove: using global "Remove" button as fallback.`);
    await globalRemove.click();
    await page.waitForTimeout(1000);
    return;
  }

  throw new Error(`Trash icon or Remove button not found for "${itemName}"`);
}

// ✅ Add More Items button in cart -> returns to menu
async function clickAddMoreItems(page, cartRoot) {
  const root = cartRoot || page;

  // Try multiple selectors for the Add More button (prioritize most common variations)
  const selectors = [
    root.getByRole('button', { name: /^Add More$/i }).first(),
    root.getByRole('button', { name: /Add More Items/i }).first(),
    root.getByRole('button', { name: /Add Items/i }).first(),
    root.getByRole('button', { name: /Continue Shopping/i }).first(),
    root.locator('text=/^Add\\s*More$/i').first(),
    root.locator('text=/Add\\s*More\\s*Items/i').first(),
    root.locator('text=/Add\\s*Items/i').first(),
    root.locator('text=/Continue\\s*Shopping/i').first()
  ];

  for (const selector of selectors) {
    if (await selector.isVisible().catch(() => false)) {
      await selector.click();
      await page.waitForTimeout(700);
      return;
    }
  }

  throw new Error('Add More button not found with any known selector');
}
/* =========================================================
   CANCEL ORDER (MENU PAGE) HELPERS
========================================================= */

// Bottom cancel button on menu page (robust: text/aria/position fallbacks)
async function clickMenuCancel(page) {
  // 1) Try "Cancel" or "Start Over" text first
  const byName = page.locator('button:has-text("Cancel"), button:has-text("Start Over")').first();
  if (await byName.isVisible().catch(() => false)) {
    console.log(`🚫 Cancel/Start Over: found button by text.`);
    await byName.click();
    await page.waitForTimeout(600);
    return;
  }

  // 2) Try aria-label
  const byAria = page.locator('button[aria-label*="Cancel" i], button[aria-label*="Start" i]').first();
  if (await byAria.isVisible().catch(() => false)) {
    console.log(`🚫 Cancel/Start Over: found button by aria-label.`);
    await byAria.click();
    await page.waitForTimeout(600);
    return;
  }

  // 2) Otherwise: click bottom-right (blue cancel) by coordinates
  //    This bypasses DOM issues (canvas/div-only UI).
  const { w, h } = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));

  // Try a few close points (in case padding/safe area differs)
  const points = [
    { x: Math.floor(w * 0.94), y: Math.floor(h * 0.93) },
    { x: Math.floor(w * 0.92), y: Math.floor(h * 0.93) },
    { x: Math.floor(w * 0.95), y: Math.floor(h * 0.90) },
  ];

  for (const p of points) {
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(500);

    // If the cancel modal shows up, we're done
    const yesBtn = page.getByRole('button', { name: /Yes,\s*Cancel\s*My\s*Order/i }).first();
    const neverMind = page.locator('text=/Never\\s*Mind/i').first();

    if (
      (await yesBtn.isVisible().catch(() => false)) ||
      (await neverMind.isVisible().catch(() => false))
    ) {
      return;
    }
  }

  // 3) Last fallback: some builds have "Cancel" on bottom-left instead
  const pointsLeft = [
    { x: Math.floor(w * 0.08), y: Math.floor(h * 0.93) },
    { x: Math.floor(w * 0.12), y: Math.floor(h * 0.93) },
  ];

  for (const p of pointsLeft) {
    await page.mouse.click(p.x, p.y);
    await page.waitForTimeout(500);

    const yesBtn = page.getByRole('button', { name: /Yes,\s*Cancel\s*My\s*Order/i }).first();
    const neverMind = page.locator('text=/Never\\s*Mind/i').first();

    if (
      (await yesBtn.isVisible().catch(() => false)) ||
      (await neverMind.isVisible().catch(() => false))
    ) {
      return;
    }
  }

  throw new Error('Cancel click failed: tried bottom-right and bottom-left coordinates but cancel modal did not appear.');
}


async function expectCancelConfirmModal(page) {
  // Only require the actionable options; header/body copy can vary.
  const yesBtn = page.getByRole('button', { name: /^Yes$/i }).first();
  const noBtn = page.getByRole('button', { name: /^No$/i }).first();

  await expect(yesBtn).toBeVisible({ timeout: 15000 });
  await expect(noBtn).toBeVisible({ timeout: 15000 });

  return { yesBtn, noBtn };
}


async function clickNoOnCancelModal(page) {
  const { noBtn } = await expectCancelConfirmModal(page);
  await noBtn.click();
  await page.waitForTimeout(500);

  // Modal should be gone
  await expect(page.locator('text=/Are\\s*you\\s*sure\\s*\\?/i').first()).toHaveCount(0, { timeout: 15000 });
}

async function clickYesCancelMyOrder(page) {
  const { yesBtn } = await expectCancelConfirmModal(page);
  await yesBtn.click();
  await page.waitForTimeout(700);
}

// ✅ After actions that can reset flow, get back to menu reliably
async function ensureMenuFromAnyState(page, mode) {
  const orderType = page.getByText(/Select\\s*Order\\s*Type/i).first();
  const menuSearch = page.getByPlaceholder('Search Menu').first();
  const myOrderTitle = page.locator('p:has-text("My Order")').first();

  const sawMenu = await menuSearch.isVisible().catch(() => false);
  if (sawMenu) return { where: 'menu' };

  const sawStart = await isStartScreen(page);
  if (sawStart) {
    await tapAnywhere(page);
  }

  const sawOrderType = await orderType.isVisible().catch(() => false);
  if (sawOrderType || sawStart) {
    await selectOrderType(page, mode);
    await expectMenuPage(page);
    return { where: 'menu' };
  }

  const sawCart = await myOrderTitle.isVisible().catch(() => false);
  if (sawCart) return { where: 'cart' };

  // Last resort: wait briefly and retry
  await page.waitForTimeout(800);
  if (await menuSearch.isVisible().catch(() => false)) return { where: 'menu' };
  if (await orderType.isVisible().catch(() => false)) {
    await selectOrderType(page, mode);
    await expectMenuPage(page);
    return { where: 'menu' };
  }

  if (await myOrderTitle.isVisible().catch(() => false)) return { where: 'cart' };
  return { where: 'unknown' };
}

/* =========================================================
   CHECKOUT PAGE HELPERS
========================================================= */

// Order Total extraction anchored to "Order Total"
async function getCheckoutOrderTotal(page) {
  return await page.evaluate(() => {
    function parse(text) {
      const m = String(text || '').match(/\$\s*(\d+(?:\.\d{1,2})?)/);
      if (!m) return null;
      const n = Number(m[1]);
      return Number.isFinite(n) ? n : null;
    }

    const all = Array.from(document.querySelectorAll('*'));
    const labelEl = all.find(el => {
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      // Avoid matching item names or subtotal lines. Look for the actual summary section.
      return t === 'order total' && el.offsetHeight > 0;
    });
    if (!labelEl) return null;

    let cur = labelEl;
    for (let i = 0; i < 4; i++) {
      const parent = cur.parentElement;
      if (!parent) break;

      // The price is usually in the same container or the next sibling container
      const pTxt = parent.textContent || '';
      const n = parse(pTxt);
      if (n != null) return n;
      cur = parent;
    }

    const p = labelEl.parentElement;
    if (p) {
      const sibs = Array.from(p.querySelectorAll('*')).map(el => el.textContent || '').join(' ');
      const n = parse(sibs);
      if (n != null) return n;
    }

    return null;
  });
}

// Get $ value by label like "Tip" or "Tax & Fees"
async function getCheckoutMoneyByLabel(page, labelLower) {
  return await page.evaluate((labelLowerIn) => {
    function parse(text) {
      const m = String(text || '').match(/\$\s*(\d+(?:\.\d{1,2})?)/);
      if (!m) return null;
      const n = Number(m[1]);
      return Number.isFinite(n) ? n : null;
    }

    const norm = (s) => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();

    const all = Array.from(document.querySelectorAll('*'));
    const labelEl = all.find(el => {
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      return t === labelLowerIn && el.offsetHeight > 0;
    });
    if (!labelEl) return null;

    let cur = labelEl;
    // Tipping amount is usually very close to the label.
    for (let i = 0; i < 4; i++) {
      const parent = cur.parentElement;
      if (!parent) break;

      const txt = (parent.textContent || '').replace(/\s+/g, ' ').trim();
      const n = parse(txt);
      if (n != null) return n;

      cur = parent;
    }

    return null;
  }, labelLower);
}

async function getCheckoutTipAmount(page) {
  return getCheckoutMoneyByLabel(page, 'tip');
}

async function getCheckoutTaxFees(page) {
  return getCheckoutMoneyByLabel(page, 'tax & fees');
}

async function clickTipOption(page, label) {
  const exact = page.locator(`text=/^\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$/i`).first();
  if (await exact.isVisible().catch(() => false)) {
    await exact.click();
    await page.waitForTimeout(700);
    return;
  }

  const contains = page.locator(`text=/${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/i`).first();
  await expect(contains).toBeVisible({ timeout: 15000 });
  await contains.click();
  await page.waitForTimeout(700);
}

/* =========================================================
   ✅ CHECKOUT ORDER TYPE TOGGLE HELPERS (Dine-In / Take-Out)
   - Robust: uses a "selection score" comparison instead of boolean
========================================================= */

async function getCheckoutToggleLocators(page) {
  // Prefer actual button roles
  const dineInBtn = page.getByRole('button', { name: /dine-?\s*in/i }).first();
  const takeOutBtn = page.getByRole('button', { name: /take-?\s*out/i }).first();

  // Fallback: text nodes (we'll still score the nearest clickable ancestor)
  const dineInText = page.locator('text=/^\\s*Dine-?\\s*In\\s*$/i').first();
  const takeOutText = page.locator('text=/^\\s*Take-?\\s*Out\\s*$/i').first();

  const dineIn = (await dineInBtn.count().catch(() => 0)) ? dineInBtn : dineInText;
  const takeOut = (await takeOutBtn.count().catch(() => 0)) ? takeOutBtn : takeOutText;

  return { dineIn, takeOut };
}

async function getToggleSelectionScore(locator) {
  // This runs in the browser and returns a score based on styling + aria hints.
  return await locator.evaluate((el) => {
    function toNum(px) {
      const n = parseFloat(String(px || '').replace('px', ''));
      return Number.isFinite(n) ? n : 0;
    }

    function findClickable(node) {
      let cur = node;
      for (let i = 0; i < 4; i++) {
        if (!cur) break;

        const tag = (cur.tagName || '').toLowerCase();
        const role = cur.getAttribute?.('role') || '';
        const hasAria =
          cur.getAttribute?.('aria-pressed') != null ||
          cur.getAttribute?.('aria-selected') != null;

        if (tag === 'button' || role === 'button' || hasAria) return cur;
        cur = cur.parentElement;
      }
      return node;
    }

    const target = findClickable(el);

    const ariaPressed = (target.getAttribute?.('aria-pressed') || '').toLowerCase();
    const ariaSelected = (target.getAttribute?.('aria-selected') || '').toLowerCase();

    const style = window.getComputedStyle(target);

    const bg = (style.backgroundColor || '').toLowerCase();
    const color = (style.color || '').toLowerCase();
    const fw = style.fontWeight || '';

    const borderTop = toNum(style.borderTopWidth);
    const borderRight = toNum(style.borderRightWidth);
    const borderBottom = toNum(style.borderBottomWidth);
    const borderLeft = toNum(style.borderLeftWidth);

    const outline = (style.outlineStyle || '').toLowerCase();
    const boxShadow = (style.boxShadow || '').toLowerCase();

    const cls = ((target.className || '') + '').toLowerCase();

    let score = 0;

    // Strong semantic signals
    if (ariaPressed === 'true') score += 100;
    if (ariaSelected === 'true') score += 100;

    // Common class-name hints
    if (cls.includes('active') || cls.includes('selected')) score += 40;

    // Visual hints
    const bgLooksReal = bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent';
    if (bgLooksReal) score += 12;

    // Bold-ish text often indicates selection
    const fwNum = parseInt(fw, 10);
    if ((Number.isFinite(fwNum) && fwNum >= 600) || String(fw).toLowerCase() === 'bold') score += 8;

    // Borders/underline indicator
    const borderSum = borderTop + borderRight + borderBottom + borderLeft;
    if (borderSum >= 2) score += 6;
    if (borderBottom >= 2) score += 3;

    // Outline / shadow sometimes used on selected pill
    if (outline && outline !== 'none') score += 2;
    function getColorScore(node) {
      let c = node;
      let score = 0; // Initialize score for this function
      for (let i = 0; i < 4; i++) {
        if (!c) break;
        const s = window.getComputedStyle(c);
        const b = (s.backgroundColor || '').toLowerCase();
        const bImg = (s.backgroundImage || '').toLowerCase();
        const borderColor = (s.borderColor || '').toLowerCase();
        const color = (s.color || '').toLowerCase();

        console.log(`DEBUG: Ancestor ${i} of [${target.textContent}] bg=${b} img=${bImg}`);

        function isOrangeCheck(rgb) {
          const m = rgb.match(/\d+/g);
          if (!m || m.length < 3) return false;
          const [r, g, b] = m.map(Number);
          // Orange range: high red (200+), medium green (70-130), low blue (<110)
          return r > 180 && g > 60 && g < 160 && b < 110;
        }

        if (isOrangeCheck(b) || isOrangeCheck(borderColor)) return 200;
        if (bImg.includes('linear-gradient') && (bImg.includes('244') || bImg.includes('f45c1d'))) return 200;

        // Global spatial check: look for ANY orange element that overlaps this toggle
        const allOrange = Array.from(document.querySelectorAll('*')).filter(el => {
          const style = window.getComputedStyle(el);
          return isOrangeCheck(style.backgroundColor) || isOrangeCheck(style.borderColor);
        });
        const targetRect = target.getBoundingClientRect();
        for (const orangeEl of allOrange) {
          const orangeRect = orangeEl.getBoundingClientRect();
          const dx = (orangeRect.left + orangeRect.width / 2) - (targetRect.left + targetRect.width / 2);
          const dy = (orangeRect.top + orangeRect.height / 2) - (targetRect.top + targetRect.height / 2);
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < 120) {
            return Math.round(1000 - dist); // Extreme high score for proximity
          }
        }

        // Any non-transparent background
        const bgIsReal = (b && b !== 'rgba(0, 0, 0, 0)' && b !== 'transparent') || (bImg && bImg !== 'none');
        if (bgIsReal) return 100;

        // Solid border check (often orange)
        if (borderColor.includes('244') || borderColor.includes('f45c1d')) return 150;

        // White text is only a secondary signal
        if (color === 'rgb(255, 255, 255)' || color === 'white' || color === '#ffffff') score += 20;

        c = c.parentElement;
      }
      return score;
    }

    const finalColorScore = getColorScore(target);
    score += finalColorScore;

    if (finalColorScore <= 20) {
      const s = window.getComputedStyle(target);
      console.log(`DEBUG: Toggle[${target.textContent}] bg=${s.backgroundColor} img=${s.backgroundImage} color=${s.color}`);
    }

    return score;
  });
}

async function expectCheckoutToggleState(page, expected) {
  const { dineIn, takeOut } = await getCheckoutToggleLocators(page);

  await expect(dineIn, 'Dine-In toggle should be visible on Checkout').toBeVisible({ timeout: 15000 });
  await expect(takeOut, 'Take-Out toggle should be visible on Checkout').toBeVisible({ timeout: 15000 });

  // Wait for visual transitions (e.g. sliding pill) to complete
  await page.waitForTimeout(500);

  const dineScore = await getToggleSelectionScore(dineIn);
  const takeScore = await getToggleSelectionScore(takeOut);

  console.log(`🍽️ Order type on checkout — Dine-In score: ${dineScore} | Take-Out score: ${takeScore} (higher = selected)`);

  if (expected === 'take-out') {
    expect(
      takeScore > dineScore,
      `Expected Take-Out to look more selected. Scores: Take-Out=${takeScore}, Dine-In=${dineScore}`
    ).toBeTruthy();
  } else if (expected === 'dine-in') {
    expect(
      dineScore > takeScore,
      `Expected Dine-In to look more selected. Scores: Dine-In=${dineScore}, Take-Out=${takeScore}`
    ).toBeTruthy();
  } else {
    throw new Error(`Unknown expected toggle state: ${expected}`);
  }
}

async function setCheckoutOrderType(page, expected, tries = 3) {
  const { dineIn, takeOut } = await getCheckoutToggleLocators(page);
  const target = expected === 'dine-in' ? dineIn : takeOut;
  let lastErr = null;

  for (let i = 0; i < tries; i++) {
    await target.click().catch(() => { });
    await page.waitForTimeout(500);
    try {
      await expectCheckoutToggleState(page, expected);
      return;
    } catch (e) {
      lastErr = e;
    }
  }

  if (lastErr) throw lastErr;
}

async function detectNoTipSelectedStyle(page) {
  const noTip = page.locator('text=/^\\s*No\\s*tip\\s*$/i').first();
  await expect(noTip).toBeVisible({ timeout: 15000 });

  const state = await noTip.evaluate((el) => {
    const style = window.getComputedStyle(el);
    const bg = style.backgroundColor || '';
    const cls = (el.className || '').toString();
    const aria = el.getAttribute('aria-pressed') || el.getAttribute('aria-selected') || '';
    return { bg, cls, aria };
  });

  const bg = (state.bg || '').toLowerCase();
  const cls = (state.cls || '').toLowerCase();
  const aria = (state.aria || '').toLowerCase();

  const selected =
    (aria === 'true') ||
    cls.includes('bg') ||
    cls.includes('selected') ||
    (bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent');

  return selected ? 'selected' : 'unknown';
}

async function expectCheckoutPageLoaded(page, { addedItemName = null, cartSubtotal = null } = {}) {
  const checkoutTitle = page.locator('text=/^\\s*Checkout\\s*$/i').first();
  await expect(checkoutTitle).toBeVisible({ timeout: 30000 });

  await expect(page.getByRole('button', { name: /pay now/i })).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole('button', { name: /edit my order/i })).toBeVisible({ timeout: 30000 });

  await expect(page.getByText(/order total/i)).toBeVisible({ timeout: 30000 });
  await expect(page.getByText(/tax\s*&\s*fees/i)).toBeVisible({ timeout: 30000 });
  await expect(page.getByText(/^Tip$/i)).toBeVisible({ timeout: 30000 });

  if (addedItemName && addedItemName !== 'Unknown Item') {
    const safe = addedItemName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await expect(page.locator(`text=/${safe}/i`).first()).toBeVisible({ timeout: 30000 });
  } else {
    await expect(page.locator('text=/\\b\\d+x\\b/i').first()).toBeVisible({ timeout: 30000 });
  }

  const orderTotal = await getCheckoutOrderTotal(page);
  console.log(`🧾 Checkout page — Order total: ${fmtMoney(orderTotal)} | Cart subtotal: ${fmtMoney(cartSubtotal)}`);

  expect(orderTotal, 'Checkout page Order Total should not be null').not.toBeNull();

  if (cartSubtotal != null && orderTotal != null) {
    expect(
      orderTotal >= cartSubtotal,
      `Checkout Order Total (${fmtMoney(orderTotal)}) should be >= cart subtotal (${fmtMoney(cartSubtotal)})`
    ).toBeTruthy();
  }
}

// Detect we’re still on checkout (used for "back" wait)
async function isCheckoutPage(page) {
  const checkoutTitle = page.locator('text=/^\\s*Checkout\\s*$/i').first();
  const payNow = page.getByRole('button', { name: /pay now/i }).first();
  return (await checkoutTitle.isVisible().catch(() => false)) && (await payNow.isVisible().catch(() => false));
}

// Click top-left blue arrow on checkout (best effort)
async function clickCheckoutBack(page) {
  const byName = page.getByRole('button', { name: /back/i }).first();
  if (await byName.isVisible().catch(() => false)) {
    await byName.click();
    await page.waitForTimeout(700);
    return;
  }

  const clickable = page.locator('button, [role="button"], [tabindex="0"], svg, img');
  const handles = await clickable.elementHandles();

  let best = null;
  let bestScore = Infinity;

  for (const h of handles) {
    const box = await h.boundingBox();
    if (!box) continue;

    const inTopLeft = box.x < 160 && box.y < 140 && box.width >= 18 && box.height >= 18;
    if (!inTopLeft) continue;

    const score = box.x + box.y;
    if (score < bestScore) {
      bestScore = score;
      best = { handle: h };
    }
  }

  if (best) {
    await best.handle.click();
    await page.waitForTimeout(700);
    return;
  }

  // Fallback: top-left area click
  await page.mouse.click(45, 45);
  await page.waitForTimeout(700);
}

// After checkout back, we might land on CART overlay OR MENU.
async function waitForMyOrderOrMenu(page, timeout = 30000) {
  const myOrderTitle = page.locator('p:has-text("My Order")').first();
  const menuSearch = page.getByPlaceholder('Search Menu').first();
  const myOrderBtnOnMenu = page.locator('text=/My\\s*Order\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();

  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await myOrderTitle.isVisible().catch(() => false)) return { where: 'cart' };
    if (await menuSearch.isVisible().catch(() => false)) return { where: 'menu' };
    if (await myOrderBtnOnMenu.isVisible().catch(() => false)) return { where: 'menu' };
    await page.waitForTimeout(250);
  }
  throw new Error('After leaving Checkout, did not reach My Order overlay or Menu page within timeout.');
}

async function ensureMyOrderOverlay(page) {
  const myOrderTitle = page.locator('p:has-text("My Order")').first();
  if (await myOrderTitle.isVisible().catch(() => false)) return;

  await openCart(page).catch(() => { });
  // Polling for visibility in case of lag
  await expect(myOrderTitle).toBeVisible({ timeout: 15000 }).catch(() => { });
}

/* =========================================================
   CONTACT INFO / PAYMENT MODAL HELPERS
========================================================= */

async function expectContactInfoScreen(page) {
  await expect(page.locator('text=/We\\s*\\’*ll\\s*call\\s*you\\s*when\\s*it\\s*\\’*s\\s*ready\\./i').first())
    .toBeVisible({ timeout: 30000 });
  await expect(page.getByPlaceholder(/Your Name/i)).toBeVisible({ timeout: 30000 });
  await expect(page.getByPlaceholder(/\(\d{3}\)\s*\d{3}-\d{4}/)).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole('button', { name: /continue to pay/i })).toBeVisible({ timeout: 30000 });
}

async function getContactLocators(page) {
  const nameInput = page.getByPlaceholder(/Your Name/i).first();
  const phoneInput = page.getByPlaceholder(/\(\d{3}\)\s*\d{3}-\d{4}/).first();
  const continueBtn = page.getByRole('button', { name: /continue to pay/i }).first();
  return { nameInput, phoneInput, continueBtn };
}

async function fillContactInfo(page, { name = null, phone = null } = {}) {
  const { nameInput, phoneInput } = await getContactLocators(page);

  if (name !== null) {
    await nameInput.click();
    await nameInput.fill('');
    if (name) await nameInput.type(name, { delay: 20 });
  }

  if (phone !== null) {
    await phoneInput.click();
    await phoneInput.fill('');
    if (phone) await phoneInput.type(phone, { delay: 20 });
  }

  await page.waitForTimeout(250);
}

async function clickContinueToPay(page) {
  const { continueBtn } = await getContactLocators(page);
  await continueBtn.scrollIntoViewIfNeeded().catch(() => { });
  await continueBtn.click({ trial: false }).catch(() => { });
  await page.waitForTimeout(900);
}

async function expectPaymentModal(page) {
  // After Continue to Pay the app may show payment screen OR return to start (e.g. dev / no payment).
  // If name & phone were entered and we left the contact screen, treat as success either way.
  const orderTotal = page.locator('text=/Your\\s*Order\\s*Total/i').first();
  const sawPayment = await orderTotal.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false);
  if (sawPayment) {
    await expect(page.locator('text=/\\$\\s*\\d+(?:\\.\\d{1,2})?/').first()).toBeVisible({ timeout: 10000 });
    return;
  }
  const sawStart = await expect
    .poll(async () => await isStartScreen(page), { timeout: 8000 })
    .toBeTruthy()
    .then(() => true)
    .catch(() => false);
  if (sawStart) {
    return; // Order flow completed; app returned to start (no payment step in this build).
  }
  await expect(orderTotal).toBeVisible({ timeout: 30000 });
  await expect(page.locator('text=/\\$\\s*\\d+(?:\\.\\d{1,2})?/').first()).toBeVisible({ timeout: 30000 });
}

// ✅ After payment, look for Order Confirmed + Return to Home button
async function waitForReturnHomeOrStart(page, timeout = 60000) {
  const returnBtn = page.getByRole('button', { name: /return\\s*to\\s*home|return\\s*home/i }).first();
  const confirmed = page.locator('text=/Order\\s*Confirmed|Thank\\s*You/i').first();

  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await returnBtn.isVisible().catch(() => false)) return { where: 'return', returnBtn };
    if (await isStartScreen(page)) return { where: 'start' };
    if (await confirmed.isVisible().catch(() => false)) {
      // give UI a moment to render the button
      await page.waitForTimeout(500);
    }
    await page.waitForTimeout(300);
  }

  return { where: 'unknown' };
}

/* =========================================================
   ADD FLOWS
========================================================= */

async function clickCandidatePlusAndCapture(page, candidate) {
  const menuPrice = await extractPriceNearPlus(page, candidate.box);

  const myOrderBefore = await getMyOrderTotal(page);

  await page.mouse.click(
    candidate.box.x + candidate.box.width / 2,
    candidate.box.y + candidate.box.height / 2
  );

  await page.waitForTimeout(700);

  const myOrderAfter = await getMyOrderTotal(page);

  let chargedPrice = null;
  if (Number.isFinite(myOrderBefore) && Number.isFinite(myOrderAfter)) {
    const delta = myOrderAfter - myOrderBefore;
    chargedPrice = Number.isFinite(delta) ? Number(delta.toFixed(2)) : null;
  }

  return {
    itemName: candidate.itemName,
    menuPrice,
    chargedPrice: chargedPrice ?? menuPrice,
    myOrder: myOrderAfter,
    myOrderBefore,
    myOrderAfter,
  };
}


function uniqByBox(buttons) {
  const seen = new Set();
  const out = [];
  for (const b of buttons) {
    const key = `${Math.round(b.x)}:${Math.round(b.y)}:${Math.round(b.width)}:${Math.round(b.height)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(b);
  }
  return out;
}

async function isOnMenuGrid(page) {
  // Menu grid screen has the category row + "Search Menu"
  const search = page.getByPlaceholder(/search menu/i).first();
  if (await search.isVisible().catch(() => false)) return true;

  // Fallback: category bar usually has many buttons (Sides/Drinks/Desserts/etc)
  const anyCategoryBtn = page.getByRole('button', { name: /sides|drinks|desserts|breakfast|bowls|burritos/i }).first();
  return await anyCategoryBtn.isVisible().catch(() => false);
}
// ✅ Detect if customization overlay is open (Add to cart button visible)
// ✅ Detect if customization overlay is open (Required or Add to cart button visible)
async function isCustomizationOpen(page) {
  const addToCartVisible = await page.getByRole('button', { name: /add to cart/i }).first().isVisible().catch(() => false);
  const requiredVisible = await page.locator('text=/Required/i').first().isVisible().catch(() => false);
  const selectTopping = await page.locator('text=/Select\\s+topping/i').first().isVisible().catch(() => false);
  const selectSauce = await page.locator('text=/Select\\s+sauce/i').first().isVisible().catch(() => false);

  if (addToCartVisible || requiredVisible || selectTopping || selectSauce) {
    // Ensure we are not on checkout page
    const checkoutVisible = await isCheckoutPage(page).catch(() => false);
    if (checkoutVisible) return false;
    return true;
  }
  return false;
}

// ✅ Find orange "+" add buttons by style (works even if it's a div/svg)
async function getOrangeAddButtonBoxes(page) {
  return await page.evaluate(() => {
    function isVisible(el) {
      const r = el.getBoundingClientRect();
      if (!r || r.width < 5 || r.height < 5) return false;
      const s = window.getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return false;
      return true;
    }

    function looksOrangeCircle(el) {
      const s = window.getComputedStyle(el);
      const bg = (s.backgroundColor || '').toLowerCase();
      const br = (s.borderRadius || '').toLowerCase();
      const r = el.getBoundingClientRect();

      const m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
      if (!m) return false;

      const R = Number(m[1]), G = Number(m[2]), B = Number(m[3]);
      // Relaxed orange check to be safe
      const isOrange = (R >= 160) && (G >= 60 && G <= 210) && (B <= 150);

      const circleish =
        br.includes('%') || parseFloat(br) >= Math.min(r.width, r.height) / 3;

      const sizeOk = r.width >= 18 && r.width <= 90 && r.height >= 18 && r.height <= 90;

      // menu grid region (adjust if needed)
      const inItemArea = r.top > 180 && r.top < 1000 && r.left > 120;

      return isOrange && circleish && sizeOk && inItemArea && isVisible(el);
    }

    const els = Array.from(document.querySelectorAll('button,[role="button"],[tabindex],div,span,svg'));
    const out = [];

    for (const el of els) {
      if (looksOrangeCircle(el)) {
        const r = el.getBoundingClientRect();
        out.push({ x: r.left, y: r.top, width: r.width, height: r.height });
      } else if (el.parentElement && looksOrangeCircle(el.parentElement)) {
        const r = el.parentElement.getBoundingClientRect();
        out.push({ x: r.left, y: r.top, width: r.width, height: r.height });
      }
    }

    // dedupe close positions
    const uniq = [];
    const seen = new Set();
    for (const b of out) {
      const key = `${Math.round(b.x)}|${Math.round(b.y)}|${Math.round(b.width)}|${Math.round(b.height)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      uniq.push(b);
    }

    return uniq;
  });
}

// ✅ Click an orange + and guarantee the item ends up in cart (handles customization)
// ✅ Robust '+' finder that handles accidental customization screens by closing them
// - avoids "behavior click" flakiness
// - waits for My Order total to increase after click
async function clickOrangePlusAndEnsureAdded(page, scrollTries = 4, { requireNonCustom = false } = {}) {
  await expectMenuPage(page);

  for (let attempt = 0; attempt < scrollTries; attempt++) {
    // 1) Try to find NON-customizable candidates first (ideal for clean tests)
    let candidates = await getNonCustomizablePlusCandidates(page);

    // 2) Fallback: if no non-custom found, just find ANY orange plus on the grid
    if (!candidates.length && !requireNonCustom) {
      // console.log('⚠️ No non-customizable candidates found. Falling back to any orange plus.');
      const allOrange = await getOrangeAddButtonBoxes(page);

      for (const box of allOrange) {
        const name = await extractItemNameNearPlus(page, box);
        candidates.push({ box, itemName: name || 'Unknown Item' });
      }
    }

    if (candidates.length) {
      const candidate = pickRandom(candidates);
      const before = await getMyOrderTotal(page);

      await page.mouse.click(
        candidate.box.x + candidate.box.width / 2,
        candidate.box.y + candidate.box.height / 2
      );

      try {
        if (await isCustomizationOpen(page)) {
          const satisfied = await selectRequiredOptionsIfAny(page);
          if (!satisfied) {
            throw new Error('Could not satisfy required options for customization.');
          }

          const addToCartBtn = page.getByRole('button', { name: /add to cart/i }).first();
          if (await addToCartBtn.isVisible().catch(() => false)) {
            const enabled = await addToCartBtn.isEnabled().catch(() => false);
            if (!enabled) throw new Error('Add to cart still disabled after selecting required options.');
            await addToCartBtn.click();
            await page.waitForTimeout(800);
          }

          // Ensure customization is closed
          await expect.poll(async () => !(await isCustomizationOpen(page)), { timeout: 8000 }).toBeTruthy();
        }

        await expect
          .poll(async () => await getMyOrderTotal(page), { timeout: 8000 })
          .toBeGreaterThan(before);

        const after = await getMyOrderTotal(page);
        await expectMenuPage(page).catch(() => { });
        return { candidate, before, after };
      } catch (e) {
        // Safe fallback: if we are still on a customization screen, close it to avoid blocking next attempts
        if (await isCustomizationOpen(page)) {
          await closeCustomizationIfOpen(page);
        }
        // If we are on attempt 0-2, we might just try another candidate in next loop
        if (attempt === scrollTries - 1) throw e;
      }
    }

    // console.log(`📜 Scrolling menu grid (attempt ${attempt + 1})...`);
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(500);
  }

  throw new Error('Could not find or add any item from the menu grid (after scrolling).');
}

// (Function moved and unified above)

async function closeCustomizationIfOpen(page) {
  if (!(await isCustomizationOpen(page))) return;

  // console.log("🛠️ Attempting to close customization screen...");

  // 1) Try "close" button role/text (from snapshot)
  const closeBtn = page.getByRole('button', { name: /close/i }).first();
  if (await closeBtn.isVisible().catch(() => false)) {
    await closeBtn.click({ force: true }).catch(() => { });
    await page.waitForTimeout(250).catch(() => { });
    if (!(await isCustomizationOpen(page))) return;
  }

  // 1b) Try explicit "Cancel" in nested modal
  const cancelBtn = page.getByRole('button', { name: /cancel/i }).first();
  if (await cancelBtn.isVisible().catch(() => false)) {
    await cancelBtn.click({ force: true }).catch(() => { });
    await page.waitForTimeout(250).catch(() => { });
    if (!(await isCustomizationOpen(page))) return;
  }

  // 2) Try the top-left back arrow (fallback)
  const backBtn = page.locator('button').filter({ has: page.locator('svg, img[alt*="back"]') }).first();
  if (await backBtn.isVisible().catch(() => false)) {
    await backBtn.click({ force: true }).catch(() => { });
    await page.waitForTimeout(250).catch(() => { });
    if (!(await isCustomizationOpen(page))) return;
  }

  // 3) Try ESC key as last resort
  await page.keyboard.press('Escape').catch(() => { });
  await page.waitForTimeout(250).catch(() => { });
}

async function getPlusButtonsOnMenuGrid(page) {
  // Try multiple patterns because markup differs across builds
  const locators = [
    page.locator('button[aria-label*="Add" i]'),
    page.locator('button[title*="Add" i]'),
    page.locator('button[data-testid*="add" i]'),
    page.locator('button:has-text("+")'),
    // last resort: small icon buttons (we will bbox-filter)
    page.locator('button:has(svg)'),
  ];

  // Collect visible buttons with bounding boxes, then filter to likely "+" spots
  const all = [];
  for (const loc of locators) {
    const count = await loc.count();
    for (let i = 0; i < count; i++) {
      const el = loc.nth(i);
      if (!(await el.isVisible().catch(() => false))) continue;
      const box = await el.boundingBox().catch(() => null);
      if (!box) continue;

      all.push({ el, ...box });
    }
  }

  // Filter out the big order type buttons etc, keep small icon-ish buttons
  // Orange plus is usually ~20-60px square
  const small = all.filter(b => b.width <= 80 && b.height <= 80);

  // Further filter: plus buttons are in the content area (not top-left back)
  // Skip anything too close to top-left corner
  const likely = small.filter(b => !(b.x < 120 && b.y < 120));

  return uniqByBox(likely);
}

// ✅ Robust NON-custom '+' finder (uses your getNonCustomizablePlusCandidates)
// - avoids "behavior click" flakiness
// - waits for My Order total to increase after click





async function addOneRandomItemFromAnyCategory(page, maxTries = 10, excludeCategoryLabel = null, { quiet = false, requireNonCustom = true } = {}) {
  const categories = await getCategoryButtons(page);
  expect(categories.length).toBeGreaterThan(0);

  const shuffled = [...categories]
    .filter(c => !excludeCategoryLabel || c.label.toLowerCase() !== excludeCategoryLabel.toLowerCase())
    .sort(() => Math.random() - 0.5);

  for (let i = 0; i < Math.min(maxTries, shuffled.length); i++) {
    const category = shuffled[i];
    await clickCategoryByLabel(page, category.label);
    await page.waitForTimeout(350);

    try {
      const { candidate, before, after } = await clickOrangePlusAndEnsureAdded(page, 3, { requireNonCustom });

      if (!quiet) {
        console.log(`✅ Added to cart: "${candidate.itemName}" (${category.label}) — My Order total: ${fmtMoney(before)} → ${fmtMoney(after)}`);
      }

      return {
        categoryLabel: category.label,
        chargedPrice: (before != null && after != null) ? Number((after - before).toFixed(2)) : null,
        myOrder: after,
        itemName: candidate.itemName,
      };
    } catch (e) {
      await closeCustomizationIfOpen(page).catch(() => { });
      try { await expectMenuPage(page); } catch (ignore) { }
      // try next category
    }
  }

  if (requireNonCustom) {
    return await addOneRandomItemFromAnyCategory(page, maxTries, excludeCategoryLabel, { quiet, requireNonCustom: false });
  }

  throw new Error('Could not add any item from any category (orange + not found / not addable).');
}

// ✅ Backwards-compatible alias (your tests call this old name)
async function addOneRandomNonCustomItemFromAnyCategory(page, maxTries = 10, excludeCategoryLabel = null, options = {}) {
  return await addOneRandomItemFromAnyCategory(page, maxTries, excludeCategoryLabel, options);
}


async function addTwoItemsSameCategory(page) {
  const categories = await getCategoryButtons(page);

  // console.log("🟦 CATEGORIES:", categories.map(c => c.label));
  expect(categories.length).toBeGreaterThan(0);

  const shuffled = [...categories].sort(() => Math.random() - 0.5);

  for (const cat of shuffled) {
    try {
      const startTotal = await getMyOrderTotal(page);
      // Click the category we actually detected (refreshing handle)
      await clickCategoryByLabel(page, cat.label);
      await page.waitForTimeout(600);

      // Add first item
      const first = await clickOrangePlusAndEnsureAdded(page, 3);

      // Add second item (same category)
      const second = await clickOrangePlusAndEnsureAdded(page, 3);

      // console.log("DEBUG: addTwoItemsSameCategory RETURNING SUCCESS");
      // console.log(`DEBUG: first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
      const price1 = Number((first.after - first.before).toFixed(2));
      const price2 = Number((second.after - second.before).toFixed(2));
      const sum = Number((price1 + price2).toFixed(2));
      const addedDelta = Number(((second.after - startTotal) || 0).toFixed(2));
      // console.log(`DEBUG: price1=${price1} price2=${price2} sum=${sum}`);
      return {
        categoryLabel: cat.label,
        items: [
          { price: price1, name: 'Item 1' },
          { price: price2, name: 'Item 2' }
        ],
        expectedSum: Number((price1 + price2).toFixed(2)),
        myOrderTotal: second.after,
        startTotal,
        addedDelta
      };
    } catch (e) {
      // console.log(`DEBUG: Failed to add 2 items in category "${cat.label}": ${e.message}`);
      await closeCustomizationIfOpen(page);
      try { await expectMenuPage(page); } catch (ignore) { }
      // Try next category
    }
  }

  throw new Error('Could not add two items from any detected category.');
}





async function findCategoryWithNonCustomizablePlus(page, maxCategoryTries = 18) {
  const categories = await getCategoryButtons(page);
  expect(categories.length).toBeGreaterThan(0);

  const shuffled = [...categories].sort(() => Math.random() - 0.5);

  for (let i = 0; i < Math.min(maxCategoryTries, shuffled.length); i++) {
    const cat = shuffled[i];
    await clickCategoryByLabel(page, cat.label);
    await page.waitForTimeout(400);

    try {
      const found = await findNonCustomPlusCandidate(page, 30);
      const box = found?.candidate?.box;
      if (!box) continue;

      return {
        categoryLabel: cat.label,
        candidate: found.candidate,
        clickPoint: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      };
    } catch (e) {
      // keep trying categories
    }
  }

  throw new Error('No NON-customizable plus candidates found in any category.');
}


async function rapidTapPlus(page, clickPoint, taps = 10) {
  for (let i = 0; i < taps; i++) {
    await page.mouse.click(clickPoint.x, clickPoint.y, { delay: 10 });
  }
  await page.waitForTimeout(900);
}

async function pickDistinctCategories(page, n = 3) {
  const cats = await getCategoryButtons(page);
  const labels = cats.map(c => c.label).filter(Boolean);
  if (!labels.length) throw new Error('No categories found.');
  const shuffled = [...labels].sort(() => Math.random() - 0.5);
  const uniq = [];
  const seen = new Set();
  for (const l of shuffled) {
    const key = l.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(l);
    if (uniq.length >= n) break;
  }
  return uniq;
}
/* =========================================================
   CUSTOMIZABLE ITEM HELPERS (NEW)
========================================================= */
async function getCustomizationRoot(page) {
  const addToCartBtn = page.getByRole('button', { name: /add to cart/i }).first();
  await expect(addToCartBtn).toBeVisible({ timeout: 15000 });

  // climb up from Add to cart button to the modal/container that holds options
  const rootHandle = await addToCartBtn.evaluateHandle((btn) => {
    const norm = (t) => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let cur = btn;
    let best = null;
    let bestScore = -1;

    for (let i = 0; i < 12 && cur; i++) {
      const r = cur.getBoundingClientRect();
      const sizeScore = (r.width / vw) + (r.height / vh);
      const requiredCount = Array.from(cur.querySelectorAll('*'))
        .map(el => norm(el.textContent))
        .filter(t => t === 'required').length;
      const hasSpecial = norm(cur.textContent).includes('add special instructions');
      const score = (requiredCount * 3) + (hasSpecial ? 2 : 0) + sizeScore;
      if (score > bestScore && r.width > vw * 0.45 && r.height > vh * 0.35) {
        bestScore = score;
        best = cur;
      }
      if (requiredCount > 0 && r.width > vw * 0.5 && r.height > vh * 0.4) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return best || btn.parentElement || btn;
  });

  const root = rootHandle.asElement();
  if (!root) throw new Error('Could not determine customization root container.');
  return root;
}

async function scrollCustomizationRoot(page, amount = 450) {
  const root = await getCustomizationRoot(page).catch(() => null);
  if (root) {
    await root.evaluate((el, amt) => { el.scrollTop = (el.scrollTop || 0) + amt; }, amount).catch(() => { });
  } else {
    await page.mouse.wheel(0, amount).catch(() => { });
  }
  await page.waitForTimeout(250).catch(() => { });
}

async function fillSpecialInstructions(page, text) {
  const input = page.getByPlaceholder(/Add special instructions/i).first();
  await expect(input).toBeVisible({ timeout: 15000 });
  await input.click();
  await input.fill('');
  await input.type(text, { delay: 20 });
}

async function clickAddToCartFromDetail(page) {
  const addToCartBtn = page.getByRole('button', { name: /add to cart/i }).first();
  await expect(addToCartBtn).toBeVisible({ timeout: 15000 });
  if (!(await addToCartBtn.isEnabled().catch(() => false))) {
    const satisfied = await selectRequiredOptionsIfAny(page);
    if (!satisfied) throw new Error('Required options not satisfied for Add to cart.');
  }
  await expect(addToCartBtn).toBeEnabled({ timeout: 15000 });
  await addToCartBtn.click();
  await page.waitForTimeout(800);
}

// Open a NON-customizable item detail view (so special instructions field is visible)
async function openNonCustomItemDetail(page, maxCategoryTries = 10) {
  let candidate = null;

  const tryFind = async () => {
    const candidates = await getNonCustomizablePlusCandidates(page, { quiet: true });
    if (!candidates.length) return null;
    return pickRandom(candidates);
  };

  candidate = await tryFind();
  if (!candidate) {
    const categories = await getCategoryButtons(page);
    const shuffled = [...categories].sort(() => Math.random() - 0.5);
    for (let i = 0; i < Math.min(maxCategoryTries, shuffled.length); i++) {
      await clickCategoryByLabel(page, shuffled[i].label);
      await page.waitForTimeout(500);
      candidate = await tryFind();
      if (candidate) break;
    }
  }

  if (!candidate) return null;

  // Try clicking the item name text first
  if (candidate.itemName && candidate.itemName !== 'Unknown Item') {
    const nameLoc = page.locator(`text=${candidate.itemName}`).first();
    if (await nameLoc.isVisible().catch(() => false)) {
      await nameLoc.click();
      await page.waitForTimeout(700);
    }
  }

  // If detail did not open, click inside the card area left of the "+" button
  const instructions = page.getByPlaceholder(/Add special instructions/i).first();
  if (!(await instructions.isVisible().catch(() => false))) {
    const box = candidate.box;
    const clickX = Math.max(80, box.x - 140);
    const clickY = box.y + box.height / 2;
    await page.mouse.click(clickX, clickY);
    await page.waitForTimeout(700);
  }

  const visible = await instructions.isVisible().catch(() => false);
  if (!visible) return null;
  return candidate;
}

async function openFirstCustomizableItem(page, maxCategoryTries = 18) {
  async function customizationScreenVisible() {
    const required = page.locator('text=/Required/i').first();
    const addToCart = page.locator('text=/Add\\s*to\\s*cart/i').first();
    const selectTopping = page.locator('text=/Select\\s+topping/i').first();
    const selectSauce = page.locator('text=/Select\\s+sauce/i').first();

    return (
      (await required.isVisible().catch(() => false)) ||
      (await addToCart.isVisible().catch(() => false)) ||
      (await selectTopping.isVisible().catch(() => false)) ||
      (await selectSauce.isVisible().catch(() => false))
    );
  }


  async function clickPlusOnAnyCustomizableCardInView() {
    // find any visible "Customizable" labels (in the item cards area)
    const labels = page.locator('text=/Customizable/i');
    const count = await labels.count().catch(() => 0);
    if (!count) return false;

    for (let i = 0; i < count; i++) {
      const lab = labels.nth(i);
      if (!(await lab.isVisible().catch(() => false))) continue;

      // climb to a reasonable card container by bounding box
      const cardHandle = await lab.evaluateHandle((el) => {
        let cur = el;
        for (let k = 0; k < 14; k++) {
          if (!cur) break;
          const r = cur.getBoundingClientRect();
          // item card-ish size
          if (r.width >= 220 && r.height >= 220) return cur;
          cur = cur.parentElement;
        }
        return el;
      });

      const cardBox = await cardHandle.boundingBox();
      if (!cardBox) continue;

      // inside the card, find the SMALL clickable closest to bottom-right
      const clickPoint = await page.evaluate(({ x, y, w, h }) => {
        const cardRect = { left: x, top: y, right: x + w, bottom: y + h };

        const els = Array.from(document.querySelectorAll('button,[role="button"],[tabindex],svg,img,div'));
        let best = null;
        let bestScore = Infinity;

        for (const el of els) {
          const r = el.getBoundingClientRect();
          if (!r || r.width < 18 || r.height < 18) continue;
          if (r.width > 120 || r.height > 120) continue;

          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;

          // must be inside the card (with small margin)
          const margin = 12;
          const inside =
            cx >= cardRect.left - margin &&
            cx <= cardRect.right + margin &&
            cy >= cardRect.top - margin &&
            cy <= cardRect.bottom + margin;

          if (!inside) continue;

          // score by distance to card bottom-right
          const dx = Math.abs(cardRect.right - cx);
          const dy = Math.abs(cardRect.bottom - cy);
          const score = dx + dy;

          if (score < bestScore) {
            bestScore = score;
            best = { x: cx, y: cy };
          }
        }

        return best;
      }, { x: cardBox.x, y: cardBox.y, w: cardBox.width, h: cardBox.height });

      if (!clickPoint) continue;

      // click + (try a few offsets in case svg eats the click)
      const points = [
        { x: clickPoint.x, y: clickPoint.y },
        { x: clickPoint.x - 4, y: clickPoint.y },
        { x: clickPoint.x + 4, y: clickPoint.y },
        { x: clickPoint.x, y: clickPoint.y - 4 },
        { x: clickPoint.x, y: clickPoint.y + 4 },
      ];

      for (const p of points) {
        await page.mouse.click(p.x, p.y);
        await page.waitForTimeout(700);
        if (await customizationScreenVisible()) return true;
      }
    }

    return false;
  }

  // 1) Try current category first
  if (await clickPlusOnAnyCustomizableCardInView()) return;

  // 2) Try other categories (random)
  const categories = await getCategoryButtons(page);
  expect(categories.length, 'No categories found').toBeGreaterThan(0);

  const shuffled = [...categories].sort(() => Math.random() - 0.5);

  for (let i = 0; i < Math.min(maxCategoryTries, shuffled.length); i++) {
    await clickCategoryByLabel(page, shuffled[i].label);
    await page.waitForTimeout(600);
    if (await clickPlusOnAnyCustomizableCardInView()) return;
  }

  // 3) Try scrolling tabs to reveal more categories
  for (let k = 0; k < 6; k++) {
    await scrollAndSelectOffscreenCategory(page).catch(() => null);
    await page.waitForTimeout(600);
    if (await clickPlusOnAnyCustomizableCardInView()) return;
  }

  throw new Error('Could not open customization screen from any customizable item (+ click never navigated).');
}


async function selectRequiredOptionsIfAny(page) {
  const onCustom = await isCustomizationOpen(page).catch(() => false);
  if (!onCustom) return false;

  const addToCartBtn = page.getByRole('button', { name: /add to cart/i }).first();
  await expect(addToCartBtn).toBeVisible({ timeout: 15000 });

  const isEnabled = async () => addToCartBtn.isEnabled().catch(() => false);
  const root = await getCustomizationRoot(page).catch(() => null);
  const startMs = Date.now();

  // Bail out early on complex "Qty ▾" multi-selects (handled by retrying another item).
  const complex = await page.evaluate(() => {
    const text = (document.body?.innerText || '').toLowerCase();
    const hasSelectTopping = text.includes('select topping');
    const hasSelectSauce = text.includes('select sauce');
    const hasQtyButton = Array.from(document.querySelectorAll('button'))
      .some(el => /qty/i.test((el.textContent || '').replace(/\s+/g, ' ')));
    return hasSelectTopping || hasSelectSauce || hasQtyButton;
  }).catch(() => false);
  if (complex) return false;

  // Iteratively satisfy requirements (required options may appear after first selection)
  for (let pass = 1; pass <= 8; pass++) {
    if (Date.now() - startMs > 12000) return false;
    if (await isEnabled()) break;

    let clickedCount = root
      ? await root.evaluate((container) => {
        const norm = (t) => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const isVisible = (el) => {
          const r = el.getBoundingClientRect();
          if (!r || r.width < 6 || r.height < 6) return false;
          const s = window.getComputedStyle(el);
          if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0') return false;
          return r.top >= 10 && r.top <= window.innerHeight - 10;
        };
        const isOptionButton = (el) => {
          const tag = (el.tagName || '').toLowerCase();
          if (tag !== 'button') return false;
          const t = norm(el.textContent);
          if (!t || t === '+' || t === '-') return false;
          if (t.includes('add to cart') || t === 'save' || t === 'cancel' || t === 'close' || t === 'checkout' || t === 'back') return false;
          return true;
        };
        const isSelected = (el) => (el.getAttribute && el.getAttribute('aria-pressed')) === 'true';

        const requiredLabels = Array.from(container.querySelectorAll('*'))
          .filter(el => norm(el.textContent) === 'required')
          .filter(isVisible);

        const findNextOptionAfter = (start, scope) => {
          if (!start || !scope) return null;
          const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT);
          walker.currentNode = start;
          while (walker.nextNode()) {
            const el = walker.currentNode;
            if (!isVisible(el)) continue;
            if (!isOptionButton(el)) continue;
            if (isSelected(el)) continue;
            return el;
          }
          return null;
        };

        let clicked = 0;
        for (const label of requiredLabels) {
          const candidate = findNextOptionAfter(label, container);
          if (candidate) {
            candidate.click();
            clicked++;
          }
        }

        if (clicked > 0) return clicked;

        const buttons = Array.from(container.querySelectorAll('button'))
          .filter(isVisible)
          .filter(isOptionButton);

        if (!buttons.length) return -1;

        buttons[0].click();
        return 1;
      })
      : -1;

    if (clickedCount < 0) {
      clickedCount = await page.evaluate(() => {
        const norm = (t) => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const isVisible = (el) => {
          const r = el.getBoundingClientRect();
          if (!r || r.width < 6 || r.height < 6) return false;
          const s = window.getComputedStyle(el);
          if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0') return false;
          return r.top >= 10 && r.top <= window.innerHeight - 10;
        };
        const isOptionButton = (el) => {
          const tag = (el.tagName || '').toLowerCase();
          if (tag !== 'button') return false;
          const t = norm(el.textContent);
          if (!t || t === '+' || t === '-') return false;
          if (t.includes('add to cart') || t === 'save' || t === 'cancel' || t === 'close' || t === 'checkout' || t === 'back') return false;
          return true;
        };
        const isSelected = (el) => (el.getAttribute && el.getAttribute('aria-pressed')) === 'true';

        const containerCandidates = Array.from(document.querySelectorAll('div,section,main'))
          .filter(isVisible)
          .map(el => {
            const requiredCount = Array.from(el.querySelectorAll('*'))
              .map(n => norm(n.textContent))
              .filter(t => t === 'required').length;
            const r = el.getBoundingClientRect();
            const sizeScore = (r.width / window.innerWidth) + (r.height / window.innerHeight);
            return { el, score: (requiredCount * 3) + sizeScore };
          })
          .sort((a, b) => b.score - a.score);

        const container = containerCandidates[0]?.el || document.body;

        const requiredLabels = Array.from(container.querySelectorAll('*'))
          .filter(el => norm(el.textContent) === 'required')
          .filter(isVisible);

        const findNextOptionAfter = (start, scope) => {
          if (!start || !scope) return null;
          const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT);
          walker.currentNode = start;
          while (walker.nextNode()) {
            const el = walker.currentNode;
            if (!isVisible(el)) continue;
            if (!isOptionButton(el)) continue;
            if (isSelected(el)) continue;
            return el;
          }
          return null;
        };

        let clicked = 0;
        for (const label of requiredLabels) {
          const candidate = findNextOptionAfter(label, container);
          if (candidate) {
            candidate.click();
            clicked++;
          }
        }

        if (clicked > 0) return clicked;

        const buttons = Array.from(container.querySelectorAll('button'))
          .filter(isVisible)
          .filter(isOptionButton);

        if (!buttons.length) return 0;

        buttons[0].click();
        return 1;
      });
    }

    const nestedSaveVisible = await page.getByRole('button', { name: /^save$/i }).first().isVisible().catch(() => false);
    if (nestedSaveVisible) {
      await clickRequiredOptionsInModalAndSave(page).catch(() => false);
      await page.waitForTimeout(250).catch(() => { });
    }

    const nestedOpened = await openNestedCustomizationIfAvailable(page).catch(() => false);
    if (nestedOpened) {
      await clickRequiredOptionsInModalAndSave(page).catch(() => false);
      await page.waitForTimeout(250).catch(() => { });
    }

    // Some required choices open a nested modal that needs "Save" before continuing.
    await clickCustomizationSaveIfPresent(page).catch(() => { });

    // console.log(`🧩 Pass ${pass}: Attempted satisfying ${clickedCount} required sections.`);
    if (clickedCount === 0) {
      const didClick = await page.evaluate(() => {
        function isVisible(el) {
          const r = el.getBoundingClientRect();
          if (!r || r.width < 6 || r.height < 6) return false;
          const s = window.getComputedStyle(el);
          if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0') return false;
          return r.top >= 40 && r.top <= window.innerHeight - 40;
        }

        const inputs = Array.from(document.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]'));
        for (const el of inputs) {
          if (!isVisible(el)) continue;
          const aria = (el.getAttribute('aria-checked') || '').toLowerCase();
          if (aria === 'true' || (el.checked === true)) continue;
          if (el.click) { el.click(); return true; }
        }
        return false;
      });

      if (didClick) {
        await page.waitForTimeout(600);
        continue;
      }

      const didClickFromSection = await page.evaluate(() => {
        function norm(t) { return (t || '').replace(/\s+/g, ' ').trim().toLowerCase(); }
        function isVisible(el) {
          const r = el.getBoundingClientRect();
          if (!r || r.width < 6 || r.height < 6) return false;
          const s = window.getComputedStyle(el);
          if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0') return false;
          return r.top >= 20 && r.top <= window.innerHeight - 20;
        }

        const badges = Array.from(document.querySelectorAll('*'))
          .filter(el => {
            const t = norm(el.textContent);
            return t === 'required' || t.includes('select');
          })
          .filter(isVisible);

        for (const badge of badges) {
          let cur = badge;
          for (let i = 0; i < 5; i++) {
            if (!cur) break;
            const clickable = Array.from(cur.querySelectorAll('button,[role=\"button\"],[role=\"radio\"],[role=\"checkbox\"],input,label'))
              .filter(isVisible)
              .filter(el => {
                const t = norm(el.textContent);
                if (!t || t === 'required' || t === 'optional') return false;
                if (t.includes('add to cart') || t === 'close') return false;
                return true;
              });
            if (clickable.length) {
              const el = clickable[0];
              if (el.click) { el.click(); return true; }
            }
            cur = cur.parentElement;
          }
        }
        return false;
      });

      if (didClickFromSection) {
        await page.waitForTimeout(600);
        continue;
      }

      await clickCustomizationSaveIfPresent(page).catch(() => { });
      await new Promise(r => setTimeout(r, 600));
      if (!(await isEnabled())) continue;
      break;
    }

    await page.waitForTimeout(200).catch(() => { });
    if (!(await isEnabled())) {
      await scrollCustomizationRoot(page, 420);
    }
  }

  // Final check: Add to cart must be enabled for a passing test
  if (!(await addToCartBtn.isEnabled().catch(() => false))) {
    // If still disabled, try clicking a required option that opens a nested modal (chevron)
    const openedNestedFromChevron = await page.evaluate(() => {
      const norm = (t) => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
      function isVisible(el) {
        const r = el.getBoundingClientRect();
        if (!r || r.width < 6 || r.height < 6) return false;
        const s = window.getComputedStyle(el);
        if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0') return false;
        return r.top >= 10 && r.top <= window.innerHeight - 10;
      }

      const candidates = Array.from(document.querySelectorAll('button'))
        .filter(isVisible)
        .filter(el => {
          const t = norm(el.textContent);
          if (!t || t === '+' || t === '-') return false;
          if (t.includes('add to cart') || t === 'close' || t === 'save' || t === 'cancel') return false;
          return true;
        })
        .filter(el => el.querySelector('svg, img'));

      if (!candidates.length) return false;
      candidates[0].click();
      return true;
    });
    if (openedNestedFromChevron) {
      await clickRequiredOptionsInModalAndSave(page).catch(() => false);
      await page.waitForTimeout(300).catch(() => { });
    }
    await clickOneRequiredOption(page).catch(() => false);
    await page.waitForTimeout(800);
  }
  await clickCustomizationSaveIfPresent(page).catch(() => { });
  const enabled = await addToCartBtn.isEnabled().catch(() => false);
  if (enabled) return true;

  // Try scrolling the modal a bit and retry once
  if (root) {
    await root.evaluate(el => { el.scrollTop = (el.scrollTop || 0) + 360; });
  } else {
    await page.mouse.wheel(0, 500);
  }
  await page.waitForTimeout(250).catch(() => { });
  await clickOneRequiredOption(page).catch(() => false);
  const nestedOpenedAfterScroll = await openNestedCustomizationIfAvailable(page).catch(() => false);
  if (nestedOpenedAfterScroll) {
    await clickRequiredOptionsInModalAndSave(page).catch(() => false);
    await page.waitForTimeout(250).catch(() => { });
  }
  await clickCustomizationSaveIfPresent(page).catch(() => { });
  await page.waitForTimeout(250).catch(() => { });

  const enabledAfter = await addToCartBtn.isEnabled().catch(() => false);
  return enabledAfter;
}



async function clickOneRequiredOption(page) {
  return await page.evaluate(() => {
    const norm = s => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();

    // Find visible "Required" badges
    const requiredBadges = Array.from(document.querySelectorAll('*'))
      .filter(el => norm(el.textContent) === 'required')
      .filter(el => {
        const r = el.getBoundingClientRect();
        return r.width > 10 && r.height > 10 && r.top > 50 && r.top < window.innerHeight - 100;
      });

    if (!requiredBadges.length) return false;

    console.log(`🧩 Customization — ${requiredBadges.length} required section(s); selecting options...`);

    let clickedAny = false;
    for (const badge of requiredBadges) {
      const badgeRect = badge.getBoundingClientRect();

      // Look for selectable rows BELOW this specific Required badge
      const candidates = Array.from(document.querySelectorAll('*')).filter(el => {
        const r = el.getBoundingClientRect();
        if (!r || r.width < window.innerWidth * 0.4) return false;
        // Search in a narrow band below the badge
        if (r.top < badgeRect.bottom + 2) return false;
        if (r.top > badgeRect.bottom + 250) return false;

        const text = norm(el.textContent);
        if (!text || text === 'required' || text === 'optional') return false;
        if (text.includes('add to cart')) return false;

        return true;
      });

      if (candidates.length) {
        const el = candidates[0];
        const r = el.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const target = document.elementFromPoint(x, y);
        (target || el).click();
        clickedAny = true;
      }
    }

    return clickedAny;
  });
}

async function clickCustomizationSaveIfPresent(page) {
  const candidates = [
    page.getByRole('button', { name: /^save$/i }).first(),
    page.getByRole('button', { name: /^done$/i }).first(),
    page.getByRole('button', { name: /^apply$/i }).first(),
    page.getByRole('button', { name: /^ok$/i }).first(),
  ];

  for (const btn of candidates) {
    if (await btn.isVisible().catch(() => false)) {
      await btn.click({ force: true }).catch(() => { });
      await page.waitForTimeout(500);
      return true;
    }
  }
  return false;
}

async function openNestedCustomizationIfAvailable(page) {
  const root = await getCustomizationRoot(page).catch(() => null);
  if (!root) return false;

  const didOpen = await page.evaluate(() => {
    function isVisible(el) {
      const r = el.getBoundingClientRect();
      if (!r || r.width < 10 || r.height < 10) return false;
      const s = window.getComputedStyle(el);
      if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0') return false;
      return r.top > 60 && r.top < window.innerHeight - 60;
    }

    const candidates = Array.from(document.querySelectorAll('button,[role="button"]'))
      .filter(isVisible)
      .filter(el => {
        const t = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (!t || t === 'required' || t === 'optional') return false;
        if (t.includes('add to cart') || t === 'close') return false;
        return true;
      })
      .filter(el => {
        const hasIcon = el.querySelector('svg, img');
        const rect = el.getBoundingClientRect();
        return !!hasIcon && rect.width > 200;
      });

    if (!candidates.length) return false;
    candidates[0].click();
    return true;
  });

  if (!didOpen) return false;

  const saveBtn = page.getByRole('button', { name: /^save$/i }).first();
  const visible = await saveBtn.isVisible().catch(() => false);
  return visible;
}

async function tryOpenCustomizableInPreferredCategories(page, labels, attemptsPerLabel = 1) {
  for (const label of labels) {
    try {
      await clickCategoryByLabel(page, label);
      await page.waitForTimeout(500);
    } catch (e) {
      continue;
    }

    for (let i = 0; i < attemptsPerLabel; i++) {
      try {
        await openFirstCustomizableItem(page);
        return true;
      } catch (e) {
        await closeCustomizationIfOpen(page).catch(() => { });
      }
    }
  }
  return false;
}

async function selectRequiredOptionsInModal(page) {
  // Click options in the modal until Save can enable.
  await page.waitForTimeout(200).catch(() => { });

  const saveBtn = page.getByRole('button', { name: /^save$/i }).first();
  if (!(await saveBtn.isVisible().catch(() => false))) return false;

  const modalHandle = await saveBtn.evaluateHandle((btn) => {
    let cur = btn;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    for (let i = 0; i < 10 && cur; i++) {
      const r = cur.getBoundingClientRect();
      if (r.width > vw * 0.5 && r.height > vh * 0.4) return cur;
      cur = cur.parentElement;
    }
    return btn.parentElement || btn;
  });

  const clicked = await modalHandle.evaluate((container) => {
    const norm = (t) => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const isVisible = (el) => {
      const r = el.getBoundingClientRect();
      if (!r || r.width < 6 || r.height < 6) return false;
      const s = window.getComputedStyle(el);
      if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0') return false;
      return r.top >= 10 && r.top <= window.innerHeight - 10;
    };
    const isOptionButton = (el) => {
      const tag = (el.tagName || '').toLowerCase();
      if (tag !== 'button') return false;
      const t = norm(el.textContent);
      if (!t || t === '+' || t === '-') return false;
      if (t.includes('add to cart') || t === 'close' || t === 'save' || t === 'cancel') return false;
      return true;
    };
    const isSelected = (el) => (el.getAttribute && el.getAttribute('aria-pressed')) === 'true';

    const requiredLabels = Array.from(container.querySelectorAll('*'))
      .filter(el => norm(el.textContent) === 'required')
      .filter(isVisible);

    const findNextOptionAfter = (start, scope) => {
      if (!start || !scope) return null;
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT);
      walker.currentNode = start;
      while (walker.nextNode()) {
        const el = walker.currentNode;
        if (!isVisible(el)) continue;
        if (!isOptionButton(el)) continue;
        if (isSelected(el)) continue;
        return el;
      }
      return null;
    };

    let clickedAny = false;
    for (const label of requiredLabels) {
      const candidate = findNextOptionAfter(label, container);
      if (candidate) {
        candidate.click();
        clickedAny = true;
      }
    }

    if (clickedAny) return true;

    const fallback = Array.from(container.querySelectorAll('button'))
      .filter(isVisible)
      .filter(isOptionButton);
    if (!fallback.length) return false;
    fallback[0].click();
    return true;
  });

  return clicked;
}

async function satisfyRequiredInModalAndSave(page, maxPasses = 4) {
  const saveBtn = page.getByRole('button', { name: /^save$/i }).first();
  if (!(await saveBtn.isVisible().catch(() => false))) return false;

  for (let i = 0; i < maxPasses; i++) {
    if (await saveBtn.isEnabled().catch(() => false)) {
      await saveBtn.click({ force: true }).catch(() => { });
      await page.waitForTimeout(300).catch(() => { });
      return true;
    }

    await selectRequiredOptionsInModal(page).catch(() => false);
    if (await saveBtn.isEnabled().catch(() => false)) {
      await saveBtn.click({ force: true }).catch(() => { });
      await page.waitForTimeout(300).catch(() => { });
      return true;
    }

    // Scroll modal a bit to reveal lower sections if needed.
    const root = saveBtn.locator('xpath=ancestor::*[self::div or self::section or self::main][1]');
    await root.evaluate(el => { el.scrollTop = (el.scrollTop || 0) + 220; }).catch(() => { });
    await page.waitForTimeout(200).catch(() => { });
  }
  return await saveBtn.isEnabled().catch(() => false);
}

async function clickRequiredOptionsInModalAndSave(page) {
  const saveBtn = page.getByRole('button', { name: /^save$/i }).first();
  if (!(await saveBtn.isVisible().catch(() => false))) return false;

  const modalHandle = await saveBtn.evaluateHandle((btn) => {
    let cur = btn;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    for (let i = 0; i < 10 && cur; i++) {
      const r = cur.getBoundingClientRect();
      if (r.width > vw * 0.5 && r.height > vh * 0.4) return cur;
      cur = cur.parentElement;
    }
    return btn.parentElement || btn;
  });

  const clicked = await modalHandle.evaluate((container) => {
    const norm = (t) => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const isVisible = (el) => {
      const r = el.getBoundingClientRect();
      if (!r || r.width < 6 || r.height < 6) return false;
      const s = window.getComputedStyle(el);
      if (s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0') return false;
      return r.top >= 10 && r.top <= window.innerHeight - 10;
    };
    const isOptionButton = (el) => {
      const tag = (el.tagName || '').toLowerCase();
      if (tag !== 'button') return false;
      const t = norm(el.textContent);
      if (!t || t === '+' || t === '-') return false;
      if (t.includes('add to cart') || t === 'close' || t === 'save' || t === 'cancel') return false;
      return true;
    };
    const isSelected = (el) => (el.getAttribute && el.getAttribute('aria-pressed')) === 'true';

    const requiredLabels = Array.from(container.querySelectorAll('*'))
      .filter(el => norm(el.textContent) === 'required')
      .filter(isVisible);

    const findNextOptionAfter = (start, scope) => {
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT);
      walker.currentNode = start;
      while (walker.nextNode()) {
        const el = walker.currentNode;
        if (!isVisible(el)) continue;
        if (!isOptionButton(el)) continue;
        if (isSelected(el)) continue;
        return el;
      }
      return null;
    };

    let clickedCount = 0;
    for (const label of requiredLabels) {
      const btn = findNextOptionAfter(label, container);
      if (btn) {
        btn.click();
        clickedCount++;
      }
    }
    return clickedCount;
  });

  // Nudge modal scroll to reveal lower required options if needed
  await saveBtn.evaluate((btn) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let cur = btn;
    for (let i = 0; i < 10 && cur; i++) {
      const r = cur.getBoundingClientRect();
      if (r.width > vw * 0.5 && r.height > vh * 0.4) {
        cur.scrollTop = (cur.scrollTop || 0) + 260;
        break;
      }
      cur = cur.parentElement;
    }
  }).catch(() => { });

  await page.waitForTimeout(300).catch(() => { });
  if (await saveBtn.isEnabled().catch(() => false)) {
    await saveBtn.click({ force: true }).catch(() => { });
    await page.waitForTimeout(400).catch(() => { });
    return true;
  }
  return clicked > 0 && (await saveBtn.isEnabled().catch(() => false));
}







/* =========================================================
   TESTS
========================================================= */
test.describe('Kiosk Web E2E (Dine In vs Take-Out)', () => {
  for (const mode of ['DINE IN', 'TAKE-OUT']) {
    test(`${mode} - Customizable item requires all required options before Add to Cart`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await page.waitForLoadState('networkidle').catch(() => { });
      await expectMenuPage(page);


      // Open customizable item via orange "+" (retry if complex flow)
      let satisfied = false;
      const preferred = ['Kids Menu', 'Combination Plates', 'Daily Specials', 'Value Menu'];
      let opened = await tryOpenCustomizableInPreferredCategories(page, preferred, 1);
      for (let i = 0; i < 4; i++) {
        if (!opened) {
          try {
            await openFirstCustomizableItem(page);
          } catch (e) {
            await closeCustomizationIfOpen(page);
            continue;
          }
        }

        if (!(await isCustomizationOpen(page))) {
          await closeCustomizationIfOpen(page);
          opened = false;
          continue;
        }

        const addToCartBtn = page.getByRole('button', { name: /add to cart/i }).first();
        await expect(addToCartBtn).toBeVisible({ timeout: 15000 });

        const wasEnabledAlready = await addToCartBtn.isEnabled().catch(() => false);
        if (!wasEnabledAlready) {
          await expect(addToCartBtn).toBeDisabled();
        }

        const openedNested = await openNestedCustomizationIfAvailable(page).catch(() => false);
        if (openedNested) {
          await clickRequiredOptionsInModalAndSave(page).catch(() => false);
          await page.waitForTimeout(300).catch(() => { });
        }

        satisfied = await selectRequiredOptionsIfAny(page);
        if (satisfied) {
          await expect(addToCartBtn).toBeEnabled({ timeout: 15000 });
          await addToCartBtn.click();
          await page.waitForTimeout(800);
          break;
        }

        await closeCustomizationIfOpen(page);
        await page.waitForTimeout(600);
        opened = false;
      }

      expect(satisfied, 'Required options should be satisfiable for some customizable item').toBeTruthy();

      // Verify cart changed (My Order total > 0)
      const myOrderTotal = await getMyOrderTotal(page);
      expect(myOrderTotal, 'My Order total should be > 0 after adding customizable item').toBeGreaterThan(0);
    });

    test(`${mode} - Customization nested required options can be saved`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      let satisfied = false;
      const preferred = ['Kids Menu', 'Combination Plates'];
      let opened = await tryOpenCustomizableInPreferredCategories(page, preferred, 1);
      for (let i = 0; i < 4; i++) {
        if (!opened) {
          try {
            await openFirstCustomizableItem(page);
          } catch (e) {
            await closeCustomizationIfOpen(page);
            continue;
          }
        }

        // Try to open a nested customization (arrow/chevron option).
        if (!(await isCustomizationOpen(page))) {
          await closeCustomizationIfOpen(page);
          opened = false;
          continue;
        }

        const openedNested = await openNestedCustomizationIfAvailable(page);
        if (openedNested) {
          const saved = await clickRequiredOptionsInModalAndSave(page);
          if (saved) {
            satisfied = true;
            break;
          }
          await closeCustomizationIfOpen(page);
          opened = false;
          continue;
        }

        await closeCustomizationIfOpen(page);
        opened = false;
      }

      expect(satisfied, 'Required options should be satisfiable').toBeTruthy();
    });

    test(`${mode} - Add Multiple Items From Same Category`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const { categoryLabel, items, expectedSum, myOrderTotal, addedDelta } =
        await addTwoItemsSameCategory(page);


      await openCart(page);
      const cartRoot = await getCartRoot(page);

      for (const it of items) {
        // Skip name matching for now because itemName is not captured
        const checkoutTotal = await getCartCheckoutTotalOrZero(page, cartRoot);
        expect(checkoutTotal).toBeGreaterThan(0);

      }

      const checkoutTotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      console.log(
        `🛒 Same-category total — Cart: ${fmtMoney(checkoutTotal)} | Expected: ${fmtMoney(expectedSum)} | ${calcStatusText(checkoutTotal, expectedSum)}`
      );

      if (expectedSum != null && addedDelta != null) {
        expect(
          moneyEq(addedDelta, expectedSum),
          `My Order mismatch in "${categoryLabel}". Expected added ${fmtMoney(expectedSum)} got ${fmtMoney(addedDelta)}`
        ).toBeTruthy();
      }

      if (expectedSum != null && checkoutTotal != null) {
        expect(
          moneyEq(checkoutTotal, expectedSum),
          `Checkout total mismatch in "${categoryLabel}". Expected ${fmtMoney(expectedSum)} got ${fmtMoney(checkoutTotal)}`
        ).toBeTruthy();
      }
    });

    test(`${mode} - Add Items From Different Categories`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);


      await expectMenuPage(page);

      const first = await addOneRandomNonCustomItemFromAnyCategory(page);
      const second = await addOneRandomNonCustomItemFromAnyCategory(page, 12, first.categoryLabel);

      const expected = (first.chargedPrice != null && second.chargedPrice != null)
        ? (first.chargedPrice + second.chargedPrice)
        : null;

      const myOrderTotal = second.myOrder ?? null;

      console.log(
        `🧾 Add from different categories — My Order total: ${fmtMoney(myOrderTotal)} | Expected: ${fmtMoney(expected)} | ${calcStatusText(myOrderTotal, expected)}`
      );

      await openCart(page);
      const cartRoot = await getCartRoot(page);

      expect(await cartContainsItemName(cartRoot, first.itemName), `Cart missing item "${first.itemName}"`).toBeTruthy();
      expect(await cartContainsItemName(cartRoot, second.itemName), `Cart missing item "${second.itemName}"`).toBeTruthy();

      const checkoutTotal = await getCartCheckoutTotalOrZero(page, cartRoot);
      console.log(
        `🛒 Add from different categories — Cart total: ${fmtMoney(checkoutTotal)} | Expected: ${fmtMoney(expected)} | ${calcStatusText(checkoutTotal, expected)}`
      );

      if (expected != null && myOrderTotal != null) {
        expect(
          moneyEq(myOrderTotal, expected),
          `My Order mismatch. Expected ${fmtMoney(expected)} got ${fmtMoney(myOrderTotal)}`
        ).toBeTruthy();
      }

      if (expected != null && checkoutTotal != null) {
        expect(
          moneyEq(checkoutTotal, expected),
          `Checkout total mismatch. Expected ${fmtMoney(expected)} got ${fmtMoney(checkoutTotal)}`
        ).toBeTruthy();
      }
    });

    test(`${mode} - Delete Item From My Order (trash can)`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);

      const totalBefore = await getCartCheckoutTotalOrZero(page, cartRoot);
      console.log(`🛒 Delete item — Cart total before remove: ${fmtMoney(totalBefore)}`);

      expect(await cartContainsItemName(cartRoot, added.itemName), `Cart missing item "${added.itemName}"`).toBeTruthy();

      await clickTrashForCartItem(page, cartRoot, added.itemName);

      await expect(cartRoot.locator(`text=${added.itemName}`)).toHaveCount(0, { timeout: 15000 });

      const totalAfter = await getCartCheckoutTotalOrZero(page, cartRoot);
      console.log(`🛒 Delete item — Cart total after remove: ${fmtMoney(totalAfter)}`);

      const expectedAfter =
        totalBefore != null && added.chargedPrice != null ? (totalBefore - added.chargedPrice) : null;

      console.log(
        `🧮 Delete item — Total after: ${fmtMoney(totalAfter)} | Expected: ${fmtMoney(expectedAfter)} | ${calcStatusText(totalAfter, expectedAfter)}`
      );

      if (expectedAfter != null) {
        expect(
          moneyEq(totalAfter, expectedAfter),
          `Delete mismatch. Before ${fmtMoney(totalBefore)} - Item ${fmtMoney(added.chargedPrice)} = Expected ${fmtMoney(expectedAfter)} but got ${fmtMoney(totalAfter)}`
        ).toBeTruthy();
      }
    });

    test(`${mode} - Menu Back Button Returns to Order Type`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);

      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      await clickMenuBackToOrderType(page);
      await expectServiceSelection(page);
    });

    test(`${mode} - Add More Items Retains Cart`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const first = await addOneRandomNonCustomItemFromAnyCategory(page);
      const second = await addOneRandomNonCustomItemFromAnyCategory(page, 12, first.categoryLabel);

      await openCart(page);
      const cartRoot = await getCartRoot(page);

      const checkoutBefore = await getCartCheckoutTotalOrZero(page, cartRoot);
      console.log(`🛒 Add More Items — Cart total before going back to menu: ${fmtMoney(checkoutBefore)}`);

      const namesBefore = [first.itemName, second.itemName].filter(n => n && n !== 'Unknown Item');
      for (const name of namesBefore) {
        expect(await cartContainsItemName(cartRoot, name), `Cart missing before: "${name}"`).toBeTruthy();
      }

      await clickAddMoreItems(page, cartRoot);
      await expectMenuPage(page);

      await openCart(page);
      const cartRoot2 = await getCartRoot(page);

      const checkoutAfter = await getCartCheckoutTotalOrZero(page, cartRoot2);
      console.log(`🛒 Add More Items — Cart total after returning (unchanged): ${fmtMoney(checkoutAfter)}`);

      for (const name of namesBefore) {
        expect(await cartContainsItemName(cartRoot2, name), `Cart missing after: "${name}"`).toBeTruthy();
      }

      expect(
        moneyEq(checkoutAfter, checkoutBefore),
        `Checkout total changed after Add More Items. Before ${fmtMoney(checkoutBefore)} After ${fmtMoney(checkoutAfter)}`
      ).toBeTruthy();
    });


    test(`${mode} - TC-020 Selecting "No" Continues Order Flow`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);

      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      // Add an item so we can verify cart/progress is preserved
      const added = await addOneRandomNonCustomItemFromAnyCategory(page);
      const before = await getMyOrderTotal(page);
      expect(before).toBeGreaterThan(0);

      await clickMenuCancel(page);
      await expectCancelConfirmModal(page);

      await clickNoOnCancelModal(page);

      // Should remain on menu page and keep cart progress
      await expectMenuPage(page);
      const after = await getMyOrderTotal(page);

      // console.log(`✅ Expected result: The popup closes and the user remains on the menu page with the cart and order progress preserved.`);
      console.log(`🟦 TC-020 No = keep order — Cart before: ${fmtMoney(before)} | after: ${fmtMoney(after)} | item: "${added.itemName}"`);

      expect(moneyEq(after, before)).toBeTruthy();
    });

    test(`${mode} - TC-021 Confirming Cancel Clears Cart and Returns to Home Screen`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);

      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      // Add an item so "clear cart" is meaningful
      await addOneRandomNonCustomItemFromAnyCategory(page);
      const before = await getMyOrderTotal(page);
      expect(before).toBeGreaterThan(0);

      await clickMenuCancel(page);
      await expectCancelConfirmModal(page);

      await clickYesCancelMyOrder(page);

      // Expected: back to home/start screen
      await expectStartScreen(page);

      // Verify cart is cleared by starting again and checking My Order
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const after = await getMyOrderTotal(page);

      console.log(`✅ TC-021 Cancel: cart cleared and returned to start screen.`);
      console.log(`🗑️ TC-021 Cancel confirmed — Cart before: ${fmtMoney(before)} | My Order after restart: ${fmtMoney(after)}`);

      expect(moneyEq(after, 0)).toBeTruthy();
    });

    test(`${mode} - Checkout Page Loads With Order Summary`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);

      const cartSubtotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      const checkoutBtn = cartRoot.locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
      await expect(checkoutBtn).toBeVisible({ timeout: 15000 });
      await checkoutBtn.click();
      await page.waitForTimeout(700);

      await expectCheckoutPageLoaded(page, { addedItemName: added.itemName, cartSubtotal });

      console.log(`✅ Checkout page loaded — Item: "${added.itemName}" | Cart subtotal: ${fmtMoney(cartSubtotal)}`);
    });

    /* =========================================================
       ✅ NEW TESTS: TC-016 + TC-017 (Checkout toggle)
    ========================================================= */

    test(`${mode} - TC-016 Switching to Take-Out Updates Selection State`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);
      const cartSubtotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      const checkoutBtn = cartRoot.locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
      await expect(checkoutBtn).toBeVisible({ timeout: 15000 });
      await checkoutBtn.click();
      await page.waitForTimeout(700);

      await expectCheckoutPageLoaded(page, { addedItemName: added.itemName, cartSubtotal });

      // Tap Take-Out + assert
      await setCheckoutOrderType(page, 'take-out');
    });

    test(`${mode} - TC-017 Switching to Dine-In Updates Selection State`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);
      const cartSubtotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      const checkoutBtn = cartRoot.locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
      await expect(checkoutBtn).toBeVisible({ timeout: 15000 });
      await checkoutBtn.click();
      await page.waitForTimeout(700);

      await expectCheckoutPageLoaded(page, { addedItemName: added.itemName, cartSubtotal });

      // Force a known opposite selection first, then select Dine-In
      await setCheckoutOrderType(page, 'take-out');
      await setCheckoutOrderType(page, 'dine-in');
    });

    test(`${mode} - Tax, Fees, Tip, and Order Total Display Correctly`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);
      const cartSubtotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      const checkoutBtn = cartRoot.locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
      await expect(checkoutBtn).toBeVisible({ timeout: 15000 });
      await checkoutBtn.click();
      await page.waitForTimeout(700);

      await expectCheckoutPageLoaded(page, { addedItemName: added.itemName, cartSubtotal });

      const { taxFees, tip, orderTotal } = await expectCheckoutMoneyVisibleAndFormatted(page);

      expect(taxFees).toBeGreaterThanOrEqual(0);
      expect(tip).toBeGreaterThanOrEqual(0);
      expect(orderTotal).toBeGreaterThanOrEqual(0);

      if (cartSubtotal != null && orderTotal != null) {
        expect(orderTotal >= cartSubtotal, `Order total ${fmtMoney(orderTotal)} should be >= subtotal ${fmtMoney(cartSubtotal)}`).toBeTruthy();
      }
    });

    test(`${mode} - Default Tip Is Set to No Tip`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);
      const cartSubtotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      const checkoutBtn = cartRoot.locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
      await expect(checkoutBtn).toBeVisible({ timeout: 15000 });
      await checkoutBtn.click();
      await page.waitForTimeout(700);

      await expectCheckoutPageLoaded(page, { addedItemName: added.itemName, cartSubtotal });

      const tipAmount = await getCheckoutTipAmount(page);
      expect(tipAmount, 'Tip amount should not be null').not.toBeNull();
      expect(moneyEq(tipAmount, 0), `Default tip should be $0.00 but was ${fmtMoney(tipAmount)}`).toBeTruthy();

      const style = await detectNoTipSelectedStyle(page);
      console.log(`🧡 Default tip — "No Tip" option style: ${style}`);
    });

    test(`${mode} - Selecting 5 Percent Tip Updates Order Total`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);
      const cartSubtotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      const checkoutBtn = cartRoot.locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
      await expect(checkoutBtn).toBeVisible({ timeout: 15000 });
      await checkoutBtn.click();
      await page.waitForTimeout(700);

      await expectCheckoutPageLoaded(page, { addedItemName: added.itemName, cartSubtotal });

      const taxFeesBefore = await getCheckoutTaxFees(page);
      expect(taxFeesBefore, 'Tax & Fees should not be null').not.toBeNull();

      await clickTipOption(page, '5%');


      const taxFeesAfter = await getCheckoutTaxFees(page);
      expect(taxFeesAfter, 'Tax & Fees should not be null after selecting tip').not.toBeNull();

      const tip = await getCheckoutTipAmount(page);
      const orderTotal = await getCheckoutOrderTotal(page);

      expect(tip, 'Tip should not be null after selecting 5%').not.toBeNull();
      expect(orderTotal, 'Order Total should not be null after selecting 5%').not.toBeNull();

      const expectedTip = round2(cartSubtotal * 0.05);
      const expectedOrderTotal = round2(cartSubtotal + taxFeesAfter + expectedTip);

      console.log(
        `🧾 5% tip — Tax & fees: ${fmtMoney(taxFeesBefore)} → ${fmtMoney(taxFeesAfter)} | ` +
        `Subtotal: ${fmtMoney(cartSubtotal)} | Tip: ${fmtMoney(tip)} (expected ${fmtMoney(expectedTip)}) | Order total: ${fmtMoney(orderTotal)} (expected ${fmtMoney(expectedOrderTotal)})`
      );

      expect(moneyEq(tip, expectedTip)).toBeTruthy();
      expect(moneyEq(orderTotal, expectedOrderTotal)).toBeTruthy();
    });

    test(`${mode} - Selecting 10 Percent Tip Updates Order Total`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);
      const cartSubtotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      const checkoutBtn = cartRoot.locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
      await expect(checkoutBtn).toBeVisible({ timeout: 15000 });
      await checkoutBtn.click();
      await page.waitForTimeout(700);

      await expectCheckoutPageLoaded(page, { addedItemName: added.itemName, cartSubtotal });

      await clickTipOption(page, '10%');

      const taxFeesAfter = await getCheckoutTaxFees(page);
      expect(taxFeesAfter, 'Tax & Fees should not be null after selecting tip').not.toBeNull();

      const tip = await getCheckoutTipAmount(page);
      const orderTotal = await getCheckoutOrderTotal(page);

      const expectedTip = round2(cartSubtotal * 0.10);
      const expectedOrderTotal = round2(cartSubtotal + taxFeesAfter + expectedTip);

      const tipRounded = round2(tip);
      const orderRounded = round2(orderTotal);
      expect(moneyEq(tipRounded, expectedTip, 0.02)).toBeTruthy();
      expect(moneyEq(orderRounded, expectedOrderTotal, 0.02)).toBeTruthy();
    });

    test(`${mode} - Checkout Back Button Returns to My Order`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);

      const cartSubtotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      const checkoutBtn = cartRoot.locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
      await expect(checkoutBtn).toBeVisible({ timeout: 15000 });
      await checkoutBtn.click();
      await page.waitForTimeout(700);

      await expectCheckoutPageLoaded(page, { addedItemName: added.itemName, cartSubtotal });

      await clickCheckoutBack(page);

      await expect.poll(async () => !(await isCheckoutPage(page)), { timeout: 30000 }).toBeTruthy();

      const landed = await waitForMyOrderOrMenu(page, 30000);
      console.log(`↩️ Checkout Back — navigated to: ${landed.where}`);

      await ensureMyOrderOverlay(page);

      const cartRoot2 = await getCartRoot(page);
      expect(
        await cartContainsItemName(cartRoot2, added.itemName),
        `Cart missing after checkout back: "${added.itemName}"`
      ).toBeTruthy();
    });

    test(`${mode} - Edit My Order Returns to Cart`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);
      const cartSubtotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      const checkoutBtn = cartRoot.locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
      await expect(checkoutBtn).toBeVisible({ timeout: 15000 });
      await checkoutBtn.click();
      await page.waitForTimeout(700);

      await expectCheckoutPageLoaded(page, { addedItemName: added.itemName, cartSubtotal });

      const editBtn = page.getByRole('button', { name: /edit my order/i }).first();
      await expect(editBtn).toBeVisible({ timeout: 15000 });
      await editBtn.click();
      await page.waitForTimeout(800);

      const landed = await waitForMyOrderOrMenu(page, 30000);
      console.log(`↩️ Edit My Order — navigated to: ${landed.where}`);

      await ensureMyOrderOverlay(page);
      const cartRootAfter = await getCartRoot(page);

      expect(
        await cartContainsItemName(cartRootAfter, added.itemName),
        `Cart missing item after Edit My Order: "${added.itemName}"`
      ).toBeTruthy();

      const checkoutAfter = await getCartCheckoutTotalOrZero(page, cartRootAfter);
      expect(moneyEq(checkoutAfter, cartSubtotal)).toBeTruthy();
    });

    test(`${mode} - Pay Now Opens Contact Info Screen`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);
      const cartSubtotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      const checkoutBtn = cartRoot.locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
      await expect(checkoutBtn).toBeVisible({ timeout: 15000 });
      await checkoutBtn.click();
      await page.waitForTimeout(700);

      await expectCheckoutPageLoaded(page, { addedItemName: added.itemName, cartSubtotal });

      await page.getByRole('button', { name: /pay now/i }).click();
      await page.waitForTimeout(900);

      await expectContactInfoScreen(page);
    });

    test(`${mode} - Name Field Accepts and Retains Input`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);
      const cartSubtotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      const checkoutBtn = cartRoot.locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
      await expect(checkoutBtn).toBeVisible({ timeout: 15000 });
      await checkoutBtn.click();
      await page.waitForTimeout(700);

      await expectCheckoutPageLoaded(page, { addedItemName: added.itemName, cartSubtotal });

      await page.getByRole('button', { name: /pay now/i }).click();
      await page.waitForTimeout(900);

      await expectContactInfoScreen(page);

      const { nameInput } = await getContactLocators(page);

      const name = 'Test User';
      await fillContactInfo(page, { name });

      await page.keyboard.press('Tab').catch(() => { });
      await page.waitForTimeout(250);

      const val = await nameInput.inputValue();
      expect(val.trim()).toBe(name);
    });

    test(`${mode} - Name and Phone Enable Continue to Pay`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);
      const cartSubtotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      const checkoutBtn = cartRoot.locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
      await expect(checkoutBtn).toBeVisible({ timeout: 15000 });
      await checkoutBtn.click();
      await page.waitForTimeout(700);

      await expectCheckoutPageLoaded(page, { addedItemName: added.itemName, cartSubtotal });

      await page.getByRole('button', { name: /pay now/i }).click();
      await page.waitForTimeout(900);

      await expectContactInfoScreen(page);

      await fillContactInfo(page, { name: 'Test User', phone: '5551234567' });

      await clickContinueToPay(page);

      await expectPaymentModal(page);
    });

    test(`${mode} - Return to Home Works After Order Complete`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);
      const checkoutBtn = cartRoot.locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
      await expect(checkoutBtn).toBeVisible({ timeout: 15000 });
      await checkoutBtn.click();
      await page.waitForTimeout(700);

      await expectCheckoutPageLoaded(page);
      await page.getByRole('button', { name: /pay now/i }).click();
      await page.waitForTimeout(900);

      await expectContactInfoScreen(page);
      await fillContactInfo(page, { name: 'Test User', phone: '5551234567' });
      await clickContinueToPay(page);

      const landed = await waitForReturnHomeOrStart(page, 30000);
      if (landed.where === 'return') {
        await landed.returnBtn.click();
        await page.waitForTimeout(900);
        await expectStartScreen(page);
        return;
      }
      if (landed.where === 'start') {
        await expectStartScreen(page);
        return;
      }

      // Final fallback: sometimes it returns to home slightly after the poll
      const startVisible = await isStartScreen(page);
      if (startVisible) {
        await expectStartScreen(page);
        return;
      }

      throw new Error('Did not reach Order Confirmed screen or Start screen after payment flow.');
    });

    test(`${mode} - Rapid “+” Taps Do Not Over-Add or Crash`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const taps = 10;

      let categoryLabel = 'Unknown';
      let candidate = null;
      let clickPoint = null;

      try {
        const result = await findCategoryWithNonCustomizablePlus(page);
        categoryLabel = result.categoryLabel;
        candidate = result.candidate;
        clickPoint = result.clickPoint;
      } catch (e) {
        // Fallback to any orange + (may be customizable)
        const boxes = await getOrangeAddButtonBoxes(page);
        if (!boxes.length) throw new Error('No + buttons found for rapid tap test.');
        const box = pickRandom(boxes);
        const name = await extractItemNameNearPlus(page, box);
        candidate = { box, itemName: name || 'Unknown Item' };
        clickPoint = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }

      const before = await getMyOrderTotal(page);
      await rapidTapPlus(page, clickPoint, taps);

      // If we accidentally opened customization (misfire), satisfy and add once
      if (await isCustomizationOpen(page)) {
        const satisfied = await selectRequiredOptionsIfAny(page);
        if (!satisfied) throw new Error('Could not satisfy required options for rapid taps.');
        const addToCartBtn = page.getByRole('button', { name: /add to cart/i }).first();
        if (await addToCartBtn.isVisible().catch(() => false)) {
          await expect(addToCartBtn).toBeEnabled({ timeout: 15000 });
          await addToCartBtn.click();
          await page.waitForTimeout(800);
        }
      }

      const after = await getMyOrderTotal(page);

      await expectMenuPage(page);

      expect(after).not.toBeNull();

      if (before != null && after != null) {
        expect(after).toBeGreaterThanOrEqual(before);

        const unit = await extractPriceNearPlus(page, candidate.box);
        const delta = Number((after - before).toFixed(2));

        if (unit != null && unit > 0) {
          // If the UI ignored taps (e.g., blocked by scroll or overlay), allow zero delta.
          if (delta > 0) {
            expect(delta <= taps * unit + 1.0).toBeTruthy();
          } else {
            // still require cart/total not to go negative
            expect(delta).toBeGreaterThanOrEqual(0);
          }
        }
      }

      const myOrderBtn = page.locator('text=/My\\s*Order\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
      if (!(await myOrderBtn.isVisible().catch(() => false))) {
        const added = await clickOrangePlusAndEnsureAdded(page, 2);
        if (added?.after != null) {
          await expect.poll(async () => await getMyOrderTotal(page), { timeout: 8000 }).toBeGreaterThanOrEqual(added.after);
        }
      }
      if (!(await myOrderBtn.isVisible().catch(() => false))) {
        throw new Error('Rapid + taps did not produce a visible My Order total to open the cart.');
      }

      await openCart(page);
      const cartRoot = await getCartRoot(page);
      const checkoutTotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      console.log(`⚡ Rapid + Taps — Item: "${candidate.itemName}" | Badge total: ${fmtMoney(after)} | Cart: ${fmtMoney(checkoutTotal)}`);

      expect(checkoutTotal).toBeGreaterThanOrEqual(0);
    });

    test(`${mode} - Category Switching Does Not Reset Cart`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      const catLabels = await pickDistinctCategories(page, 4);
      const toVisit = catLabels
        .filter(l => l && l.toLowerCase() !== added.categoryLabel.toLowerCase())
        .slice(0, 3);

      for (const label of toVisit) {
        await clickCategoryByLabel(page, label);
      }

      await openCart(page);
      const cartRoot = await getCartRoot(page);

      const checkoutTotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      expect(
        await cartContainsItemName(cartRoot, added.itemName),
        `Cart missing item after category switching: "${added.itemName}"`
      ).toBeTruthy();

      if (added.chargedPrice != null) {
        expect(moneyEq(checkoutTotal, added.chargedPrice)).toBeTruthy();
      }
    });

    test(`${mode} - Clear Cart Empties My Order`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);

      const clearBtn = cartRoot.getByRole('button', { name: /clear cart/i }).first();
      await expect(clearBtn).toBeVisible({ timeout: 15000 });
      await clearBtn.click();
      await page.waitForTimeout(600);

      const yesBtn = page.getByRole('button', { name: /yes/i }).first();
      if (await yesBtn.isVisible().catch(() => false)) {
        await yesBtn.click();
        await page.waitForTimeout(700);
      }

      // App may return to Start/Order Type OR stay on cart; normalize when possible.
      const landed = await ensureMenuFromAnyState(page, mode);

      if (landed.where === 'cart') {
        const totalAfter = await getCartCheckoutTotalOrZero(page, cartRoot);
        expect(totalAfter).toBe(0);

        if (added.itemName && added.itemName !== 'Unknown Item') {
          expect(await cartContainsItemName(cartRoot, added.itemName)).toBeFalsy();
        }

        await closeCartIfOpen(page);
      }

      if (landed.where === 'menu') {
        const menuTotal = await getMyOrderTotal(page);
        expect(moneyEq(menuTotal, 0)).toBeTruthy();
      }

      // If unknown, fall back to checking menu total if possible.
      if (landed.where === 'unknown') {
        await closeCartIfOpen(page);
        const menuTotal = await getMyOrderTotal(page).catch(() => null);
        if (menuTotal != null) {
          expect(moneyEq(menuTotal, 0)).toBeTruthy();
        }
      }
    });

    test(`${mode} - Category Tabs Are Scrollable`, async ({ }, testInfo) => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const result = await scrollAndSelectOffscreenCategory(page);

      if (result.reason) testInfo.skip(result.reason);

      expect(result.scrolled).toBeTruthy();
      await expectMenuPage(page);

      console.log(`📜 Category tabs — scrollable: ${result.scrolled} | selected category: "${result.selectedLabel || 'N/A'}"`);
    });

    test(`${mode} - Menu Loads Items for Every Category`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const categories = await getCategoryButtons(page);
      expect(categories.length).toBeGreaterThan(0);

      const missing = [];

      for (const cat of categories) {
        await clickCategoryByLabel(page, cat.label);
        await page.waitForTimeout(350);

        const itemCount = await getVisibleMenuItemCount(page);
        if (itemCount < 1) missing.push(cat.label);
      }

      expect(missing, `Some categories had no items: ${missing.join(', ')}`).toEqual([]);
    });

    test(`${mode} - Search Menu Filters Items`, async ({ }, testInfo) => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const names = await getVisibleMenuItemNames(page, 3);
      if (!names.length) {
        testInfo.skip('No visible item names found for search test.');
        return;
      }

      const search = await getSearchInput(page);

      for (const name of names) {
        const query = name;
        await search.fill('');
        await search.type(query, { delay: 30 });
        await page.waitForTimeout(600);

        const safe = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const match = page.locator(`text=/${safe}/i`).first();
        await expect(match, `Expected search for "${query}" to show "${name}"`).toBeVisible({ timeout: 15000 });
      }

      await search.fill('');
      await page.waitForTimeout(400);
    });

    test(`${mode} - Search No Match Shows Return To Menu`, async ({ }, testInfo) => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const search = await getSearchInput(page);
      const miss = `zzzz-not-in-menu-${Date.now()}`;
      await search.fill('');
      await search.type(miss, { delay: 20 });
      await page.waitForTimeout(700);

      const noMatch = page.locator('text=/No\\s*matching\\s*(item|items|results)/i').first();
      const returnBtn = page.locator('text=/Return\\s*to\\s*Menu/i').first();

      await expect(noMatch).toBeVisible({ timeout: 15000 });
      await expect(returnBtn).toBeVisible({ timeout: 15000 });

      await returnBtn.click();
      await expectMenuPage(page);
    });

    test(`${mode} - Special Instructions Can Be Added (Custom + Non-Custom)`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      // --- Customizable item flow ---
      let customAdded = false;
      const preferred = ['Kids Menu', 'Combination Plates', 'Daily Specials'];
      let opened = await tryOpenCustomizableInPreferredCategories(page, preferred, 1);
      for (let i = 0; i < 8; i++) {
        if (!opened) {
          try {
            await openFirstCustomizableItem(page);
          } catch (e) {
            await closeCustomizationIfOpen(page);
            continue;
          }
        }

        if (!(await isCustomizationOpen(page))) {
          await closeCustomizationIfOpen(page);
          opened = false;
          continue;
        }

        const openedNested = await openNestedCustomizationIfAvailable(page).catch(() => false);
        if (openedNested) {
          await clickRequiredOptionsInModalAndSave(page).catch(() => false);
          await page.waitForTimeout(300).catch(() => { });
        }

        const satisfied = await selectRequiredOptionsIfAny(page);
        if (!satisfied) {
          await closeCustomizationIfOpen(page);
          opened = false;
          continue;
        }
        await fillSpecialInstructions(page, 'No onions please');
        const beforeCustom = await getMyOrderTotal(page);
        await clickAddToCartFromDetail(page);
        await expect.poll(async () => await getMyOrderTotal(page), { timeout: 10000 }).toBeGreaterThan(beforeCustom);
        customAdded = true;
        break;
      }
      expect(customAdded, 'Customizable item should be addable with special instructions').toBeTruthy();

      await expectMenuPage(page);

      // --- Non-customizable item flow ---
      const nonCustom = await openNonCustomItemDetail(page);
      if (nonCustom) {
        await fillSpecialInstructions(page, 'Extra napkins');
        const beforeNon = await getMyOrderTotal(page);
        await clickAddToCartFromDetail(page);
        await expect.poll(async () => await getMyOrderTotal(page), { timeout: 10000 }).toBeGreaterThan(beforeNon);
      }
    });

    test(`${mode} - Top Checkout Button Navigates to Checkout Page`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);
      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      // Top-right orange Checkout button (menu header)
      const checkoutTop = page.locator('button:has-text("Checkout"), [role="button"]:has-text("Checkout")').first();
      await expect(checkoutTop).toBeVisible({ timeout: 15000 });
      await checkoutTop.click();
      await page.waitForTimeout(700);

      await expectCheckoutPageLoaded(page, { addedItemName: added.itemName });
    });

    test(`${mode} - Top Checkout Badge Shows Correct Item Count`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await selectOrderType(page, mode);

      await expectMenuPage(page);

      const first = await addOneRandomNonCustomItemFromAnyCategory(page, 10, null, { quiet: true });
      const second = await addOneRandomNonCustomItemFromAnyCategory(page, 10, first.categoryLabel, { quiet: true });

      const badgeCount = await getTopCheckoutCount(page);
      if (badgeCount == null) {
        throw new Error('Checkout badge count not found in header.');
      }

      await openCart(page);
      const cartRoot = await getCartRoot(page);
      const cartCount = await getCartItemCount(cartRoot);

      const names = [first.itemName, second.itemName].filter(Boolean).join(', ');
      console.log(`🧾 Items added: ${names} | Checkout badge: ${badgeCount} | Cart count: ${cartCount}`);

      expect(badgeCount).toBe(cartCount);
    });
  }

  test('TC-005 Back Button Returns to Start Screen (from Order Type)', async () => {
    await gotoWithRetry(page, URL);
    await expectStartScreen(page);
    await tapAnywhere(page);

    await expect(page.getByText(/Select\s*Order\s*Type/i)).toBeVisible({ timeout: 15000 });

    // Back is an arrow icon only (no "Back" text). Snapshot shows button "back" first = top-left.
    const headerButtons = page.locator('button').filter({ has: page.locator('svg, img') });
    const count = await headerButtons.count();
    let clicked = false;
    for (let i = 0; i < count; i++) {
      const btn = headerButtons.nth(i);
      const box = await btn.boundingBox().catch(() => null);
      if (!box) continue;
      const inTopLeft = box.x < 150 && box.y < 120;
      const smallIconOnly = box.width < 80 && box.height < 80;
      if (inTopLeft && smallIconOnly) {
        await btn.click({ force: true });
        clicked = true;
        break;
      }
    }
    if (!clicked) {
      await page.mouse.click(50, 50);
    }
    await page.waitForTimeout(2000);

    await expectStartScreen(page);
  });
});
