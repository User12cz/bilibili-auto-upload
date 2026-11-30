const { chromium } = require('playwright');
const { loadConfig, resolveProfileDir, browserLaunchOptions } = require('../lib/config');

// 账号可配置：node scripts/fix-tags.js --account account2
function pickArg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : undefined;
}
const account = pickArg('--account') || 'account2';
const cfg = loadConfig(['--account', account]);
const profileDir = resolveProfileDir(cfg);
console.log('[fix-tags] 目标账号:', account, '| profile:', profileDir);

// 每条视频：用标题关键字定位，删除特定的残缺标签
const TARGETS = [
  { key: 'M5Q90', junk: '90' },
  { key: '长悬臂粗镗孔', junk: 'oBore BR20' },
  { key: 'CoroMill®316', junk: 'oMill 316' },
  { key: 'CoroMill®331', junk: '331' },
  { key: 'CoroTap®400', junk: 'Tap 400' },
  { key: 'CoroTurn® Prime SL', junk: 'Prime' },
];

async function fetchArchives(page) {
  return await page.evaluate(async () => {
    const r = await fetch(
      'https://member.bilibili.com/x/web/archives?status=is_pubing,pubed,not_pubed&pn=1&ps=50&coop=1&interactive=1',
      { credentials: 'include' }
    );
    const j = await r.json();
    return (j.data.arc_audits || []).map((a) => {
      const ar = a.Archive || a;
      return { bvid: ar.bvid, title: ar.title, state: ar.state };
    });
  });
}

async function readTags(page) {
  const arr = await page.locator('.tag-input-wrp .label-item-v2-content').allInnerTexts().catch(() => []);
  return arr.map((s) => s.trim()).filter(Boolean);
}

async function removeChipByText(page, text) {
  const chips = page.locator('.tag-input-wrp .label-item-v2-container');
  const cn = await chips.count();
  for (let i = 0; i < cn; i++) {
    const t = ((await chips.nth(i).locator('.label-item-v2-content').textContent().catch(() => '')) || '').trim();
    if (t === text) {
      await chips.nth(i).locator('svg.close').first().click({ force: true }).catch(() => {});
      return true;
    }
  }
  return false;
}

(async () => {
  const ctx = await chromium.launchPersistentContext(profileDir, browserLaunchOptions(cfg, { headless: true }));
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://member.bilibili.com/platform/home', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.waitForTimeout(2500);
  const arches = await fetchArchives(page);

  let allOk = true;
  for (const t of TARGETS) {
    const a = arches.find((x) => (x.title || '').includes(t.key));
    if (!a) { console.log('未在档案找到:', t.key, '→ 跳过'); allOk = false; continue; }
    console.log('\n=== 处理:', a.title, '| 删除残tag:', t.junk);
    await page.goto(`https://member.bilibili.com/platform/upload/video/frame?type=edit&bvid=${a.bvid}`, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(6000);
    const before = await readTags(page);
    console.log('  当前:', before.join(' / '));
    if (!before.includes(t.junk)) { console.log('  残tag已不存在，跳过删除'); continue; }

    const removed = await removeChipByText(page, t.junk);
    console.log('  删除结果:', removed ? '已点击关闭' : '未找到对应chip');
    await page.waitForTimeout(500);

    const btn = page.locator('span.submit-add').first();
    if (!(await btn.count())) { console.log('  [失败] 找不到保存按钮'); allOk = false; continue; }
    await btn.scrollIntoViewIfNeeded().catch(() => {});
    await btn.click({ timeout: 12000 }).catch((e) => console.log('  点击保存异常:', e.message));
    await page.waitForTimeout(4000);
    const toast = await page.evaluate(() => {
      const t = document.body.innerText || '';
      return /保存成功|提交成功|更新成功|修改成功|稿件投递成功|投稿成功/.test(t);
    });
    console.log('  保存提示成功:', toast);

    // 复核
    await page.goto(`https://member.bilibili.com/platform/upload/video/frame?type=edit&bvid=${a.bvid}`, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await page.waitForTimeout(5000);
    const after = await readTags(page);
    const clean = !after.includes(t.junk);
    console.log('  复核:', after.join(' / '), '| 残tag已清:', clean);
    if (!clean) allOk = false;
    await page.waitForTimeout(2000);
  }

  console.log('\n=== 清理完成，全部干净:', allOk);
  await ctx.close();
  process.exit(allOk ? 0 : 1);
})();
