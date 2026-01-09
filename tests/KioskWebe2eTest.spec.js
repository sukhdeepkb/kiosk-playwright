// tests/KioskWebe2eTest.spec.js
const { test, expect } = require('@playwright/test');

const URL = 'https://development.d6thwph7yu0mh.amplifyapp.com/kiosk/rest/1184';

/* =========================================================
   DEBUG MODE: ONE BROWSER WINDOW, ONE TAB, REUSE SAME PAGE
   - Keeps the SAME page open for all tests
   - If KEEP_OPEN=1, pauses after each test so it never closes
   - MUST run with --workers=1
========================================================= */
test.describe.configure({ mode: 'serial' });

let sharedContext;
let page;

test.beforeAll(async ({ browser }) => {
  sharedContext = await browser.newContext();
  page = await sharedContext.newPage(); // ✅ one tab for the entire suite
});

test.beforeEach(async () => {
  // (Optional) If your app is sensitive to state, uncomment ONE of these:
  // await page.goto('about:blank');
  // await sharedContext.clearCookies();
  // await page.evaluate(() => localStorage.clear());
});

test.afterEach(async ({}, testInfo) => {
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
      return;
    } catch (e) {
      lastErr = e;
      console.log(`⚠️ goto attempt ${i}/${tries} failed: ${e?.message || e}`);
      await page.waitForTimeout(1500 * i);
      await page.reload({ waitUntil: 'load', timeout: 90000 }).catch(() => {});
    }
  }
  throw lastErr;
}

async function tapAnywhere(page) {
  const box = await page.locator('body').boundingBox();
  if (!box) throw new Error('Unable to get page bounding box');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function expectStartScreen(page) {
  await expect(page.getByText(/Tap\s*Anywhere/i)).toBeVisible({ timeout: 30000 });
}

async function expectServiceSelection(page) {
  await expect(page.getByText('Select Order Type')).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole('button', { name: 'DINE IN' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'TAKE-OUT' })).toBeVisible();
}

async function expectMenuPage(page) {
  await expect(page.getByPlaceholder('Search Menu')).toBeVisible({ timeout: 30000 });
  // allow $3.5, $3.50, $3
  await expect(page.getByText(/\$\d+(?:\.\d{1,2})?/).first()).toBeVisible({ timeout: 30000 });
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
    `💵 Checkout amounts visible | Tax&Fees=${fmtMoney(taxFees)} Tip=${fmtMoney(tip)} OrderTotal=${fmtMoney(orderTotal)}`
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
  const m = String(t).match(/\$\s*\d+(?:\.\d{1,2})?/);
  return m ? parseMoney(m[0]) : 0;
}

// ---------- Category helpers ----------
async function getCategoryButtons(page) {
  const buttons = page.getByRole('button');
  const handles = await buttons.elementHandles();

  const categoryButtons = [];

  for (const h of handles) {
    const box = await h.boundingBox();
    if (!box) continue;

    const inStrip =
      box.y > 90 &&
      box.y < 230 &&
      box.height >= 30 &&
      box.height <= 90 &&
      box.width >= 70 &&
      box.width <= 360;

    if (!inStrip) continue;

    const label = await h.evaluate(el => (el.innerText || '').trim());
    if (!label) continue;

    const lower = label.toLowerCase();
    if (lower.includes('dine') || lower.includes('take')) continue;
    if (lower.includes('tap anywhere')) continue;
    if (lower.includes('select order')) continue;
    if (lower === 'back') continue;

    categoryButtons.push({ handle: h, label, box });
  }

  const seen = new Set();
  return categoryButtons.filter(b => {
    const key = b.label.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function clickCategoryByLabel(page, label) {
  const cats = await getCategoryButtons(page);
  const match = cats.find(c => c.label.toLowerCase() === label.toLowerCase());
  if (!match) throw new Error(`Category not found: ${label}`);

  await match.handle.click();
  await page.waitForTimeout(700);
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
      const dy = cy - r.bottom;
      if (dx > 220) continue;
      if (dy > 260) continue;

      candidates.push({ text, dx, dy, area: r.width * r.height });
    }

    candidates.sort((a, b) => (a.dy - b.dy) || (a.dx - b.dx) || (b.area - a.area));
    return candidates.length ? candidates[0].text : '';
  }, { x: plusBox.x + plusBox.width / 2, y: plusBox.y + plusBox.height / 2 });

  return cleanItemTitle(result);
}

