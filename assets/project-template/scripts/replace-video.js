// 批量「更换视频」：按序号匹配合集单集(BV) 与本地 mp4，逐条替换已发布稿件视频文件
// 用法：
//   node scripts/replace-video.js                  # 批量（受 --limit 限制）
//   node scripts/replace-video.js --season <合集ID>   # 指定合集（不传则从 data/collection-<id>.json 唯一推出）
//   node scripts/replace-video.js --seq 0001       # 仅处理单条（测试）
//   node scripts/replace-video.js --seq 0001 --dry-run   # 上传但不保存（安全验证）
//   node scripts/replace-video.js --limit 5        # 先跑前 5 条
//   node scripts/replace-video.js --force          # 忽略 replace-state 已完成记录
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { loadConfig, resolveProfileDir, browserLaunchOptions } = require('../lib/config');
const { localStamp } = require('../lib/date');

// 合集 ID 解析：优先 --season；未传时扫 data/collection-*.json，唯一匹配才采用。
// 必须在 COLL_JSON 之前完成解析，否则路径常量会拿到 undefined。
function pickArg(flag, def) {
  const i = process.argv.indexOf(flag);
  return i < 0 ? def : (process.argv[i + 1] || def);
}
function resolveSeasonId() {
  const arg = pickArg('--season', null);
  if (arg) {
    const n = Number(arg);
    if (!Number.isInteger(n) || n <= 0) {
      console.error('--season 需要正整数合集 ID，收到: ' + arg);
      process.exit(2);
    }
    return n;
  }
  const DATA_DIR = path.resolve(__dirname, '..', 'data');
  let files = [];
  try { files = fs.readdirSync(DATA_DIR); } catch (e) {}
  const ids = files
    .map((f) => (f.match(/^collection-(\d+)(?:\.json|\.csv)$/) || [])[1])
    .filter(Boolean)
    .map(Number);
  const uniq = [...new Set(ids)];
  if (uniq.length === 1) return uniq[0];
  console.error('未指定 --season 且 data/ 下无唯一 collection 文件，请用 --season <合集ID>');
  if (uniq.length > 1) console.error('  当前发现多个合集：' + uniq.join(', '));
  else console.error('  当前没有 data/collection-<id>.json（先运行 scrape-collection.js）');
  process.exit(2);
}
const SEASON_ID = resolveSeasonId();
const COLL_JSON = path.resolve(__dirname, '..', 'data', `collection-${SEASON_ID}.json`);
const STATE_FILE = path.resolve(__dirname, '..', 'data', 'replace-state.json');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function loadState() {
  if (!fs.existsSync(STATE_FILE)) return { done: {}, failed: {} };
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return { done: {}, failed: {} }; }
}
function saveState(st) { fs.writeFileSync(STATE_FILE, JSON.stringify(st, null, 2)); }

function buildLocalMap(localDir) {
  if (!fs.existsSync(localDir)) { console.log('本地目录不存在:', localDir); return {}; }
  const map = {};
  for (const f of fs.readdirSync(localDir)) {
    if (!/\.mp4$/i.test(f)) continue;
    const m = f.match(/^(\d{1,5})/);
    if (!m) continue;
    const seq = parseInt(m[1], 10);
    if (!(seq in map)) map[seq] = path.join(localDir, f); // 取第一个匹配
  }
  return map;
}

async function waitUploadDone(page, timeoutMs) {
  const start = Date.now();
  let last = '';
  while (Date.now() - start < timeoutMs) {
    const st = await page.evaluate(() => {
      const t = document.body.innerText || '';
      const uploading = /上传中|上传失败|转码中|转码失败|上传错误/.test(t);
      const done = /上传完成/.test(t) && !/上传中|上传失败/.test(t);
      const fail = /(上传|转码)失败|上传错误|网络异常|上传出错/.test(t);
      const pct = (t.match(/(\d{1,3})%/g) || [])[0] || '';
      return { t: t.replace(/\s+/g, ' ').slice(0, 200), uploading, done, fail, pct };
    });
    if (st.fail) return { ok: false, reason: st.t };
    if (st.done) return { ok: true, info: st.t };
    if (st.pct && st.pct !== last) { last = st.pct; console.log('  进度', st.pct); }
    await sleep(2000);
  }
  return { ok: false, reason: '超时未检测到上传完成' };
}

