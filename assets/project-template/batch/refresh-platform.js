// 台账平台快照刷新：抓回平台列表 + 合并本轮 70 条平台证据，按 bvid 覆盖已有行、新稿追加。
// 11-26 为立即发布，本轮稿件不按 dtime 过滤，按本轮 remaining.json 的 bvid 集合核对。
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const PROJ = path.join(__dirname, '..', '..');
const { resolveProfileDir, browserLaunchOptions } = require(path.join(PROJ, 'lib/config'));
const BASE = JSON.parse(fs.readFileSync(path.join(PROJ, 'config.json'), 'utf8'));
const OV = JSON.parse(fs.readFileSync(path.join(PROJ, 'accounts/account2.json'), 'utf8'));
const SNAP = path.join(PROJ, '.tmp/inventory/platform-all.json');
const d = new Date(); const tag = String(d.getFullYear())+String(d.getMonth()+1).padStart(2,'0')+String(d.getDate()).padStart(2,'0');
const BACKUP = SNAP + '.bak-' + tag;
const CHK = path.join(__dirname, 'remaining.json');

const norm = (s) => String(s || '').replace(/[®™©]/g, '').replace(/\s+/g, '')
  .replace(/[：:·・\-—_]/g, '').toLowerCase();

(async () => {
  const old = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
  if (!fs.existsSync(BACKUP)) fs.copyFileSync(SNAP, BACKUP);
  const cfg = { ...BASE, ...OV, _account: 'account2' };
  const ctx = await chromium.launchPersistentContext(
    resolveProfileDir(cfg), browserLaunchOptions(cfg, { headless: true, viewport: { width: 1500, height: 950 } })
  );
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://member.bilibili.com/platform/home', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1500);

  const fresh = [];
  let total = old.total || 0;
  for (let pn = 1; pn <= 12; pn++) {
    let j = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      j = await page.evaluate(async (pn) => {
        const u = `https://member.bilibili.com/x/web/archives?status=is_pubing,pubed,not_pubed&pn=${pn}&ps=100&coop=1&interactive=1`;
        const r = await fetch(u, { credentials: 'include', headers: { Accept: 'application/json, text/plain, */*' } });
        const t = await r.text();
        try { return JSON.parse(t); } catch (e) { return { code: -1, message: '接口返回非 JSON' }; }
      }, pn).catch(() => null);
      if (j && j.code === 0) break;
      console.log(`  pn=${pn} 第 ${attempt + 1} 次异常 code=${j && j.code}，重试`);
      await new Promise((s) => setTimeout(s, 5000));
    }
    if (!j || j.code !== 0) { console.log('列表接口异常，停止翻页'); break; }
    const list = (j.data && j.data.arc_audits) || [];
    if (!list.length) break;
    for (const a of list) {
      const x = a.Archive || a;
      fresh.push({ bvid: x.bvid, aid: x.aid, title: x.title, cover: x.cover,
        state: x.state, stateDesc: x.state_desc || x.stateDesc || '',
        dtime: x.dtime, ptime: x.ptime, ctime: x.ctime, ab: x.is_ab_cover });
    }
    total = (j.data && j.data.page && j.data.page.count) || total;
    if (fresh.length >= 1000) break;
  }
  await ctx.close();
  if (!fresh.length) { console.error('未抓到任何平台稿件，本次不写快照'); process.exit(3); }
  console.log('平台稿件总数', total, '| 本轮抓回', fresh.length);

  const chk = JSON.parse(fs.readFileSync(CHK, 'utf8'));
  const fromCheck = (chk.submittedRows || []).map((r) => ({
    bvid: r.bvid, title: r.title, cover: r.coverUrl, state: r.state, stateDesc: '',
    dtime: r.dtime, ptime: r.ptime, ctime: '', ab: r.ab,
  }));

  const merged = new Map();
  for (const r of old.rows) if (r.bvid) merged.set(r.bvid, r);
  for (const r of fresh) if (r.bvid) merged.set(r.bvid, { ...(merged.get(r.bvid) || {}), ...r });
  for (const r of fromCheck) if (r.bvid) merged.set(r.bvid, { ...(merged.get(r.bvid) || {}), ...r });
  const rows = [...merged.values()];
  const byTitle = new Map();
  for (const r of rows) if (!byTitle.has(norm(r.title))) byTitle.set(norm(r.title), r);
  const titleSet = new Set(byTitle.keys());

  fs.writeFileSync(SNAP, JSON.stringify({
    at: new Date().toLocaleString('zh-CN') + ' 合并快照（11-26 本轮 70 条立即发布稿平台证据）',
    total, rows,
  }, null, 2), 'utf8');
  const byState = {};
  rows.forEach((r) => { byState[r.state] = (byState[r.state] || 0) + 1; });
  const bvSet = new Set(fromCheck.map((r) => r.bvid));
  const inSnap = rows.filter((r) => bvSet.has(r.bvid));
  const plan = require('./plan.json').plan;
  const missing = plan.filter((p) => !titleSet.has(norm(p.title))).map((p) => p.title);
  console.log('快照行数', rows.length, '| 不同标题', titleSet.size, '| state 分布', JSON.stringify(byState));
  console.log('本轮立即发布稿在快照中', inSnap.length, '/', plan.length, '| 快照中缺本轮标题', missing.length);
  if (missing.length) { missing.slice(0, 5).forEach((t) => console.log('  缺:', t)); process.exit(4); }
  console.log('已写出', SNAP, '（原快照备份', BACKUP, '）');
})().catch((e) => { console.error('失败:', e); process.exit(1); });
