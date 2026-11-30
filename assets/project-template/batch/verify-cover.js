// 平台证据：抓回本轮 70 条（立即发布）的 Archive.cover 并下载，供 verify.py 与本地 png 做像素比对。
// 含 412 风控重试；抓回条数明显不完整或命中不齐时不写报告，避免覆盖成错误结论。
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const PROJ = path.join(__dirname, '..', '..');
const { loadConfig, resolveProfileDir, browserLaunchOptions } = require(path.join(PROJ, 'lib/config'));

const cfg = loadConfig(['--account', 'account2']);
const OUT = path.join(__dirname, 'verify-all');
const REPORT = path.join(__dirname, 'final-covers.json');
const { plan } = require('./plan.json');
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT, { recursive: true });

const norm = (s) => String(s || '').replace(/[®™©]/g, '').replace(/\s+/g, '')
  .replace(/[：:·・\-—_]/g, '').toLowerCase();
const wanted = new Set(plan.map((p) => norm(p.title)));

async function listPage(page, pn) {
  for (let i = 0; i < 5; i++) {
    const j = await page.evaluate(async (pn) => {
      const u = `https://member.bilibili.com/x/web/archives?status=is_pubing,pubed,not_pubed&pn=${pn}&ps=100&coop=1&interactive=1`;
      const r = await fetch(u, { credentials: 'include', headers: { Accept: 'application/json, text/plain, */*' } });
      const t = await r.text();
      try { return JSON.parse(t); } catch (e) { return { code: -1, message: '接口返回非 JSON' }; }
    }, pn).catch(() => null);
    if (j && j.code === 0) return j;
    await new Promise((s) => setTimeout(s, 5000));
  }
  return null;
}

(async () => {
  const ctx = await chromium.launchPersistentContext(
    resolveProfileDir(cfg), browserLaunchOptions(cfg, { headless: true, viewport: { width: 1500, height: 950 } })
  );
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://member.bilibili.com/platform/home', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1500);

  const hits = [];
  const seen = new Set();
  let total = 0, pages = 0;
  for (let pn = 1; pn <= 12; pn++) {
    const j = await listPage(page, pn);
    if (!j) { console.log('列表接口异常 pn=' + pn); break; }
    const list = (j.data && j.data.arc_audits) || [];
    if (!list.length) break;
    pages++;
    total = (j.data && j.data.page && j.data.page.count) || 0;
    for (const a of list) {
      const x = a.Archive || a;
      if (!wanted.has(norm(x.title)) || seen.has(x.bvid)) continue;
      seen.add(x.bvid);
      hits.push({ bvid: x.bvid, aid: x.aid, title: x.title, cover: x.cover,
        ab: x.is_ab_cover, state: x.state, dtime: x.dtime, ptime: x.ptime });
    }
    if (hits.length >= plan.length) break;
  }
  console.log('平台稿件总数', total, '| 翻页', pages, '| 命中本轮', hits.length, '/', plan.length);
  await ctx.close();
  if (hits.length < plan.length) {
    console.error('命中不齐（可能 412 风控或稿件仍在审核），本次不写 final-covers.json。');
    process.exit(3);
  }

  const ctx2 = await chromium.launchPersistentContext(
    resolveProfileDir(cfg), browserLaunchOptions(cfg, { headless: true, viewport: { width: 1500, height: 950 } })
  );
  const p2 = ctx2.pages()[0] || (await ctx2.newPage());
  const rows = [];
  for (const a of hits) {
    let hasImage = false;
    if (a.cover) {
      try {
        const b64 = await p2.evaluate(async (u) => {
          const r = await fetch(String(u).replace(/^http:/, 'https:'));
          const bytes = new Uint8Array(await r.arrayBuffer());
          let bin = '';
          for (let k = 0; k < bytes.length; k++) bin += String.fromCharCode(bytes[k]);
          return btoa(bin);
        }, a.cover);
        fs.writeFileSync(path.join(OUT, `${a.bvid}.jpg`), Buffer.from(b64, 'base64'));
        hasImage = true;
      } catch (e) { console.log('  取图失败', a.bvid, e.message); }
    }
    rows.push({ ...a, hasImage });
  }
  await ctx2.close();
  fs.writeFileSync(REPORT, JSON.stringify(rows, null, 2), 'utf8');
  console.log('已下载封面', rows.filter((x) => x.hasImage).length, '/', rows.length);
})().catch((e) => { console.error('失败:', e.message); process.exit(1); });
