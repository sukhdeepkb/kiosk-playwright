const fs = require('fs');
const path = require('path');
const { fileURLToPath } = require('url');
const v8ToIstanbul = require('v8-to-istanbul');
const { createCoverageMap } = require('istanbul-lib-coverage');
const { createContext } = require('istanbul-lib-report');
const reports = require('istanbul-reports');
const https = require('https');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const V8_DIR = path.join(ROOT, '.coverage', 'v8');
const SRC_DIR = path.join(ROOT, '.coverage', 'sources');
const OUT_DIR = path.join(ROOT, 'coverage');
const INCLUDE_SOURCES = process.env.COVERAGE_INCLUDE || '';
const EXCLUDE_SOURCES = process.env.COVERAGE_EXCLUDE || '';

function fmtPath(p) {
  return JSON.stringify(String(p));
}

function listJsonFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => path.join(dir, f));
}

function isSkippableUrl(url) {
  if (!url) return true;
  return (
    url.startsWith('extensions::') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('chrome://') ||
    url.startsWith('about:') ||
    url.startsWith('data:')
  );
}

function safeName(str, fallback) {
  const base = String(str || fallback || 'anonymous')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_');
  if (base.endsWith('.js') || base.endsWith('.mjs') || base.endsWith('.cjs')) return base;
  return `${base}.js`;
}

