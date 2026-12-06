// Builds doxlore.html: a log of the newest products and topics on doxlore.com,
// read from its public sitemap. Runs in GitHub Actions (Node 20+, no dependencies).
//
//   node scripts/build-doxlore-log.mjs            fetch https://doxlore.com/sitemap.xml
//   SITEMAP_FILE=path.xml node scripts/...        read a local file instead (testing)
//
// If the sitemap can't be fetched or parsed, the existing page is left as it is.

import { mkdir, readFile, writeFile } from 'node:fs/promises';

const SITE = 'https://doxlore.com';
const SITEMAP_URL = process.env.SITEMAP_URL || `${SITE}/sitemap.xml`;
const DATA_FILE = 'data/doxlore.json';
const PAGE_FILE = 'doxlore.html';
const ROOT_SITEMAP = 'sitemap.xml';
// Newest entries kept per type, so one busy type (each new product adds many
// comparison pairs) can't push the others off the page.
const MAX_PER_TYPE = { Topic: 120, Product: 100, Entity: 50, Comparison: 50 };
const MAX_OTHER = 50;
const MAX_SITEMAPS = 50;
const LANG = process.env.DOXLORE_LANG || 'en';

// Doxlore's sitemap index points at /sitemaps/<section>/sitemap/<lang>.xml.
// The section decides what a page is; sections not listed here (such as "other") are skipped.
const SECTIONS = { topics: 'Topic', catalog: 'Product', entities: 'Entity', compare: 'Comparison' };
function sectionOf(sitemapUrl) {
  const m = sitemapUrl.match(/\/sitemaps\/([^/]+)\/sitemap\/([^/.]+)\.xml$/i);
  if (!m) return { keep: true, type: null };            // unknown layout: keep, classify by URL path
  return { keep: m[2].toLowerCase() === LANG && m[1].toLowerCase() in SECTIONS, type: SECTIONS[m[1].toLowerCase()] };
}

// First path segment → label. Anything not listed falls back to a singular of the segment.
const TYPE_LABELS = {
  topic: 'Topic', topics: 'Topic', t: 'Topic', discussion: 'Topic', discussions: 'Topic',
  product: 'Product', products: 'Product', p: 'Product',
  brand: 'Brand', brands: 'Brand',
  franchise: 'Franchise', franchises: 'Franchise',
  tool: 'Tool', tools: 'Tool',
};
// Pages that are not products or topics.
const SKIP_SEGMENTS = new Set([
  'about', 'privacy', 'terms', 'contact', 'legal', 'takedown', 'login', 'signin', 'signup',
  'register', 'account', 'settings', 'search', 'faq', 'help', 'cookies', 'api', 'admin',
]);

const UA = 'Mozilla/5.0 (compatible; dev-henen-sitemap-log/1.0; +https://dev-henen.github.io/doxlore.html)';

