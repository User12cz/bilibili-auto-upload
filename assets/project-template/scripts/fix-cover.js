#!/usr/bin/env node
/**
 * 批量把已发布稿件的封面换成本地指定图片。
 * 完整说明见 references/cover-replacement.md。
 *
 * 三种封面状态（普通 / 封面定向分发 / 封面 PK 测试中）自动分流，
 * 逐条用平台 archive.cover 核验，带断点续跑与 -702 限流治理。
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { ROOT, loadConfig, resolveProfileDir, browserLaunchOptions } = require('../lib/config');

const argv = process.argv.slice(2);
const cfg = loadConfig(argv);
const getArg = (k, def) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def; };
const has = (k) => argv.includes(k);
const num = (k, def) => { const v = parseInt(getArg(k, String(def)), 10); return Number.isFinite(v) ? v : def; };
const fromRoot = (p) => (path.isAbsolute(p) ? p : path.resolve(ROOT, p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TARGETS = fromRoot(getArg('--targets', 'data/cover-targets.json'));
const STATE = fromRoot(getArg('--state', 'data/cover-fix-state.json'));
const REPORT = fromRoot(getArg('--report', 'data/cover-verify-report.json'));
const LOG_DIR = fromRoot(cfg.logDir || './logs');
const LOG = path.join(LOG_DIR, 'cover-fix.log');

const BUILD = has('--build');
const VERIFY = has('--verify');
const CHECK_MISSING = has('--check-missing');
const DRY = has('--dry');
const COVERS_ROOT = getArg('--covers', '');
const KEYWORD = getArg('--keyword', '');
const ONLY_BVID = getArg('--bvid', '');
const LIMIT = num('--limit', 999);
const GAP = num('--gap', 15000);
const BATCH_SIZE = num('--batch-size', 10);
const BATCH_REST = num('--batch-rest', 120000);
const WAIT_RATE = has('--wait-rate');
const RATE_GUARD = has('--rate-guard');
const CHECK_EVERY = num('--check-every', 90000);
const MAX_WAIT_MIN = num('--max-wait', 120);
const MAX_PAGES = num('--pages', 700);

function log(...a) {
  const s = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  console.log(s);
  try { fs.mkdirSync(LOG_DIR, { recursive: true }); fs.appendFileSync(LOG, s + '\n', 'utf8'); } catch (e) {}
}
const stamp = () => new Date().toLocaleString('zh-CN', { hour12: false });
function loadState() {
  if (!fs.existsSync(STATE)) return { done: {}, failed: {} };
  const s = JSON.parse(fs.readFileSync(STATE, 'utf8'));
  return { done: s.done || {}, failed: s.failed || {} };
}
function saveState(s) {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify(s, null, 2), 'utf8');
}

/** 与 lib/items.js 的标题归一化保持一致；品牌前缀按实际素材改名 */
function norm(s) {
  return String(s || '')
    .replace(/\.00_\d+_\d+_\d+.*$/i, '')
    .replace(/[®™©]/g, '')
    .replace(/\s+/g, '')
    .replace(/[：:·・\-—_]/g, '')
    .toLowerCase()
    .replace(/^sandvikcoromant/, '');
}
const hashOf = (u) => { const m = String(u || '').match(/\/([0-9a-f]{32,})\.(jpg|png|webp)/i); return m ? m[1] : null; };

async function fetchArchives(page, keyword) {
  const all = [];
  let pn = 1, total = null;
  while (pn <= MAX_PAGES) {
    const j = await page.evaluate(async ({ pn, keyword }) => {
      const u = `https://member.bilibili.com/x/web/archives?status=is_pubing,pubed,not_pubed&pn=${pn}&ps=100&coop=1&interactive=1${keyword ? '&keyword=' + encodeURIComponent(keyword) : ''}`;
      const r = await fetch(u, { credentials: 'include' });
      return await r.json();
    }, { pn, keyword });
    if (!j || j.code !== 0) { log('  列表接口异常 page=' + pn, j && j.message); break; }
    if (total === null) { total = (j.data && j.data.page && j.data.page.count) || 0; log('  平台稿件总数:', total); }
    const list = (j.data && j.data.arc_audits) || [];
    if (!list.length) break;
    for (const a of list) {
      const x = a.Archive || a;
      all.push({ bvid: x.bvid, aid: x.aid, title: x.title, cover: x.cover, ab: x.is_ab_cover, state: x.state });
    }
    if (total && all.length >= total) break;
    pn++;
    await sleep(150);
  }
  log('  取回稿件:', all.length, '（分页到', pn, '页）');
  return all;
}