function extractSourceMappingURL(source) {
  if (!source) return null;
  const lineMatch = source.match(/\/\/[#@]\s*sourceMappingURL=([^\s]+)/);
  if (lineMatch) return lineMatch[1].trim();
  const blockMatch = source.match(/\/\*#\s*sourceMappingURL=([^*]+)\*\//);
  if (blockMatch) return blockMatch[1].trim();
  return null;
}

function stripSourceMappingURL(source) {
  return source.replace(/\/\/[#@]\s*sourceMappingURL=.*$/gm, '').replace(/\/\*#\s*sourceMappingURL=.*?\*\//g, '');
}

async function fetchText(url) {
  if (typeof fetch === 'function') {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    return await res.text();
  }
  const lib = url.startsWith('https://') ? https : http;
  return new Promise((resolve, reject) => {
    lib.get(url, (res) => {
      if (res.statusCode && res.statusCode >= 400) {
        reject(new Error(`HTTP ${res.statusCode}`));
        res.resume();
        return;
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
}

async function loadSourceMapFromSource(source, entryUrl) {
  const mapRef = extractSourceMappingURL(source);
  if (!mapRef) return { map: null, mapUrl: null };

  if (mapRef.startsWith('data:')) {
    const base64Match = mapRef.match(/base64,(.+)$/);
    if (!base64Match) return { map: null, mapUrl: null };
    const json = Buffer.from(base64Match[1], 'base64').toString('utf8');
    return { map: JSON.parse(json), mapUrl: 'inline' };
  }

  let mapUrl = mapRef;
  try {
    if (entryUrl) mapUrl = new URL(mapRef, entryUrl).toString();
  } catch (_) {
    // leave as-is
  }

  if (mapUrl.startsWith('file://')) {
    const mapPath = fileURLToPath(mapUrl);
    if (!fs.existsSync(mapPath)) return { map: null, mapUrl };
    const json = fs.readFileSync(mapPath, 'utf8');
    return { map: JSON.parse(json), mapUrl };
  }

  if (mapUrl.startsWith('http://') || mapUrl.startsWith('https://')) {
    const json = await fetchText(mapUrl);
    return { map: JSON.parse(json), mapUrl };
  }

  if (entryUrl && entryUrl.startsWith('file://')) {
    const basePath = path.dirname(fileURLToPath(entryUrl));
    const mapPath = path.resolve(basePath, mapRef);
    if (!fs.existsSync(mapPath)) return { map: null, mapUrl };
    const json = fs.readFileSync(mapPath, 'utf8');
    return { map: JSON.parse(json), mapUrl: mapPath };
  }

  return { map: null, mapUrl };
}

async function ensureSourcesContent(map, mapUrl, entryUrl) {
  if (!map || !Array.isArray(map.sources)) return map;
  if (Array.isArray(map.sourcesContent) && map.sourcesContent.length === map.sources.length) {
    return map;
  }

  const out = [];
  for (const src of map.sources) {
    let resolved = src;
    try {
      if (mapUrl && mapUrl !== 'inline') resolved = new URL(src, mapUrl).toString();
      else if (entryUrl) resolved = new URL(src, entryUrl).toString();
    } catch (_) {
      // keep as-is
    }

    try {
      if (resolved.startsWith('http://') || resolved.startsWith('https://')) {
        out.push(await fetchText(resolved));
      } else if (resolved.startsWith('file://')) {
        const p = fileURLToPath(resolved);
        out.push(fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
      } else {
        out.push(null);
      }
    } catch (_) {
      out.push(null);
    }
  }

  map.sourcesContent = out;
  return map;
}

function materializeSources(map) {
  if (!map || !Array.isArray(map.sources) || !Array.isArray(map.sourcesContent)) return;

  for (let i = 0; i < map.sources.length; i++) {
    const src = map.sources[i];
    const content = map.sourcesContent[i];
    if (!src || typeof content !== 'string') continue;

    const abs = path.isAbsolute(src)
      ? src
      : path.join(ROOT, '.coverage', src);
    const dir = path.dirname(abs);
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(abs)) {
      fs.writeFileSync(abs, content, 'utf8');
    }
  }
}

function toRegexList(str) {
  if (!str) return [];
  return str
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => new RegExp(s));
}

const includeMatchers = toRegexList(INCLUDE_SOURCES);
const excludeMatchers = [
  /\/node_modules\//i,
  /\\node_modules\\/i,
  /\/vendor\//i,
  /\\vendor\\/i,
  /\/vendors\//i,
  /\\vendors\\/i,
  /\/react\//i,
  /\\react\\/i,
  /stripe/i,
  ...toRegexList(EXCLUDE_SOURCES),
];

function shouldIncludeSource(p) {
  if (!p) return false;
  if (includeMatchers.length) {
    return includeMatchers.some((re) => re.test(p));
  }
  return !excludeMatchers.some((re) => re.test(p));
}

async function main() {
  if (/\s$/.test(ROOT)) {
    console.warn(
      `⚠️ Detected trailing whitespace in project path: ${fmtPath(ROOT)}. ` +
      'This is valid but can be confusing in logs/terminals.'
    );
  }

  const files = listJsonFiles(V8_DIR);
  if (!files.length) {
    console.error(`No coverage files found in ${fmtPath(V8_DIR)}. Run tests with COVERAGE=1.`);
    process.exit(1);
  }

  fs.mkdirSync(SRC_DIR, { recursive: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const coverageMap = createCoverageMap({});
  let anonIndex = 0;

  for (const file of files) {
    const raw = fs.readFileSync(file, 'utf8');
    let entries;
    try {
      entries = JSON.parse(raw);
    } catch (e) {
      console.warn(`Skipping unreadable coverage file: ${file}`);
      continue;
    }

    for (const entry of entries) {
      if (!entry || isSkippableUrl(entry.url) || !entry.source) continue;

      const rawSource = entry.source;
      let sourceMap = null;
      try {
        const loaded = await loadSourceMapFromSource(rawSource, entry.url);
        sourceMap = await ensureSourcesContent(loaded.map, loaded.mapUrl, entry.url);
        materializeSources(sourceMap);
      } catch (e) {
        console.warn(`Source map load failed for ${entry.url}: ${e?.message || e}`);
      }

      // If we couldn't load a map, strip it so v8-to-istanbul doesn't try to read from disk.
      const source = sourceMap ? rawSource : stripSourceMappingURL(rawSource);

      let scriptPath;
      try {
        if (entry.url.startsWith('file://')) {
          scriptPath = fileURLToPath(entry.url);
        } else if (entry.url.startsWith('http://') || entry.url.startsWith('https://')) {
          const u = new URL(entry.url);
          const safe = safeName(`${u.host}${u.pathname}`);
          scriptPath = path.join(SRC_DIR, safe);
          if (!fs.existsSync(scriptPath)) fs.writeFileSync(scriptPath, source);
        } else {
          const safe = safeName(entry.url, `anonymous_${anonIndex++}`);
          scriptPath = path.join(SRC_DIR, safe);
          if (!fs.existsSync(scriptPath)) fs.writeFileSync(scriptPath, source);
        }

        const sources = sourceMap
          ? { source, sourceMap: { sourcemap: sourceMap } }
          : { source };
        const converter = v8ToIstanbul(
          scriptPath,
          0,
          sources,
          (p) => !shouldIncludeSource(p)
        );
        await converter.load();
        converter.applyCoverage(entry.functions || []);
        coverageMap.merge(converter.toIstanbul());
      } catch (e) {
        console.warn(`Skipping ${entry.url}: ${e?.message || e}`);
      }
    }
  }

  const context = createContext({ dir: OUT_DIR, coverageMap });
  reports.create('text-summary').execute(context);
  reports.create('html').execute(context);
  reports.create('json-summary').execute(context);

  console.log(`Coverage report written to ${fmtPath(OUT_DIR)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