async function replaceOne(page, bv, localPath, dryRun) {
  const editUrl = `https://member.bilibili.com/platform/upload/video/frame?type=edit&bvid=${bv}`;
  await page.goto(editUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
  // 等待上传器挂载（video file input 出现），避免页面未加载完导致找不到 input
  try { await page.waitForFunction(() => document.querySelector('input[type=file][accept*=".mp4"]'), { timeout: 15000 }); }
  catch (e) { return { ok: false, reason: '上传器未加载(无 video input)' }; }
  await page.waitForTimeout(1000);

  // 点击「更换视频」按钮（refresh 图标按钮，确保进入替换态）
  await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll('*')).find((e) => (e.textContent || '').trim() === '更换视频');
    if (el) el.click();
  }).catch(() => {});
  await page.waitForTimeout(1500);

  // 选择可见的视频 file input（accept 含 .mp4）
  const inputHandle = await page.evaluateHandle(() => {
    const ins = Array.from(document.querySelectorAll('input[type=file]')).filter((i) => /mp4/.test(i.accept || ''));
    return ins.find((i) => i.offsetParent !== null) || ins[0] || null;
  });
  const elh = inputHandle.asElement();
  if (!elh) return { ok: false, reason: '未找到视频 file input' };
  console.log('  设置文件:', localPath);
  await elh.setInputFiles(localPath);

  const up = await waitUploadDone(page, 8 * 60 * 1000);
  if (!up.ok) return { ok: false, reason: up.reason };
  console.log('  上传完成:', up.info);

  if (dryRun) { console.log('  [dry-run] 不保存，结束'); return { ok: true, dry: true }; }

  // 点击可见的确认类按钮（处理「更换视频后…三日生效」等弹窗）。用真实点击。
  const clickConfirm = async (texts) => {
    for (const t of texts) {
      const loc = page.locator(`text=${t}`).last();
      if (await loc.count()) {
        try { await loc.click({ timeout: 5000, force: true }); return t; } catch (e) { /* 不存在可点击的，跳过 */ }
      }
    }
    return null;
  };

  // 1) 前置确认弹窗（如已弹出）
  let c = await clickConfirm(['确定', '确认']);
  if (c) { console.log('  前置确认:', c); await page.waitForTimeout(1500); }

  // 2) 点击「立即投稿」（用真实鼠标点击，确保触发 Vue 提交 handler）
  let submitted = false;
  try {
    await page.locator('text=立即投稿').last().click({ timeout: 8000, force: true });
    submitted = true;
    console.log('  已点击立即投稿');
  } catch (e) {
    console.log('  点击立即投稿失败:', e.message.split('\n')[0]);
  }
  await page.waitForTimeout(4000);

  // 3) 提交后可能的二次确认
  c = await clickConfirm(['确定', '确认']);
  if (c) { console.log('  二次确认:', c); await page.waitForTimeout(2500); }

  // 4) 判断成功（稿件投递成功 / 修改成功 / 投递成功，或跳转到投稿管理）
  const final = await page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 400));
  const ok = /稿件投递成功|投递成功|修改成功|保存成功|提交成功|已保存|已发布/.test(final) || /upload-manager/.test(page.url());
  return { ok: ok || submitted, info: final };
}

(async () => {
  const account = pickArg('--account', 'account2');
  const seqArg = pickArg('--seq', null);
  const dryRun = process.argv.includes('--dry-run');
  const force = process.argv.includes('--force');
  const limit = parseInt(pickArg('--limit', '999999'), 10);

  const cfg = loadConfig(['--account', account]);
  const localDir = cfg.sourceDir;
  if (!localDir || !fs.existsSync(localDir)) {
    console.error('素材目录不可用：config.json 的 sourceDir 未配置或路径不存在 -> ' + (localDir || '(空)'));
    console.error('请把 sourceDir 改成 mp4 所在目录的绝对路径（config.json，或 accounts/<账号>.json 覆盖）');
    process.exit(1);
  }
  console.log('本地目录:', localDir, '| 账号:', account, '| dry-run:', dryRun, '| seq:', seqArg || '全部');

  if (!fs.existsSync(COLL_JSON)) { console.log('缺少合集映射文件，请先运行 scrape-collection.js'); process.exit(1); }
  const coll = JSON.parse(fs.readFileSync(COLL_JSON, 'utf8'));
  const localMap = buildLocalMap(localDir);
  console.log('合集单集:', coll.length, '| 本地 mp4:', Object.keys(localMap).length);

  // 匹配：合集 seq 与本地 seq 交集
  const targets = [];
  for (const item of coll) {
    const seq = parseInt(item.seq, 10);
    if (!seq || !(seq in localMap)) continue;
    targets.push({ seq, bv: item.bv, title: item.title, file: localMap[seq] });
  }
  targets.sort((a, b) => a.seq - b.seq);
  console.log('可匹配（本地有替换文件）:', targets.length, '条');

  const st = loadState();
  let todo = targets;
  if (seqArg) {
    const s = parseInt(seqArg, 10);
    todo = targets.filter((t) => t.seq === s);
  } else {
    if (!force) todo = targets.filter((t) => !st.done[t.seq]);
    todo = todo.slice(0, limit);
  }
  console.log('本次待处理:', todo.length, '条');
  if (!todo.length) { console.log('没有待处理项，退出'); process.exit(0); }

  const profileDir = resolveProfileDir(cfg);
  const ctx = await chromium.launchPersistentContext(profileDir, browserLaunchOptions(cfg, { headless: true }));
  const page = ctx.pages()[0] || (await ctx.newPage());

  let okCount = 0, failCount = 0;
  for (const t of todo) {
    console.log(`\n=== seq ${t.seq} | ${t.title} | ${t.bv} ===`);
    let r;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        r = await replaceOne(page, t.bv, t.file, dryRun);
      } catch (e) {
        r = { ok: false, reason: e.message };
      }
      if (r.ok || dryRun) break;
      console.log(`  第 ${attempt} 次失败(${r.reason})，重试...`);
      await sleep(5000);
    }
    if (r.ok) {
      okCount++;
      st.done[t.seq] = { bv: t.bv, file: path.basename(t.file), at: localStamp(), dry: !!r.dry };
      console.log('  结果: 成功', r.info || '');
    } else {
      failCount++;
      st.failed[t.seq] = { bv: t.bv, reason: r.reason, at: localStamp() };
      console.log('  结果: 失败 ->', r.reason);
    }
    saveState(st);
    if (dryRun) break; // dry-run 只验证单条
    await sleep(20000); // 条目间限速
  }

  console.log(`\n完成：成功 ${okCount}，失败 ${failCount}`);
  await ctx.close();
})();