function scanCovers(root) {
  const out = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p, rel ? rel + '/' + e.name : e.name); continue; }
      if (!/\.(png|jpe?g)$/i.test(e.name)) continue;
      const base = e.name.replace(/\.[^.]+$/, '').replace(/\.00_\d+_\d+_\d+.*$/i, '');
      out.push({ key: norm(base), title: base, cover: p, dir: rel || path.basename(root) });
    }
  };
  if (!fs.existsSync(root)) throw new Error('封面根目录不存在：' + root);
  walk(root, '');
  return out;
}

async function doBuild(page) {
  if (!COVERS_ROOT) throw new Error('--build 需要 --covers <素材根目录>');
  const covers = scanCovers(COVERS_ROOT);
  const byKey = new Map();
  for (const c of covers) if (!byKey.has(c.key)) byKey.set(c.key, c);
  log('本地封面:', covers.length, '个，去重键:', byKey.size);

  const archives = await fetchArchives(page, KEYWORD);
  const targets = [];
  const used = new Set();
  for (const a of archives) {
    const c = byKey.get(norm(a.title));
    if (!c) continue;
    used.add(c.cover);
    targets.push({ bvid: a.bvid, aid: a.aid, title: a.title, ab: a.ab, cover: a.cover, local: c.cover, dir: c.dir });
  }
  fs.mkdirSync(path.dirname(TARGETS), { recursive: true });
  fs.writeFileSync(TARGETS, JSON.stringify(targets, null, 2), 'utf8');
  const missed = archives.filter((a) => !byKey.has(norm(a.title)));
  log('匹配到封面的稿件:', targets.length, '| ab=1:', targets.filter((x) => x.ab === 1).length);
  log('未匹配稿件:', missed.length, '| 未使用封面:', covers.filter((c) => !used.has(c.cover)).length);
  log('目标清单已写入:', TARGETS);
  log('提示：改名版需按批次相邻关系人工确认后补进清单，并在报告里标注。');
}

/** 投稿前检查：每个视频是否都有同名封面（对应 SKILL.md「封面铁律」第 1 条） */
function doCheckMissing() {
  if (!COVERS_ROOT) throw new Error('--check-missing 需要 --covers <素材根目录>');
  const covers = scanCovers(COVERS_ROOT);
  const keys = new Set(covers.map((c) => c.key));
  const VID = /\.(mp4|mov|mkv|avi|flv|wmv|m4v)$/i;
  // 只检查「批次目录」里的成片 mp4：封面所在目录 ∪ 根目录的一级子目录。
  // 不再递归到「原视频 / raw / source」等二级目录，那些是原始素材，不是投稿件。
  const dirs = new Set(covers.map((c) => path.dirname(c.cover)));
  for (const e of fs.readdirSync(COVERS_ROOT, { withFileTypes: true })) {
    if (e.isDirectory()) dirs.add(path.join(COVERS_ROOT, e.name));
  }
  const videos = [], missing = [];
  for (const d of dirs) {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { continue; }
    for (const e of entries) {
      if (e.isDirectory() || !VID.test(e.name)) continue;
      const p = path.join(d, e.name);
      videos.push(p);
      if (!keys.has(norm(e.name.replace(/\.[^.]+$/, '')))) missing.push(p);
    }
  }
  log('=== 投稿前封面检查 ===');
  log('成片视频数:', videos.length, '| 本地封面数:', covers.length, '| 缺封面:', missing.length);
  missing.forEach((p) => log('  [缺封面] ' + p));
  const out = fromRoot(getArg('--missing-report', 'data/missing-covers.json'));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(missing, null, 2), 'utf8');
  log('缺封面清单:', out);
  if (missing.length) {
    log('结论：存在缺封面条目，按「封面铁律」不得投稿，先补齐 png 再跑。');
    process.exitCode = 2;
  } else {
    log('结论：封面齐全，可以投稿。');
  }
}

