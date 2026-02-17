const fs = require('fs');
const path = require('path');

const COVERAGE_ENABLED = process.env.COVERAGE === '1';
const COVERAGE_DIR = path.join(__dirname, '..', '.coverage', 'v8');

function ensureCoverageDir() {
  fs.mkdirSync(COVERAGE_DIR, { recursive: true });
}

function sanitize(name) {
  return String(name || 'test')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .slice(0, 180);
}

async function startJSCoverage(page) {
  if (!COVERAGE_ENABLED) return;
  if (!page || !page.coverage || !page.coverage.startJSCoverage) return;
  ensureCoverageDir();
  try {
    await page.coverage.startJSCoverage({
      resetOnNavigation: false,
      reportAnonymousScripts: true,
    });
  } catch (e) {
    console.warn(`⚠️ Coverage start failed: ${e?.message || e}`);
  }
}

async function stopJSCoverage(page, testInfo) {
  if (!COVERAGE_ENABLED) return;
  if (!page || !page.coverage || !page.coverage.stopJSCoverage) return;
  try {
    const data = await page.coverage.stopJSCoverage();
    if (!data || !data.length) return;
    const title = sanitize(testInfo?.title || 'test');
    const worker = typeof testInfo?.workerIndex === 'number' ? `w${testInfo.workerIndex}` : 'w0';
    const file = path.join(COVERAGE_DIR, `${title}-${worker}-${Date.now()}.json`);
    fs.writeFileSync(file, JSON.stringify(data));
  } catch (e) {
    console.warn(`⚠️ Coverage stop failed: ${e?.message || e}`);
  }
}

module.exports = {
  startJSCoverage,
  stopJSCoverage,
};
