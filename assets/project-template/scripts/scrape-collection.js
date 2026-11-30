// 抓取指定合集（编辑合集页）全部单集：序号 + 标题 + 稿件 BV
// 合集 ID：用 --season <合集ID> 指定，或复用 data/ 下唯一的 collection-<id>.json。
// 输出：data/collection-<seasonId>.json 与 .csv
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { loadConfig, resolveProfileDir, browserLaunchOptions } = require('../lib/config');

function pickArg(flag, def) {
  const i = process.argv.indexOf(flag);
  return i < 0 ? def : (process.argv[i + 1] || def);
}

// 合集 ID 解析：优先 --season；未传时扫 data/collection-*.json，唯一匹配才采用。
// 必须在 OUT_JSON / OUT_CSV 之前完成解析，否则路径常量会拿到 undefined。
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
  else console.error('  当前没有 data/collection-<id>.json（首次抓取请直接传 --season）');
  process.exit(2);
}
const SEASON_ID = resolveSeasonId();
const OUT_JSON = path.resolve(__dirname, '..', 'data', `collection-${SEASON_ID}.json`);
const OUT_CSV = path.resolve(__dirname, '..', 'data', `collection-${SEASON_ID}.csv`);

function scrapePage() {
  // 在页面上下文内提取当前页所有单集行
  const rows = Array.from(document.querySelectorAll('div.ep-table-tr')).map((row) => {
    const titleEl = row.querySelector('.title-text-content');
    const archiveA = row.querySelector('a.ep-section-edit-video-list-item-archive-title');
    const title = titleEl ? (titleEl.textContent || '').trim() : '';
    const href = archiveA ? (archiveA.getAttribute('href') || '') : '';
    const bv = (href.match(/BV[0-9A-Za-z]+/) || [])[0] || '';
    const seq = (title.match(/^(\d{3,5})/) || [])[1] || '';
    return { seq, title, bv, href };
  }).filter((r) => r.bv && r.seq);
  return rows;
}

(async () => {
  const account = pickArg('--account', 'account2');
  const cfg = loadConfig(['--account', account]);
  const profileDir = resolveProfileDir(cfg);
  const ctx = await chromium.launchPersistentContext(profileDir, browserLaunchOptions(cfg, { headless: true }));
  const page = ctx.pages()[0] || (await ctx.newPage());
  const log = (...a) => console.log(...a);

  await page.goto('https://member.bilibili.com/platform/home', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.waitForTimeout(3000);
  await page.goto('https://member.bilibili.com/platform/upload-manager/ep', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.waitForTimeout(4000);
  try { await page.locator('text=合集管理').first().click({ timeout: 8000 }); } catch (e) { log('点合集管理失败:', e.message); }
  await page.waitForTimeout(3000);

  const clicked = await page.evaluate(() => {
    const titleEl = Array.from(document.querySelectorAll('.ep-list-card-title, h3')).find((e) => (e.textContent || '').includes('连续旋转传动'));
    if (!titleEl) return '未找到标题';
    let el = titleEl, card = null;
    while (el && el.parentElement) {
      const edits = Array.from(el.parentElement.querySelectorAll('*')).filter((x) => (x.textContent || '').trim() === '编辑');
      if (edits.length) { card = el.parentElement; break; }
      el = el.parentElement;
    }
    if (!card) return '未找到卡片';
    const editEl = Array.from(card.querySelectorAll('*')).find((x) => (x.textContent || '').trim() === '编辑');
    if (!editEl) return '未找到编辑按钮';
    if (editEl.href) { window.location.href = editEl.href; return 'HREF:' + editEl.href; }
    editEl.click();
    return '已点击编辑';
  });
  log('进入编辑合集:', clicked);
  await page.waitForTimeout(6000);

  const all = [];
  const seenBv = new Set();
  let pageNo = 0;
  let lastFirstBv = '';
  while (true) {
    pageNo++;
    const rows = await page.evaluate(scrapePage);
    let added = 0;
    for (const r of rows) {
      if (!seenBv.has(r.bv)) { seenBv.add(r.bv); all.push(r); added++; }
    }
    log(`第 ${pageNo} 页：本页 ${rows.length} 行，累计 ${all.length} 条`);
    if (rows.length === 0) break;

    // 翻页：找 下一页 按钮（取最后一个，避免误点合集列表的分页）
    const firstBv = rows[0].bv;
    if (firstBv === lastFirstBv) break; // 内容未变，停止
    lastFirstBv = firstBv;

    const nextBtns = page.locator('text=下一页');
    const n = await nextBtns.count();
    if (n === 0) break;
    // 判断是否已到末页（disabled）
    const last = nextBtns.nth(n - 1);
    const disabled = await last.getAttribute('disabled').catch(() => null);
    const aria = await last.getAttribute('aria-disabled').catch(() => null);
    if (disabled !== null || aria === 'true') { log('已到末页'); break; }
    let clickOk = true;
    await last.click({ timeout: 8000 }).catch((e) => { log('点下一页失败:', e.message); clickOk = false; });
    if (!clickOk) break;
    await page.waitForTimeout(2500);
  }

  // 写文件
  fs.writeFileSync(OUT_JSON, JSON.stringify(all, null, 2));
  const csv = ['seq,title,bv'].concat(all.map((r) => `${r.seq},"${r.title.replace(/"/g, '""')}",${r.bv}`)).join('\n');
  fs.writeFileSync(OUT_CSV, csv);
  log('---');
  log('共抓取', all.length, '条 ->', OUT_JSON);
  log('CSV ->', OUT_CSV);
  // 统计序号范围
  const seqs = all.map((r) => parseInt(r.seq, 10)).filter((x) => !isNaN(x)).sort((a, b) => a - b);
  log('序号范围:', seqs[0], '~', seqs[seqs.length - 1], '，唯一序号', new Set(seqs).size);
  await ctx.close();
})();