async function clickText(page, text, exact = true) {
  const loc = page.getByText(text, { exact });
  const n = await loc.count().catch(() => 0);
  for (let i = n - 1; i >= 0; i--) {
    const el = loc.nth(i);
    if (await el.isVisible().catch(() => false)) {
      await el.click({ force: true, timeout: 6000 }).catch(() => {});
      return true;
    }
  }
  return false;
}
async function imageInputIndex(page) {
  const accepts = await page.evaluate(() =>
    [...document.querySelectorAll('input[type=file]')].map((e) => e.getAttribute('accept') || ''));
  return accepts.findIndex((a) => /image/i.test(a));
}
async function waitFor(page, fn, timeout, desc) {
  try { await page.waitForFunction(fn, null, { timeout, polling: 200 }); return true; }
  catch (e) { log('  [等待超时] ' + desc); return false; }
}

async function fixOne(ctx, t) {
  const page = await ctx.newPage();
  const urls = [];
  page.on('response', async (r) => {
    if (/x\/vu\/web\/cover\/up/i.test(r.url())) {
      try { const j = await r.json(); if (j && j.code === 0 && j.data && j.data.url) urls.push(j.data.url); } catch (e) {}
    }
  });
  try {
    await page.goto(`https://member.bilibili.com/platform/upload/video/frame?type=edit&bvid=${t.bvid}`,
      { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await page.locator('.cover-module-main .cover-img').first().waitFor({ state: 'attached', timeout: 25000 });
    await page.waitForTimeout(1200);

    const hasPk = (await page.locator('.cover-module-pk .cover-img').count().catch(() => 0)) > 0;
    const abFlow = hasPk || t.ab === 1;
    const isTesting = await page.evaluate(() => (document.body.innerText || '').includes('终止测试'));

    if (isTesting) {
      // 状态三：封面 PK 测试中 → 终止测试 → 确定推全 → 封面解锁
      await clickText(page, '终止测试');
      await page.waitForTimeout(1200);
      await clickText(page, '确定推全');
      await page.waitForTimeout(2500);
      await page.locator('.cover-module-main .cover-img').first().click({ force: true }).catch(() => {});
      await page.waitForTimeout(1200);
    } else {
      // 状态一（普通）/ 状态二（封面定向分发）
      await page.locator('.cover-module-main .cover-img').first().click({ force: true }).catch(() => {});
      await page.waitForTimeout(900);
      if (abFlow && await clickText(page, '确定推全')) {
        await waitFor(page, () => (document.body.innerText || '').includes('已下线'), 10000, '主封面已下线');
        await page.waitForTimeout(600);
      }
    }

    let idx = await imageInputIndex(page);
    if (idx < 0 && hasPk) {
      const pk = page.locator('.cover-module-pk .cover-img').first();
      await pk.hover({ force: true }).catch(() => {});
      await page.waitForTimeout(500);
      const eb = page.locator('span.edit-text').filter({ hasText: '封面设置' }).first();
      if (await eb.count() && await eb.isVisible().catch(() => false)) await eb.click({ force: true }).catch(() => {});
      else await pk.click({ force: true }).catch(() => {});
      await page.waitForTimeout(900);
      for (const k of ['确定', '确认']) { if (await clickText(page, k)) { await page.waitForTimeout(1200); break; } }
      await waitFor(page, () => [...document.querySelectorAll('input[type=file]')]
        .some((e) => /image/i.test(e.getAttribute('accept') || '')), 10000, '图片 input 出现');
      idx = await imageInputIndex(page);
    }
    if (idx < 0) throw new Error('找不到图片上传控件');
    if (DRY) return { ok: false, dry: true, note: 'dry 停在上传前' };
    if (!fs.existsSync(t.local)) throw new Error('本地封面不存在：' + t.local);

    await page.locator('input[type=file]').nth(idx).setInputFiles(t.local);
    await waitFor(page, () => (document.body.innerText || '').includes('封面制作'), 10000, '封面制作弹窗');
    await page.waitForTimeout(1800);
    if (!await clickText(page, '完成')) throw new Error('未找到「完成」按钮');
    for (let i = 0; i < 30 && !urls.length; i++) await page.waitForTimeout(500);
    if (!urls.length) throw new Error('封面上传接口未返回 URL');
    await page.waitForTimeout(800);

    const submit = page.locator('.submit-add').first();
    if (await submit.count()) await submit.click({ force: true }).catch(() => {});
    else if (!await clickText(page, '立即投稿')) throw new Error('未找到「立即投稿」');
    if (!await waitFor(page, () => /稿件投递成功|投稿成功|提交成功/.test(document.body.innerText || ''), 20000, '稿件投递成功'))
      throw new Error('未捕捉到投稿成功提示');

    // 平台证据：archive.cover 的 hash 必须命中本次 cover/up 返回的 URL
    let cover = null, verified = false;
    for (let k = 0; k < 3 && !verified; k++) {
      await page.waitForTimeout(1200);
      cover = await page.evaluate(async (bvid) => {
        const r = await fetch(`https://member.bilibili.com/x/vupre/web/archive/view?topic_grey=1&bvid=${bvid}`, { credentials: 'include' });
        const j = await r.json();
        return (j && j.data && j.data.archive && j.data.archive.cover) || null;
      }, t.bvid).catch(() => null);
      const h = hashOf(cover);
      verified = !!h && urls.some((u) => u.includes(h));
    }
    return { ok: verified, cover, urls, note: verified ? '平台封面已核验' : '平台封面未命中本次上传 URL' };
  } finally {
    await page.close().catch(() => {});
  }
}

async function doBatch(ctx, probe) {
  const state = loadState();
  if (!fs.existsSync(TARGETS)) throw new Error('目标清单不存在：' + TARGETS + '（先跑 --build）');
  let targets = JSON.parse(fs.readFileSync(TARGETS, 'utf8'));
  if (ONLY_BVID) targets = targets.filter((x) => x.bvid === ONLY_BVID);
  let queue = targets.filter((x) => !state.done[x.bvid]);
  if (has('--retry-failed')) queue = targets.filter((x) => state.failed[x.bvid] && !state.done[x.bvid]);
  queue = queue.slice(0, LIMIT);
  log(`=== ${stamp()} 批量换封面 | 目标 ${targets.length} | 已完成 ${Object.keys(state.done).length} | 本次 ${queue.length} | dry=${DRY} ===`);

  const probeBvid = (targets[0] || {}).bvid || '';
  async function rateCode() {
    if (!probeBvid) return 0;
    return await probe.evaluate(async (bvid) => {
      try {
        const r = await fetch(`https://member.bilibili.com/x/vupre/web/archive/view?topic_grey=1&bvid=${bvid}`, { credentials: 'include' });
        const j = await r.json();
        return j.code;
      } catch (e) { return -1; }
    }, probeBvid).catch(() => -1);
  }
  async function waitRate(tag) {
    const deadline = Date.now() + MAX_WAIT_MIN * 60 * 1000;
    let n = 0;
    while (Date.now() < deadline) {
      const c = await rateCode();
      if (c === 0) { log(`  ${tag} 限流已解除 (code=0)`); return true; }
      n++;
      log(`  ${tag} 仍限流 code=${c}（请求频率过高），第 ${n} 次等待 ${Math.round(CHECK_EVERY / 1000)}s`);
      await sleep(CHECK_EVERY);
    }
    log(`  ${tag} 等待超过 ${MAX_WAIT_MIN} 分钟，放弃`);
    return false;
  }
  if (WAIT_RATE && !await waitRate('启动前')) { log('=== 限流未解除而退出，状态已保留，稍后重跑即可续上 ==='); return; }

  let ok = 0, fail = 0;
  for (let i = 0; i < queue.length; i++) {
    const t = queue[i];
    log(`[${i + 1}/${queue.length}] ${t.bvid} ab=${t.ab} ${t.title}`);
    let r = null, rateWaits = 0;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try { r = await fixOne(ctx, t); } catch (e) { r = { ok: false, note: e.message }; }
      if (r && r.ok) break;
      if (RATE_GUARD && rateWaits < 5) {
        const c = await rateCode();
        if (c !== 0) {
          rateWaits++;
          log('  检测到限流 code=' + c + '，暂停等待');
          if (!await waitRate('中途')) { r = { ok: false, note: '限流等待超时' }; break; }
          attempt--;
          continue;
        }
      }
      if (attempt === 1) { log('  第 1 次失败，重试:', r && r.note); await sleep(1500); }
    }
    if (DRY) { log('  DRY:', JSON.stringify(r)); continue; }
    if (r && r.ok) {
      ok++;
      state.done[t.bvid] = { at: stamp(), title: t.title, cover: r.cover, urls: r.urls };
      delete state.failed[t.bvid];
      log('  成功 ✓ 平台封面已核验');
    } else {
      fail++;
      state.failed[t.bvid] = { at: stamp(), title: t.title, reason: (r && r.note) || '未知失败' };
      log('  失败 ✗', (r && r.note) || '未知失败');
    }
    saveState(state);
    if (GAP > 0 && i < queue.length - 1) await sleep(GAP);
    if (BATCH_SIZE > 0 && (i + 1) % BATCH_SIZE === 0 && i < queue.length - 1) {
      log(`  已处理 ${i + 1} 条，批次休息 ${Math.round(BATCH_REST / 1000)}s`);
      await sleep(BATCH_REST);
    }
  }
  log(`=== ${stamp()} 结束 | 成功 ${ok} 失败 ${fail} | 累计 ${Object.keys(state.done).length}/${targets.length} ===`);
}

/** 核验：用列表接口取当前 cover，与 state.done 记录的上传 URL 比对 hash */
async function doVerify(page) {
  const state = loadState();
  const archives = await fetchArchives(page, KEYWORD);
  const map = new Map(archives.map((a) => [a.bvid, a.cover]));
  const rows = [];
  for (const [bvid, rec] of Object.entries(state.done)) {
    const cover = map.get(bvid) || null;
    const h = hashOf(cover);
    const urls = rec.urls || [];
    let status = 'unchecked';
    if (h && urls.length) status = urls.some((u) => u.includes(h)) ? 'ok' : 'mismatch';
    rows.push({ bvid, title: rec.title, cover, status });
  }
  fs.mkdirSync(path.dirname(REPORT), { recursive: true });
  fs.writeFileSync(REPORT, JSON.stringify(rows, null, 2), 'utf8');
  const cnt = (s) => rows.filter((x) => x.status === s).length;
  log(`=== 核验结果 | 共 ${rows.length} | 命中 ${cnt('ok')} | 不一致 ${cnt('mismatch')} | 无上传记录 ${cnt('unchecked')} ===`);
  rows.filter((x) => x.status !== 'ok').forEach((x) => log('  ', x.status, x.bvid, x.title));
  log('报告:', REPORT);
  log('提示：hash 命中即同一张图；如需最强证据，再下载平台封面与本地 png 做 64x64 像素比对（见 references/cover-replacement.md 第 1 节）。');
  // 与 --check-missing 口径一致：只要有一条不是 ok（mismatch / unchecked），退出码为 2，便于计划任务判定。
  if (cnt('ok') !== rows.length) process.exitCode = 2;
}

(async () => {
  if (CHECK_MISSING) { doCheckMissing(); return; }

  const ctx = await chromium.launchPersistentContext(
    resolveProfileDir(cfg),
    browserLaunchOptions(cfg, { headless: !has('--headed'), viewport: { width: 1500, height: 950 } })
  );
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://member.bilibili.com/platform/home', { waitUntil: 'domcontentloaded', timeout: 25000 }).catch(() => {});
  await page.waitForTimeout(1500);

  if (BUILD) await doBuild(page);
  else if (VERIFY) await doVerify(page);
  else await doBatch(ctx, page);

  await ctx.close();
})().catch((e) => { log('失败:', e.message); process.exit(1); });
