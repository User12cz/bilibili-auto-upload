const { chromium } = require('playwright');
const path = require('path');
const { loadConfig, resolveProfileDir, browserLaunchOptions } = require('../lib/config');
const cfg = loadConfig();
const ROOT = path.resolve(__dirname, '..');
const profileDir = resolveProfileDir(cfg);

(async () => {
  const ctx = await chromium.launchPersistentContext(profileDir, browserLaunchOptions(cfg, { headless: true }));
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://member.bilibili.com/platform/home', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.waitForTimeout(2000);

  const res = await page.evaluate(async () => {
    const r = await fetch('https://member.bilibili.com/x/web/archives?status=is_pubing,pubed,not_pubed&pn=1&ps=20&coop=1&interactive=1', {
      credentials: 'include',
    });
    const j = await r.json();
    return j;
  });

  const list = (res && res.data && res.data.arc_audits) || [];
  console.log('返回码:', res.code, res.message || '');
  console.log('稿件数:', list.length);
  list.forEach((a, i) => {
    const x = a.Archive || a;
    const state = a.state_desc || a.state || '';
    const pt = x.ptime ? new Date(x.ptime * 1000).toLocaleString('zh-CN') : '';
    const st = x.state;
    console.log(`${i + 1}. [state=${st}] ${x.title}`);
    const dt = x.dtime ? new Date(x.dtime * 1000).toLocaleString('zh-CN') : '无';
    const ct = x.ctime ? new Date(x.ctime * 1000).toLocaleString('zh-CN') : '无';
    console.log(`   分区:${x.tid} 简介:${(x.desc || '').length}字 创建:${ct} 定时(dtime):${dt} 标签:${(x.tag || '').slice(0, 40)}`);
  });
  await ctx.close();
})();
