/*
 * delete.js — 删除 B 站已发布稿件（用于「删掉重传」场景）
 *
 * 默认只「演练」：列出将要删除的视频（标题 + BV 号），不发起任何删除请求。
 * 必须加 --confirm 才会真正删除；删除是不可逆的，请先用演练清单核对。
 *
 * 用法：
 *   node scripts/delete.js --account account2                 # 演练：列出该账号全部稿件
 *   node scripts/delete.js --account account2 --all --confirm # 真删：该账号全部
 *   node scripts/delete.js --account account2 --keyword CoroMill --confirm
 *   node scripts/delete.js --account account2 --bvid BV1,BV2,BV3 --confirm
 *   node scripts/delete.js ... --confirm --clear-state       # 删除后顺手清掉 state.done 中同标题记录
 *
 * 注意：--clear-state 只在「重传文件沿用原名」时有用；若用全新文件名重传，
 *       新文件本就不在 state.done，无需清除。
 */

const { chromium } = require('playwright');
const { loadConfig, resolveProfileDir, browserLaunchOptions, getArg } = require('../lib/config');
const { loadState, saveState } = require('../lib/state');

function pickArg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : undefined;
}

const account = pickArg('--account') || 'account2';
const cfg = loadConfig(['--account', account]);
const profileDir = resolveProfileDir(cfg);

const CONFIRM = process.argv.includes('--confirm');
const CLEAR_STATE = process.argv.includes('--clear-state');
const ALL = process.argv.includes('--all');
const KEYWORD = pickArg('--keyword');
const BVIDS = pickArg('--bvid');

async function fetchArchivesAll(page) {
  const out = [];
  let pn = 1;
  const PS = 50;
  const MAX_PAGES = 200; // 上限 10000 条，覆盖大号；正常会在 batch<PS 时自动停止
  while (pn <= MAX_PAGES) {
    const batch = await page.evaluate(async ({ pn, ps }) => {
      const r = await fetch(
        `https://member.bilibili.com/x/web/archives?status=is_pubing,pubed,not_pubed&pn=${pn}&ps=${ps}&coop=1&interactive=1`,
        { credentials: 'include' }
      );
      const j = await r.json();
      return (j.data && j.data.arc_audits) || [];
    }, { pn, ps: PS });
    if (!batch.length) break;
    for (const a of batch) {
      const ar = a.Archive || a;
      out.push({ bvid: ar.bvid, title: ar.title || '', state: ar.state });
    }
    if (batch.length < PS) break;
    pn++;
  }
  return out;
}

function selectTargets(all, opts) {
  if (opts.bvids) {
    const set = new Set(opts.bvids.split(',').map((s) => s.trim()).filter(Boolean));
    return all.filter((x) => set.has(x.bvid));
  }
  if (opts.keyword) {
    return all.filter((x) => (x.title || '').includes(opts.keyword));
  }
  if (opts.all) return all;
  return []; // 默认不选，避免误删
}

async function getCsrf(page) {
  const cookies = await page.context().cookies();
  const c = cookies.find((x) => x.name === 'bili_jct');
  return c ? c.value : null;
}

async function deleteOne(page, bvid, csrf) {
  return await page.evaluate(
    async ({ bvid, csrf }) => {
      const r = await fetch('https://member.bilibili.com/x/web/archive/delete', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `bvid=${encodeURIComponent(bvid)}&csrf=${encodeURIComponent(csrf)}`,
      });
      const j = await r.json();
      return j;
    },
    { bvid, csrf }
  );
}

(async () => {
  if (!ALL && !KEYWORD && !BVIDS) {
    console.log('[delete] 未指定范围，默认演练并列出全部稿件（不加 --all 不会删除任何内容）：');
  }
  console.log('[delete] 账号:', account, '| profile:', profileDir);
  console.log('[delete] 模式:', CONFIRM ? '★ 真删（--confirm）' : '演练（仅列出，不删除）');

  const ctx = await chromium.launchPersistentContext(profileDir, browserLaunchOptions(cfg, { headless: true }));
  const page = ctx.pages()[0] || (await ctx.newPage());
  await page.goto('https://member.bilibili.com/platform/home', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.waitForTimeout(2500);

  const all = await fetchArchivesAll(page);
  const targets = selectTargets(all, { all: ALL, keyword: KEYWORD, bvids: BVIDS });

  console.log(`\n[delete] 账号稿件总数: ${all.length} | 本次命中: ${targets.length}`);
  console.log('─'.repeat(60));
  targets.forEach((t, i) => {
    console.log(`${String(i + 1).padStart(3, ' ')}. [${t.bvid}] ${t.title}`);
  });
  console.log('─'.repeat(60));

  if (!CONFIRM) {
    console.log('\n[delete] 演练结束，未删除任何内容。确认清单无误后加 --confirm 执行。');
    await ctx.close();
    process.exit(0);
  }

  if (!targets.length) {
    console.log('[delete] 没有命中任何稿件，退出。');
    await ctx.close();
    process.exit(0);
  }

  const csrf = await getCsrf(page);
  if (!csrf) {
    console.log('[delete] [失败] 未能获取 csrf（登录态可能失效），中止。');
    await ctx.close();
    process.exit(1);
  }

  console.log('\n[delete] 开始删除……');
  let ok = 0;
  let fail = 0;
  const deletedTitles = [];
  for (const t of targets) {
    const res = await deleteOne(page, t.bvid, csrf);
    const good = res && (res.code === 0 || /成功/.test(res.message || ''));
    if (good) {
      ok++;
      deletedTitles.push(t.title);
      console.log(`  ✓ 已删 [${t.bvid}] ${t.title}`);
    } else {
      fail++;
      console.log(`  ✗ 失败 [${t.bvid}] ${t.title} → ${JSON.stringify(res)}`);
    }
    await page.waitForTimeout(800);
  }
  console.log(`\n[delete] 删除完成：成功 ${ok}，失败 ${fail}`);

  if (CLEAR_STATE && deletedTitles.length) {
    const st = loadState();
    const before = Object.keys(st.done || {}).length;
    for (const title of deletedTitles) {
      for (const k of Object.keys(st.done || {})) {
        if ((st.done[k].title || '') === title) delete st.done[k];
      }
    }
    const after = Object.keys(st.done || {}).length;
    saveState(st);
    console.log(`[delete] state.done 清理：移除 ${before - after} 条（按标题匹配）`);
  }

  await ctx.close();
  process.exit(fail ? 1 : 0);
})();