// ---------- NON-customizable + detection ----------
async function getNonCustomizablePlusCandidates(page) {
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
  const myOrderBtn = page.locator('text=/My\\s*Order\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
  if (!(await myOrderBtn.isVisible().catch(() => false))) {
    throw new Error('Could not open cart (My Order $X.XX button not found).');
  }
  await myOrderBtn.click();
  await page.waitForTimeout(700);

  const checkoutBtn = page.locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
  await expect(checkoutBtn).toBeVisible({ timeout: 15000 });
}

async function getCartRoot(page) {
  const title = page.locator('p:has-text("My Order")').first();
  await expect(title).toBeVisible({ timeout: 15000 });

  const checkout = page.locator('text=/Checkout\\s*\\$\\s*\\d+(?:\\.\\d{1,2})?/i').first();
  const cartRoot = checkout.locator('xpath=ancestor::*[.//p[contains(normalize-space(.),"My Order")]][1]');
  return cartRoot;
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

async function cartContainsItemName(cartRoot, name) {
  if (!name || name === 'Unknown Item') return false;
  const locator = cartRoot.locator(`text=${name}`).first();
  return locator.isVisible().catch(() => false);
}

async function clickTrashForCartItem(page, cartRoot, itemName) {
  const nameLoc = cartRoot.locator(`text=${itemName}`).first();
  await expect(nameLoc).toBeVisible({ timeout: 15000 });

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

  const clickable = cartRoot.locator('button, [role="button"], [tabindex="0"], svg, img');
  const handles = await clickable.elementHandles();

  let best = null;
  let bestScore = Infinity;

  for (const h of handles) {
    const b = await h.boundingBox();
    if (!b) continue;

    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;

    const margin = 20;
    const inside =
      cx >= cardBox.x - margin &&
      cx <= cardBox.x + cardBox.width + margin &&
      cy >= cardBox.y - margin &&
      cy <= cardBox.y + cardBox.height + margin;

    if (!inside) continue;

    const smallish = b.width <= 80 && b.height <= 80;
    if (!smallish) continue;

    const dx = Math.abs((cardBox.x + cardBox.width) - cx);
    const dy = Math.abs(cy - cardBox.y);
    const score = dx + dy;

    if (score < bestScore) {
      bestScore = score;
      best = { cx, cy };
    }
  }

  if (!best) throw new Error(`Trash icon not found for "${itemName}" (no small clickable near card top-right)`);

  await page.mouse.click(best.cx, best.cy);
  await page.waitForTimeout(900);
}

// ✅ Add More Items button in cart -> returns to menu
async function clickAddMoreItems(page, cartRoot) {
  const root = cartRoot || page;

  const btn = root.getByRole('button', { name: /Add More Items/i }).first();
  if (await btn.isVisible().catch(() => false)) {
    await btn.click();
    await page.waitForTimeout(700);
    return;
  }

  const txt = root.locator('text=/Add\\s*More\\s*Items/i').first();
  await expect(txt).toBeVisible({ timeout: 15000 });
  await txt.click();
  await page.waitForTimeout(700);
}
/* =========================================================
   CANCEL ORDER (MENU PAGE) HELPERS
========================================================= */

// Bottom cancel button on menu page (robust: text/aria/position fallbacks)
// Bottom cancel button on menu page (coordinate-based; works even if it's not a real <button>)
async function clickMenuCancel(page) {
  // 1) Try normal accessible button first (if it exists)
  const byRole = page.getByRole('button', { name: /cancel/i }).first();
  if (await byRole.isVisible().catch(() => false)) {
    await byRole.click();
    await page.waitForTimeout(400);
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
  const yesBtn = page.getByRole('button', { name: /Yes,\s*Cancel\s*My\s*Order/i }).first();
  const neverMind = page.locator('text=/Never\\s*Mind/i').first();

  await expect(yesBtn).toBeVisible({ timeout: 15000 });
  await expect(neverMind).toBeVisible({ timeout: 15000 });

  return { yesBtn, neverMind };
}


async function clickNeverMindOnCancelModal(page) {
  const { neverMind } = await expectCancelConfirmModal(page);
  await neverMind.click();
  await page.waitForTimeout(500);

  // Modal should be gone
  await expect(page.locator('text=/Are\\s*you\\s*sure\\s*\\?/i').first()).toHaveCount(0, { timeout: 15000 });
}

async function clickYesCancelMyOrder(page) {
  const { yesBtn } = await expectCancelConfirmModal(page);
  await yesBtn.click();
  await page.waitForTimeout(700);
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
    const labelEl = all.find(el => (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase() === 'order total');
    if (!labelEl) return null;

    let cur = labelEl;
    for (let i = 0; i < 6; i++) {
      const parent = cur.parentElement;
      if (!parent) break;

      const txt = (parent.textContent || '').replace(/\s+/g, ' ').trim();
      const n = parse(txt);
      if (n != null && txt.toLowerCase().includes('order total')) return n;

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
    const labelEl = all.find(el => norm(el.textContent) === labelLowerIn);
    if (!labelEl) return null;

    let cur = labelEl;
    for (let i = 0; i < 6; i++) {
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
      for (let i = 0; i < 8; i++) {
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
    if (boxShadow && boxShadow !== 'none') score += 2;

    // Color isn’t as reliable, but can help slightly
    if (color && color !== 'rgba(0, 0, 0, 0)') score += 1;

    return score;
  });
}

async function expectCheckoutToggleState(page, expected) {
  const { dineIn, takeOut } = await getCheckoutToggleLocators(page);

  await expect(dineIn, 'Dine-In toggle should be visible on Checkout').toBeVisible({ timeout: 15000 });
  await expect(takeOut, 'Take-Out toggle should be visible on Checkout').toBeVisible({ timeout: 15000 });

  const dineScore = await getToggleSelectionScore(dineIn);
  const takeScore = await getToggleSelectionScore(takeOut);

  console.log(`🍽️ Toggle scores | Dine-In=${dineScore} | Take-Out=${takeScore}`);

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
  console.log(`🧾 Checkout page Order Total: ${fmtMoney(orderTotal)} | Cart subtotal: ${fmtMoney(cartSubtotal)}`);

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

  await page.mouse.click(40, 40);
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

  await openCart(page);
  await expect(myOrderTitle).toBeVisible({ timeout: 30000 });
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
  await continueBtn.scrollIntoViewIfNeeded().catch(() => {});
  await continueBtn.click({ trial: false }).catch(() => {});
  await page.waitForTimeout(900);
}

async function expectPaymentModal(page) {
  await expect(page.locator('text=/Your\\s*Order\\s*Total/i').first()).toBeVisible({ timeout: 30000 });
  await expect(page.locator('text=/Please\\s*Insert\\/Tap\\s*Your\\s*Credit\\s*or\\s*Debit\\s*Card/i').first())
    .toBeVisible({ timeout: 30000 });
  await expect(page.locator('text=/\\$\\s*\\d+(?:\\.\\d{1,2})?/').first()).toBeVisible({ timeout: 30000 });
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
async function addOneRandomNonCustomItemFromAnyCategory(page, maxTries = 12, excludeCategoryLabel = null) {
  const categories = await getCategoryButtons(page);
  expect(categories.length).toBeGreaterThan(0);

  const shuffled = [...categories]
    .filter(c => !excludeCategoryLabel || c.label.toLowerCase() !== excludeCategoryLabel.toLowerCase())
    .sort(() => Math.random() - 0.5);

  for (let i = 0; i < Math.min(maxTries, shuffled.length); i++) {
    const category = shuffled[i];
    await clickCategoryByLabel(page, category.label);

    const candidates = await getNonCustomizablePlusCandidates(page);
    if (!candidates.length) continue;

    const chosen = pickRandom(candidates);
    const res = await clickCandidatePlusAndCapture(page, chosen);

    console.log(
      `✅ Added item "${res.itemName}" (menu ${fmtMoney(res.menuPrice)} | charged ${fmtMoney(res.chargedPrice)}) from category "${category.label}"`
    );

    return { categoryLabel: category.label, ...res };
  }

  throw new Error('No NON-customizable item found in any category.');
}

async function addTwoDifferentNonCustomItemsSameCategory(page, maxCategoryTries = 12) {
  const categories = await getCategoryButtons(page);
  expect(categories.length).toBeGreaterThan(0);

  const shuffled = [...categories].sort(() => Math.random() - 0.5);

  for (let i = 0; i < Math.min(maxCategoryTries, shuffled.length); i++) {
    const category = shuffled[i];
    await clickCategoryByLabel(page, category.label);

    const candidates = await getNonCustomizablePlusCandidates(page);

    const byName = new Map();
    for (const c of candidates) {
      if (!byName.has(c.itemName)) byName.set(c.itemName, c);
    }
    const unique = Array.from(byName.values()).filter(c => c.itemName && c.itemName !== 'Unknown Item');
    if (unique.length < 2) continue;

    const first = pickRandom(unique);
    const second = pickRandom(unique.filter(x => x.itemName !== first.itemName));

    const r1 = await clickCandidatePlusAndCapture(page, first);
    console.log(
      `✅ Added item "${r1.itemName}" (menu ${fmtMoney(r1.menuPrice)} | charged ${fmtMoney(r1.chargedPrice)}) from category "${category.label}"`
    );

    const r2 = await clickCandidatePlusAndCapture(page, second);
    console.log(
      `✅ Added item "${r2.itemName}" (menu ${fmtMoney(r2.menuPrice)} | charged ${fmtMoney(r2.chargedPrice)}) from category "${category.label}"`
    );

    const expected = (r1.chargedPrice != null && r2.chargedPrice != null)
      ? (r1.chargedPrice + r2.chargedPrice)
      : null;

    const actualMyOrder = r2.myOrder ?? null;

    console.log(
      `🧾 My Order total: ${fmtMoney(actualMyOrder)} | Expected: ${fmtMoney(expected)} | Calc: ${calcStatusText(actualMyOrder, expected)}`
    );

    return {
      categoryLabel: category.label,
      items: [r1, r2],
      expectedSum: expected,
      myOrderTotal: actualMyOrder,
    };
  }

  throw new Error('Could not find a category with at least 2 NON-customizable items.');
}

async function findCategoryWithNonCustomizablePlus(page, maxCategoryTries = 18) {
  const categories = await getCategoryButtons(page);
  expect(categories.length).toBeGreaterThan(0);

  const shuffled = [...categories].sort(() => Math.random() - 0.5);

  for (let i = 0; i < Math.min(maxCategoryTries, shuffled.length); i++) {
    const cat = shuffled[i];
    await clickCategoryByLabel(page, cat.label);

    const candidates = await getNonCustomizablePlusCandidates(page);
    if (!candidates.length) continue;

    const preferred = candidates.find(c => c.itemName && c.itemName !== 'Unknown Item') || candidates[0];
    const { box } = preferred;

    return {
      categoryLabel: cat.label,
      candidate: preferred,
      clickPoint: { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    };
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
   TESTS
========================================================= */
test.describe('Kiosk Web E2E (Dine In vs Take-Out)', () => {
  for (const mode of ['DINE IN', 'TAKE-OUT']) {
    test(`${mode} - Add Multiple Items From Same Category`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
      await expectMenuPage(page);

      const { categoryLabel, items, expectedSum, myOrderTotal } =
        await addTwoDifferentNonCustomItemsSameCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);

      for (const it of items) {
        expect(await cartContainsItemName(cartRoot, it.itemName), `Cart missing item "${it.itemName}"`).toBeTruthy();
      }

      const checkoutTotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      console.log(
        `🛒 Checkout total (cart): ${fmtMoney(checkoutTotal)} | Expected: ${fmtMoney(expectedSum)} | Calc: ${calcStatusText(checkoutTotal, expectedSum)}`
      );

      if (expectedSum != null && myOrderTotal != null) {
        expect(
          moneyEq(myOrderTotal, expectedSum),
          `My Order mismatch in "${categoryLabel}". Expected ${fmtMoney(expectedSum)} got ${fmtMoney(myOrderTotal)}`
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
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
      await expectMenuPage(page);

      const first = await addOneRandomNonCustomItemFromAnyCategory(page);
      const second = await addOneRandomNonCustomItemFromAnyCategory(page, 12, first.categoryLabel);

      const expected = (first.chargedPrice != null && second.chargedPrice != null)
        ? (first.chargedPrice + second.chargedPrice)
        : null;

      const myOrderTotal = second.myOrder ?? null;

      console.log(
        `🧾 My Order total: ${fmtMoney(myOrderTotal)} | Expected: ${fmtMoney(expected)} | Calc: ${calcStatusText(myOrderTotal, expected)}`
      );

      await openCart(page);
      const cartRoot = await getCartRoot(page);

      expect(await cartContainsItemName(cartRoot, first.itemName), `Cart missing item "${first.itemName}"`).toBeTruthy();
      expect(await cartContainsItemName(cartRoot, second.itemName), `Cart missing item "${second.itemName}"`).toBeTruthy();

      const checkoutTotal = await getCartCheckoutTotalOrZero(page, cartRoot);
      console.log(
        `🛒 Checkout total (cart): ${fmtMoney(checkoutTotal)} | Expected: ${fmtMoney(expected)} | Calc: ${calcStatusText(checkoutTotal, expected)}`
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
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
      await expectMenuPage(page);

      const added = await addOneRandomNonCustomItemFromAnyCategory(page);

      await openCart(page);
      const cartRoot = await getCartRoot(page);

      const totalBefore = await getCartCheckoutTotalOrZero(page, cartRoot);
      console.log(`🛒 Checkout BEFORE delete: ${fmtMoney(totalBefore)}`);

      expect(await cartContainsItemName(cartRoot, added.itemName), `Cart missing item "${added.itemName}"`).toBeTruthy();

      await clickTrashForCartItem(page, cartRoot, added.itemName);

      await expect(cartRoot.locator(`text=${added.itemName}`)).toHaveCount(0, { timeout: 15000 });

      const totalAfter = await getCartCheckoutTotalOrZero(page, cartRoot);
      console.log(`🛒 Checkout AFTER delete:  ${fmtMoney(totalAfter)}`);

      const expectedAfter =
        totalBefore != null && added.chargedPrice != null ? (totalBefore - added.chargedPrice) : null;

      console.log(
        `🧮 Delete calc: After ${fmtMoney(totalAfter)} | Expected ${fmtMoney(expectedAfter)} | Calc: ${calcStatusText(totalAfter, expectedAfter)}`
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
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
      await expectMenuPage(page);

      await clickMenuBackToOrderType(page);
      await expectServiceSelection(page);
    });

    test(`${mode} - Add More Items Retains Cart`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
      await expectMenuPage(page);

      const first = await addOneRandomNonCustomItemFromAnyCategory(page);
      const second = await addOneRandomNonCustomItemFromAnyCategory(page, 12, first.categoryLabel);

      await openCart(page);
      const cartRoot = await getCartRoot(page);

      const checkoutBefore = await getCartCheckoutTotalOrZero(page, cartRoot);
      console.log(`🛒 Cart BEFORE Add More Items: ${fmtMoney(checkoutBefore)}`);

      const namesBefore = [first.itemName, second.itemName].filter(n => n && n !== 'Unknown Item');
      for (const name of namesBefore) {
        expect(await cartContainsItemName(cartRoot, name), `Cart missing before: "${name}"`).toBeTruthy();
      }

      await clickAddMoreItems(page, cartRoot);
      await expectMenuPage(page);

      await openCart(page);
      const cartRoot2 = await getCartRoot(page);

      const checkoutAfter = await getCartCheckoutTotalOrZero(page, cartRoot2);
      console.log(`🛒 Cart AFTER Add More Items:  ${fmtMoney(checkoutAfter)}`);

      for (const name of namesBefore) {
        expect(await cartContainsItemName(cartRoot2, name), `Cart missing after: "${name}"`).toBeTruthy();
      }

      expect(
        moneyEq(checkoutAfter, checkoutBefore),
        `Checkout total changed after Add More Items. Before ${fmtMoney(checkoutBefore)} After ${fmtMoney(checkoutAfter)}`
      ).toBeTruthy();
    });


test(`${mode} - TC-020 Selecting “Never Mind” Continues Order Flow`, async () => {
  await gotoWithRetry(page, URL);
  await expectStartScreen(page);

  await tapAnywhere(page);
  await expectServiceSelection(page);

  await page.getByRole('button', { name: mode }).click();
  await expectMenuPage(page);

  // Add an item so we can verify cart/progress is preserved
  const added = await addOneRandomNonCustomItemFromAnyCategory(page);
  const before = await getMyOrderTotal(page);
  expect(before).toBeGreaterThan(0);

  await clickMenuCancel(page);
  await expectCancelConfirmModal(page);

  await clickNeverMindOnCancelModal(page);

  // Should remain on menu page and keep cart progress
  await expectMenuPage(page);
  const after = await getMyOrderTotal(page);

  console.log(`✅ Expected result: The popup closes and the user remains on the menu page with the cart and order progress preserved.`);
  console.log(`🟦 Never Mind keeps order | Before=${fmtMoney(before)} After=${fmtMoney(after)} | Item="${added.itemName}"`);

  expect(moneyEq(after, before)).toBeTruthy();
});

test(`${mode} - TC-021 Confirming Cancel Clears Cart and Returns to Home Screen`, async () => {
  await gotoWithRetry(page, URL);
  await expectStartScreen(page);

  await tapAnywhere(page);
  await expectServiceSelection(page);

  await page.getByRole('button', { name: mode }).click();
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
  await expectServiceSelection(page);

  await page.getByRole('button', { name: mode }).click();
  await expectMenuPage(page);

  const after = await getMyOrderTotal(page);

  console.log(`✅ Expected result: The cart is cleared and the user is redirected to the home/start screen.`);
  console.log(`🗑️ Cancel confirmed | Before=${fmtMoney(before)} After restart MyOrder=${fmtMoney(after)}`);

  expect(moneyEq(after, 0)).toBeTruthy();
});

    test(`${mode} - Checkout Page Loads With Order Summary`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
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

      console.log(`✅ Checkout page loaded | Added "${added.itemName}" | Cart subtotal ${fmtMoney(cartSubtotal)}`);
    });

    /* =========================================================
       ✅ NEW TESTS: TC-016 + TC-017 (Checkout toggle)
    ========================================================= */

    test(`${mode} - TC-016 Switching to Take-Out Updates Selection State`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await expectServiceSelection(page);

      // Start flow
      await page.getByRole('button', { name: mode }).click();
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
      const takeOutBtn = page.getByRole('button', { name: /take-?\s*out/i }).first();
if (await takeOutBtn.isVisible().catch(() => false)) {
  await takeOutBtn.click();
} else {
  const { takeOut } = await getCheckoutToggleLocators(page);
  await takeOut.click();
}

      await page.waitForTimeout(400);

      // Expected Result: Take-Out is selected and highlighted while Dine-In is unselected.
      await expectCheckoutToggleState(page, 'take-out');
    });

    test(`${mode} - TC-017 Switching to Dine-In Updates Selection State`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await expectServiceSelection(page);

      // Start flow
      await page.getByRole('button', { name: mode }).click();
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
      const takeOutBtn = page.getByRole('button', { name: /take-?\s*out/i }).first();
const dineInBtn = page.getByRole('button', { name: /dine-?\s*in/i }).first();

if (await takeOutBtn.isVisible().catch(() => false)) {
  await takeOutBtn.click().catch(() => {});
} else {
  const { takeOut } = await getCheckoutToggleLocators(page);
  await takeOut.click().catch(() => {});
}
await page.waitForTimeout(250);

if (await dineInBtn.isVisible().catch(() => false)) {
  await dineInBtn.click();
} else {
  const { dineIn } = await getCheckoutToggleLocators(page);
  await dineIn.click();
}

      await page.waitForTimeout(400);

      // Expected Result: Dine-In is selected and highlighted while Take-Out is unselected.
      await expectCheckoutToggleState(page, 'dine-in');
    });

    test(`${mode} - Tax, Fees, Tip, and Order Total Display Correctly`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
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
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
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
      console.log(`🧡 Default tip style detected: ${style}`);
    });

    test(`${mode} - Selecting 5 Percent Tip Updates Order Total`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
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
        `🧾 Tax&Fees before=${fmtMoney(taxFeesBefore)} after=${fmtMoney(taxFeesAfter)} | ` +
        `Subtotal=${fmtMoney(cartSubtotal)} TipExpected=${fmtMoney(expectedTip)} TipUI=${fmtMoney(tip)} ` +
        `OrderExpected=${fmtMoney(expectedOrderTotal)} OrderUI=${fmtMoney(orderTotal)}`
      );

      expect(moneyEq(tip, expectedTip)).toBeTruthy();
      expect(moneyEq(orderTotal, expectedOrderTotal)).toBeTruthy();
    });

    test(`${mode} - Selecting 10 Percent Tip Updates Order Total`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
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

      expect(moneyEq(tip, expectedTip)).toBeTruthy();
      expect(moneyEq(orderTotal, expectedOrderTotal)).toBeTruthy();
    });

    test(`${mode} - Checkout Back Button Returns to My Order`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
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
      console.log(`↩️ Checkout back landed on: ${landed.where}`);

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
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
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
      console.log(`↩️ Edit My Order landed on: ${landed.where}`);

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
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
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
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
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

      await page.keyboard.press('Tab').catch(() => {});
      await page.waitForTimeout(250);

      const val = await nameInput.inputValue();
      expect(val.trim()).toBe(name);
    });

    test(`${mode} - Name Only Enables Continue to Pay (Phone Optional)`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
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

      await fillContactInfo(page, { name: 'Test User', phone: '' });

      await clickContinueToPay(page);

      await expectPaymentModal(page);
    });

    test(`${mode} - Rapid “+” Taps Do Not Over-Add or Crash`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
      await expectMenuPage(page);

      const taps = 10;

      const { categoryLabel, candidate, clickPoint } = await findCategoryWithNonCustomizablePlus(page);

      const before = await getMyOrderTotal(page);
      await rapidTapPlus(page, clickPoint, taps);
      const after = await getMyOrderTotal(page);

      await expectMenuPage(page);

      expect(after).not.toBeNull();

      if (before != null && after != null) {
        expect(after >= before).toBeTruthy();

        const unit = await extractPriceNearPlus(page, candidate.box);
        const delta = Number((after - before).toFixed(2));

        if (unit != null && unit > 0) {
          expect(delta).toBeGreaterThan(0);
          expect(delta <= taps * unit + 1.0).toBeTruthy();
        } else {
          expect(delta).toBeGreaterThan(0);
        }
      }

      await openCart(page);
      const cartRoot = await getCartRoot(page);
      const checkoutTotal = await getCartCheckoutTotalOrZero(page, cartRoot);

      console.log(
        `⚡ Rapid taps in "${categoryLabel}" on "${candidate.itemName}" (${taps} taps) | MyOrder before ${fmtMoney(before)} after ${fmtMoney(after)} | Cart checkout ${fmtMoney(checkoutTotal)}`
      );

      expect(checkoutTotal).toBeGreaterThanOrEqual(0);
    });

    test(`${mode} - Category Switching Does Not Reset Cart`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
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

    test(`${mode} - Category Tabs Are Scrollable`, async ({}, testInfo) => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
      await expectMenuPage(page);

      const result = await scrollAndSelectOffscreenCategory(page);

      if (result.reason) testInfo.skip(result.reason);

      expect(result.scrolled).toBeTruthy();
      await expectMenuPage(page);

      console.log(`📜 Category scroll check: scrolled=${result.scrolled} selected="${result.selectedLabel || 'N/A'}"`);
    });

    test(`${mode} - Menu Loads Items for Every Category`, async () => {
      await gotoWithRetry(page, URL);
      await expectStartScreen(page);
      await tapAnywhere(page);
      await expectServiceSelection(page);

      await page.getByRole('button', { name: mode }).click();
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
  }

  test('TC-005 Back Button Returns to Start Screen (from Order Type)', async () => {
    await gotoWithRetry(page, URL);
    await expectStartScreen(page);
    await tapAnywhere(page);
    await expectServiceSelection(page);

    await page.getByRole('button').first().click();
    await expectStartScreen(page);
  });
});
