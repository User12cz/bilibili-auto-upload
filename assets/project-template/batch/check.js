// 平台证据：本轮 70 条是否已提交，且为立即发布（dtime=0、state 为已发布/审核中、ptime 存在）。
// 接口异常（412 风控）时绝不覆盖 remaining.json，避免把错误清单写进去导致重投。
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const PROJ = path.join(__dirname, '..', '..');
const { resolveProfileDir, browserLaunchOptions } = require(path.join(PROJ, 'lib/config'));
const BASE = JSON.parse(fs.readFileSync(path.join(PROJ, 'config.json'), 'utf8'));
const OV = JSON.parse(fs.readFileSync(path.join(PROJ, 'accounts/account2.json'), 'utf8'));
const plan = require('./plan.json').plan;

const norm = (s) => String(s || '').replace(/[®™©]/g, '').replace(/\s+/g, '')
  .replace(/[：:·・\-—_]/g, '').toLowerCase();

(async () => {
  const cfg = { ...BASE, ...OV, _account: 'account2' };
  const ctx = await chromium.launchPersistentContext(
    resolveProfileDir(cfg), browserLaunchOptions(cfg, { headless: true, viewport: { width: 1500, height: 950 } })
  );
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://member.bilibili.com/platform/home', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const rows = [];
  let total = 0;
  for (let pn = 1; pn <= 12; pn++) {
    let j = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      j = await page.evaluate(async (pn) => {
        const u = `https://member.bilibili.com/x/web/archives?status=is_pubing,pubed,not_pubed&pn=${pn}&ps=100&coop=1&interactive=1`;
        const r = await fetch(u, { credentials: 'include', headers: { Accept: 'application/json, text/plain, */*' } });
        const txt = await r.text();
        try { return JSON.parse(txt); } catch (e) { return { code: -1, message: '接口返回非 JSON' }; }
      }, pn).catch(() => null);
      if (j && j.code === 0) break;
      console.log(`  列表接口 pn=${pn} 第 ${attempt + 1} 次异常 code=${j && j.code}，等待后重试`);
      await new Promise((s) => setTimeout(s, 5000));
    }
    if (!j || j.code !== 0) { console.log('列表接口异常', j && j.code, j && j.message); break; }
    const list = (j.data && j.data.arc_audits) || [];
    if (!list.length) break;
    for (const a of list) {
      const x = a.Archive || a;
      rows.push({ title: x.title, bvid: x.bvid, cover: x.cover, ab: x.is_ab_cover,
        state: x.state, dtime: x.dtime, ptime: x.ptime });
    }
    total = (j.data && j.data.page && j.data.page.count) || 0;
    if (rows.length >= total) break;
    // B 站列表上限 1000 条，本轮 70 条都齐了也停，避免无谓翻页触发风控。
    if (rows.length >= 1000) break;
    if (plan.every((p) => rows.some((r) => norm(r.title) === norm(p.title)))) break;
  }
  await ctx.close();

  if (!rows.length) {
    console.error('未取到任何平台稿件（可能 412 风控），本次不写 remaining.json，保留上一份清单。');
    process.exit(3);
  }

  const byNorm = new Map();
  rows.forEach((r) => { if (!byNorm.has(norm(r.title))) byNorm.set(norm(r.title), r); });
  const submitted = [], remaining = [];
  for (const p of plan) {
    const r = byNorm.get(norm(p.title));
    if (r) submitted.push({ ...p, bvid: r.bvid, coverUrl: r.cover, ab: r.ab,
      state: r.state, dtime: r.dtime, ptime: r.ptime });
    else remaining.push(p);
  }
  const byPerson = {}, remBy = {};
  submitted.forEach((p) => { byPerson[p.person] = (byPerson[p.person] || 0) + 1; });
  remaining.forEach((p) => { remBy[p.person] = (remBy[p.person] || 0) + 1; });
  // 立即发布口径：dtime=0、state 为已发布/审核中、ptime 存在。
  const isImmediate = (p) => [0, -1, -30].includes(Number(p.state))
    && Number(p.dtime || 0) === 0 && Number(p.ptime || 0) > 0;
  const timingOk = submitted.filter(isImmediate);
  const timingBad = submitted.filter((p) => !isImmediate(p));

  console.log(`平台稿件总数 ${total}（抓取 ${rows.length}） | 本轮 ${plan.length} 条已提交 ${submitted.length} | 待提交 ${remaining.length}`);
  console.log('已提交按人名:', JSON.stringify(byPerson));
  console.log('待提交按人名:', JSON.stringify(remBy));
  console.log(`逐条立即发布核验正确 ${timingOk.length}/${submitted.length} | 异常 ${timingBad.length}`);
  timingBad.slice(0, 8).forEach((p) => console.log(`   异常: ${p.title} 实际 state=${p.state} dtime=${p.dtime} ptime=${p.ptime}`));
  fs.writeFileSync(path.join(__dirname, 'remaining.json'), JSON.stringify({
    at: new Date().toLocaleString('zh-CN'), total, submitted: submitted.length,
    remaining, byPerson, remBy, timingOk: timingOk.length,
    timingBad: timingBad.map((p) => p.title), submittedRows: submitted,
  }, null, 2), 'utf8');
  console.log('剩余清单已写入 remaining.json');
})().catch((e) => { console.error('失败:', e); process.exit(1); });
