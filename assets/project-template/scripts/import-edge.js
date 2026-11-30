const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { ROOT, loadConfig } = require('../lib/config');

const args = process.argv.slice(2);
const CHECK_ONLY = args.includes('--check');
const cfg = loadConfig(args);
const account = cfg._account;
if (!account) {
  console.error('必须指定账号：--account <名称>');
  process.exit(2);
}

const EDGE_USER_DATA = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'User Data');
const outFile = path.resolve(ROOT, 'accounts', account, 'edge-storage.json');

function edgeRunning() {
  try {
    const out = execSync('tasklist /FI "IMAGENAME eq msedge.exe" /NH', { encoding: 'utf8' });
    return /msedge\.exe/i.test(out);
  } catch (e) {
    return false;
  }
}

(async () => {
  console.log('账号:', account);
  console.log('Edge 用户数据目录:', EDGE_USER_DATA);
  console.log('目录存在:', fs.existsSync(EDGE_USER_DATA));

  const running = edgeRunning();
  console.log('Edge 进程状码:', running ? '正在运行' : '未运行');

  if (CHECK_ONLY) {
    console.log('\n[检查模式] 未启动浏览器，未写入任何文件。');
    if (running) console.log('需要先完全退出 Edge（含后台进程）才能导出登录态。');
    return;
  }

  if (running) {
    console.error('\nEdge 正在运行，无法读取其用户数据目录（Chromium 对 profile 加独占锁）。');
    console.error('请完全退出 Edge 后重试：任务管理器结束全部 msedge.exe 进程，或用托盘菜单「退出」。');
    process.exit(3);
  }
  if (!fs.existsSync(EDGE_USER_DATA)) {
    console.error('未找到 Edge 用户数据目录，可能未安装 Edge 或路径不同。');
    process.exit(4);
  }

  const ctx = await chromium.launchPersistentContext(EDGE_USER_DATA, {
    channel: 'msedge',
    headless: false,
    locale: 'zh-CN',
  });
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://www.bilibili.com', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.waitForTimeout(2500);

  const nav = await page
    .evaluate(async () => {
      const r = await fetch('https://api.bilibili.com/x/web-interface/nav', { credentials: 'include' });
      return await r.json();
    })
    .catch((e) => ({ error: e.message }));

  if (!nav || !nav.data || !nav.data.isLogin) {
    console.error('Edge 里没有检测到已登录的 B 站账号，请先在 Edge 中登录 B 站后重试。');
    await ctx.close();
    process.exit(5);
  }

  console.log('检测到已登录账号:', nav.data.uname, 'UID:', nav.data.mid);

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const state = await ctx.storageState();
  fs.writeFileSync(outFile, JSON.stringify(state, null, 2), 'utf8');
  console.log('登录态已导出到:', outFile);
  console.log('cookie 数量:', state.cookies.length);

  await ctx.close();
  console.log('\n完成。在 accounts/' + account + '.json 中加一行指向该文件即可：');
  console.log('  "storageState": "./accounts/' + account + '/edge-storage.json"');
})();
