const { chromium } = require('playwright');
const path = require('path');
const { loadConfig, resolveProfileDir, browserLaunchOptions } = require('../lib/config');
const cfg = loadConfig();

const profileDir = resolveProfileDir(cfg);

(async () => {
  const ctx = await chromium.launchPersistentContext(profileDir, browserLaunchOptions(cfg, { headless: true }));
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://www.bilibili.com', { waitUntil: 'domcontentloaded' }).catch(() => {});
  const r = await page
    .evaluate(async () => {
      const res = await fetch('https://api.bilibili.com/x/web-interface/nav', { credentials: 'include' });
      return await res.json();
    })
    .catch((e) => ({ error: e.message }));
  if (r && r.data && r.data.isLogin) {
    console.log('已登录');
    console.log('昵称:', r.data.uname);
    console.log('UID :', r.data.mid);
    console.log('等级:', r.data.level);
    console.log('VIP :', r.data.vipStatus === 1 ? '是' : '否');
  } else {
    console.log('未登录 或 登录态失效');
    console.log(JSON.stringify(r).slice(0, 300));
  }
  await ctx.close();
})();
