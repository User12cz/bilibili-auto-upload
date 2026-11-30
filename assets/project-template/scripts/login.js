const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const { loadConfig, resolveProfileDir, browserLaunchOptions } = require('../lib/config');
const cfg = loadConfig();
const profileDir = resolveProfileDir(cfg);

(async () => {
  fs.mkdirSync(profileDir, { recursive: true });
  console.log('账号:', cfg._account || '默认账号');
  console.log('配置目录:', profileDir);
  console.log('窗口即将出现，请用 B 站 App 扫码。不要把窗口关掉。');

  const ctx = await chromium.launchPersistentContext(profileDir, browserLaunchOptions(cfg, { viewport: null }));

  let closed = false;
  ctx.on('close', () => {
    closed = true;
  });

  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://www.bilibili.com', { waitUntil: 'domcontentloaded' }).catch(() => {});

  const deadline = Date.now() + 10 * 60 * 1000;
  let ok = false;
  let ticks = 0;

  while (Date.now() < deadline) {
    if (closed) break;
    try {
      const cookies = await ctx.cookies('https://www.bilibili.com');
      const sess = cookies.find((c) => c.name === 'SESSDATA' && c.value);
      const csrf = cookies.find((c) => c.name === 'bili_jct' && c.value);
      if (sess && csrf) {
        ok = true;
        const uid = cookies.find((c) => c.name === 'DedeUserID')?.value || '';
        console.log(`\n登录成功。UID: ${uid}`);
        break;
      }
      ticks++;
      if (ticks % 5 === 0) console.log(`等待扫码… 已等待 ${ticks * 2} 秒`);
      await page.waitForTimeout(2000);
    } catch (e) {
      console.log('检测中断:', e.message.split('\n')[0]);
      break;
    }
  }

  if (!ok && !closed) console.log('\n超时：10 分钟内没有检测到登录。');
  if (!ok && closed) console.log('\n浏览器被关闭，未完成登录。');

  try {
    await ctx.close();
  } catch (e) {}
  process.exit(ok ? 0 : 1);
})();