async function getXml(url) {
  if (process.env.SITEMAP_FILE && url === SITEMAP_URL) return readFile(process.env.SITEMAP_FILE, 'utf8');
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/xml,text/xml;q=0.9,*/*;q=0.5' } });
  const body = await res.text();
  if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
  if (!/<(urlset|sitemapindex)[\s>]/i.test(body)) throw new Error(`${url} did not return a sitemap (blocked by a firewall?)`);
  return body;
}

const decode = (s) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim();
const tag = (block, name) => { const m = block.match(new RegExp(`<(?:\\w+:)?${name}>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'i')); return m ? decode(m[1]) : null; };
const blocks = (xml, name) => xml.match(new RegExp(`<(?:\\w+:)?${name}[\\s>][\\s\\S]*?</(?:\\w+:)?${name}>`, 'gi')) || [];

async function collect(url, seen = new Set(), type = null) {
  if (seen.has(url) || seen.size >= MAX_SITEMAPS) return [];
  seen.add(url);
  const xml = await getXml(url);
  if (/<(?:\w+:)?sitemapindex[\s>]/i.test(xml)) {
    const out = [];
    for (const b of blocks(xml, 'sitemap')) {
      const loc = tag(b, 'loc');
      if (!loc) continue;
      const sec = sectionOf(loc);
      if (sec.keep) out.push(...await collect(loc, seen, sec.type));
    }
    return out;
  }
  return blocks(xml, 'url').map((b) => ({ loc: tag(b, 'loc'), lastmod: tag(b, 'lastmod'), type })).filter((u) => u.loc);
}

function classify(loc, knownType) {
  let u;
  try { u = new URL(loc); } catch { return null; }
  if (!/(^|\.)doxlore\.com$/i.test(u.hostname)) return null;
  const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  // Ignore a leading language segment such as /en/ or /pt-br/.
  if (parts.length > 1 && /^[a-z]{2}(-[a-z]{2})?$/i.test(parts[0])) parts.shift();
  // Section sitemaps list /<section>/<slug> plus sub-pages such as /catalog/<slug>/specs
  // and /catalog/<slug>/price/<market>. Only the main page of each item is logged.
  if (knownType) return parts.length === 2 ? { type: knownType, title: titleFromSlug(parts[1]) } : null;
  if (parts.length < 2) return null; // home page and section indexes
  const seg = parts[0].toLowerCase();
  if (SKIP_SEGMENTS.has(seg)) return null;
  const type = TYPE_LABELS[seg] || (seg.charAt(0).toUpperCase() + seg.slice(1)).replace(/s$/, '');
  return { type, title: titleFromSlug(parts[parts.length - 1]) };
}

// Brand spellings and acronyms that plain capitalisation gets wrong.
const SPELLINGS = Object.fromEntries([
  'iPhone', 'iPad', 'iPod', 'iOS', 'iMac', 'macOS', 'MacBook', 'AirPods', 'AirTag', 'PlayStation', 'YouTube', 'TikTok',
  'WhatsApp', 'LinkedIn', 'PayPal', 'OnePlus', 'eBay', 'ChatGPT', 'OpenAI', 'DeepSeek', 'GoPro', 'DJI', 'LG', 'HP', 'BMW',
  'GTA', 'AI', 'TV', 'PC', 'PS', 'VR', 'AR', 'EV', 'SUV', 'USB', 'SSD', 'GPU', 'CPU', 'RAM', 'OLED', 'LCD', 'HDR', 'NFC',
  'SE', 'LTE', 'GPS', '5G', '4G', 'USB-C', 'HD', 'UHD', '4K', '8K', 'QLED', 'LED', 'ANC', 'NVMe', 'RTX', 'GTX', 'RGB', 'IPS', 'mAh', 'AMD', 'NVIDIA', 'MSI', 'ASUS', 'TCL', 'JBL', 'AKG',
  'UK', 'US', 'EU', 'NBA', 'NFL', 'FIFA', 'UFC', 'F1', 'MCU', 'DC', 'HBO', 'BBC', 'API', 'FAQ', 'XL', 'XS',
].map((w) => [w.toLowerCase(), w]));
const MINOR = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'vs', 'via', 'with']);

function titleFromSlug(slug) {
  const words = slug.replace(/\.[a-z0-9]+$/i, '').split(/[-_\s]+/).filter(Boolean);
  // Drop a trailing id such as "a1b2c3d4" or "1234567".
  if (words.length > 1 && /^(?=.*\d)[0-9a-f]{6,}$/i.test(words[words.length - 1])) words.pop();
  // Undo what slugging did to punctuation: "apple-s-iphone" was "Apple's iPhone",
  // "2-899" was "2,899" (a thousands group), "don-t" was "don't".
  for (let i = words.length - 1; i > 0; i -= 1) {
    const w = words[i].toLowerCase();
    if (['s', 't', 're', 've', 'll', 'd', 'm'].includes(w) && /[a-z]$/i.test(words[i - 1])) { words.splice(i - 1, 2, `${words[i - 1]}'${w}`); }
    else if (/^\d{3}$/.test(w) && /^\d{1,3}$/.test(words[i - 1])) { words.splice(i - 1, 2, `${words[i - 1]},${w}`); }
  }
  return words.map((raw, i) => {
    const w = raw.toLowerCase();
    const [base, suffix] = w.split("'");
    if (suffix !== undefined) return (SPELLINGS[base] || base.charAt(0).toUpperCase() + base.slice(1)) + "'" + suffix;
    if (SPELLINGS[w]) return SPELLINGS[w];
    if (i > 0 && MINOR.has(w)) return w;
    // Short letter+digit models such as ps5, s24, m3, rtx4090 read best in capitals.
    if (/^[a-z]{1,3}\d+[a-z]?$/.test(w)) return w.toUpperCase();
    return w.charAt(0).toUpperCase() + w.slice(1);
  }).join(' ') || slug;
}

const plural = (t) => (/y$/.test(t) ? `${t.slice(0, -1)}ies` : `${t}s`);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const day = (iso) => (iso || '').slice(0, 10);
const longDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

function render(items, updated) {
  const types = [...new Set(items.map((i) => i.type))].sort();
  const byDay = new Map();
  for (const it of items) {
    const d = day(it.date);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(it);
  }
  const groups = [...byDay].map(([d, list]) => `
    <section class="day">
      <h2><time datetime="${d}">${longDate(d)}</time></h2>
      <ol>
${list.map((it) => `        <li data-type="${esc(it.type)}"><span class="type t-${esc(it.type.toLowerCase())}">${esc(it.type)}</span><a href="${esc(it.loc)}">${esc(it.title)}</a></li>`).join('\n')}
      </ol>
    </section>`).join('\n');

  const itemList = {
    '@context': 'https://schema.org', '@type': 'ItemList', name: 'Newest on Doxlore',
    itemListElement: items.slice(0, 50).map((it, i) => ({ '@type': 'ListItem', position: i + 1, name: it.title, url: it.loc })),
  };

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Newest on Doxlore: products and topics log</title>
<meta name="description" content="A running log of the newest products, brands, comparisons and discussion topics added to Doxlore, updated automatically from the Doxlore sitemap.">
<meta name="robots" content="index, follow">
<link rel="canonical" href="https://dev-henen.github.io/doxlore.html">
<meta name="theme-color" content="#0d0f13">
<meta property="og:type" content="website">
<meta property="og:title" content="Newest on Doxlore: products and topics log">
<meta property="og:description" content="The newest products, brands and discussion topics on Doxlore, updated automatically.">
<meta property="og:url" content="https://dev-henen.github.io/doxlore.html">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%237cc4ff'/%3E%3Cpath d='M9 10h14M9 16h14M9 22h9' stroke='%2306121d' stroke-width='3' stroke-linecap='round'/%3E%3C/svg%3E">
<script type="application/ld+json">${JSON.stringify(itemList)}</script>
<style>
  :root{--bg:#0d0f13;--card:#161920;--text:#e6e8ec;--muted:#8e96a5;--accent:#7cc4ff}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--text);font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
  a{color:var(--accent);text-decoration:none}
  a:hover{text-decoration:underline}
  .wrap{max-width:760px;margin:0 auto;padding:0 20px}
  nav{display:flex;justify-content:space-between;align-items:center;height:56px}
  nav .brand{font-weight:600;color:var(--text)}
  nav ul{list-style:none;display:flex;gap:18px;margin:0;padding:0}
  nav ul a{color:var(--muted)}
  .hero{padding:40px 0 8px}
  h1{font-size:clamp(24px,4vw,32px);line-height:1.2;margin:0 0 8px;font-weight:650}
  .lead{color:var(--muted);margin:0 0 6px}
  .stamp{color:#6f7787;font-size:13px;margin:0 0 18px}
  .filters{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 8px}
  .filters button{background:var(--card);color:var(--muted);border:0;border-radius:6px;padding:6px 12px;font:inherit;font-size:13px;cursor:pointer}
  .filters button[aria-pressed="true"]{background:var(--accent);color:#06121d;font-weight:600}
  .day{padding:14px 0 4px}
  .day h2{font-size:13px;font-weight:600;color:var(--muted);margin:0 0 8px;text-transform:uppercase;letter-spacing:.04em}
  ol{list-style:none;margin:0;padding:0;background:var(--card);border-radius:8px}
  ol li{display:flex;align-items:center;gap:12px;padding:10px 14px}
  ol li+li{box-shadow:0 -1px 0 rgba(255,255,255,.04)}
  li a{color:var(--text)}
  .type{flex:none;font-size:11px;font-weight:600;padding:2px 8px;border-radius:4px;background:rgba(124,196,255,.12);color:var(--accent);min-width:88px;text-align:center}
  .t-topic{background:rgba(182,156,255,.14);color:#c7b6ff}
  .t-product{background:rgba(124,196,255,.12);color:var(--accent)}
  .t-entity{background:rgba(126,231,170,.12);color:#8fe3b4}
  .t-brand{background:rgba(126,231,170,.12);color:#8fe3b4}
  .t-comparison{background:rgba(255,196,124,.12);color:#ffc98a}
  .empty{background:var(--card);border-radius:8px;padding:18px;color:var(--muted)}
  footer{color:var(--muted);padding:24px 0;margin-top:16px;font-size:13px}
  footer .wrap{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
  footer .repo{display:inline-flex;align-items:center;gap:5px;color:var(--muted)}
</style>
</head>
<body>
<header>
  <div class="wrap">
    <nav aria-label="Main">
      <a class="brand" href="./">Projects</a>
      <ul>
        <li><a href="./#products">Products</a></li>
        <li><a href="./#open-source">Open source</a></li>
        <li><a href="doxlore.html" aria-current="page">Doxlore log</a></li>
      </ul>
    </nav>
  </div>
</header>

<main class="wrap">
  <section class="hero">
    <h1>Newest on Doxlore</h1>
    <p class="lead">A running log of the products, brands, comparisons and topics most recently added or updated on <a href="https://doxlore.com">Doxlore</a>, where people argue about the things they own and a daily AI summary shows every side.</p>
    <p class="stamp">${updated ? `Updated <time datetime="${updated}">${longDate(day(updated))}</time> from the Doxlore sitemap · ${items.length} entries` : 'Waiting for the first update from the Doxlore sitemap.'}</p>
${types.length > 1 ? `    <div class="filters" role="group" aria-label="Filter by type">
      <button type="button" aria-pressed="true" data-f="">All</button>
${types.map((t) => `      <button type="button" aria-pressed="false" data-f="${esc(t)}">${esc(plural(t))}</button>`).join('\n')}
    </div>` : ''}
  </section>
${items.length ? groups : '  <p class="empty">No entries yet. This page fills in automatically once the Doxlore sitemap has been read. Meanwhile, <a href="https://doxlore.com">browse Doxlore</a>.</p>'}
</main>

<footer>
  <div class="wrap">
    <span><a href="https://doxlore.com">Doxlore</a> · <a href="https://dev-henen.github.io/videditbridge/index.html">VideditBridge</a> · <a href="./">All projects</a></span>
    <a class="repo" href="https://github.com/dev-henen/dev-henen.github.io"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/></svg>Source on GitHub</a>
  </div>
</footer>
<script>
  document.querySelectorAll('.filters button').forEach(function (b) {
    b.addEventListener('click', function () {
      var f = b.dataset.f;
      document.querySelectorAll('.filters button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      document.querySelectorAll('li[data-type]').forEach(function (li) { li.hidden = !!f && li.dataset.type !== f; });
      document.querySelectorAll('.day').forEach(function (s) { s.hidden = !s.querySelector('li:not([hidden])'); });
    });
  });
</script>
</body>
</html>
`;
}

async function updateRootSitemap(dateIso) {
  let xml;
  try { xml = await readFile(ROOT_SITEMAP, 'utf8'); } catch { return; }
  const entry = /<url>\s*<loc>https:\/\/dev-henen\.github\.io\/doxlore\.html<\/loc>[\s\S]*?<\/url>/;
  const fresh = `<url>\n    <loc>https://dev-henen.github.io/doxlore.html</loc>\n    <lastmod>${dateIso}</lastmod>\n    <changefreq>daily</changefreq>\n    <priority>0.8</priority>\n  </url>`;
  xml = entry.test(xml) ? xml.replace(entry, fresh) : xml.replace('</urlset>', `  ${fresh}\n</urlset>`);
  await writeFile(ROOT_SITEMAP, xml);
}

async function main() {
  if (process.env.PLACEHOLDER) { await writeFile(PAGE_FILE, render([], null)); return; }

  let store = { firstSeen: {} };
  try { store = JSON.parse(await readFile(DATA_FILE, 'utf8')); } catch { /* first run */ }

  let urls;
  try {
    urls = await collect(SITEMAP_URL);
  } catch (err) {
    console.warn(`Could not read the Doxlore sitemap: ${err.message}`);
    console.warn('Leaving the page unchanged.');
    if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, `⚠️ Could not read the Doxlore sitemap: ${err.message}\n`, { flag: 'a' });
    return;
  }

  const now = new Date().toISOString();
  const items = [];
  for (const { loc, lastmod, type } of urls) {
    const c = classify(loc, type);
    if (!c) continue;
    store.firstSeen[loc] ||= now;
    const date = (lastmod && !Number.isNaN(Date.parse(lastmod))) ? new Date(lastmod).toISOString() : store.firstSeen[loc];
    items.push({ loc, ...c, date });
  }
  items.sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
  const taken = {};
  const top = items.filter((it) => {
    taken[it.type] = (taken[it.type] || 0) + 1;
    return taken[it.type] <= (MAX_PER_TYPE[it.type] ?? MAX_OTHER);
  });

  // Only rewrite files when the list itself changed, so the bot doesn't commit every run.
  const signature = JSON.stringify(top.map((i) => [i.loc, i.date, i.type, i.title]));
  if (store.signature === signature && !process.env.FORCE) { console.log(`No changes (${top.length} entries).`); return; }

  store.signature = signature;
  store.updated = now;
  await writeFile(PAGE_FILE, render(top, now));
  await mkdir('data', { recursive: true });
  await writeFile(DATA_FILE, JSON.stringify(store, null, 2) + '\n');
  await updateRootSitemap(day(now));
  console.log(`Wrote ${PAGE_FILE} with ${top.length} of ${items.length} entries from ${urls.length} sitemap URLs.`);
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
