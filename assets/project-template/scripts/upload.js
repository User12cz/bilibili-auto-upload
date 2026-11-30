const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const { ROOT, cfg, loadState, saveState, log, pickQueue, buildTitle, buildDescription, buildTags } = require('../lib/state');
const { resolveProfileDir, browserLaunchOptions } = require('../lib/config');
const { localDate, localStamp } = require('../lib/date');

const args = process.argv.slice(2);
const DRY = args.includes('--dry');
const KEEP_OPEN = args.includes('--keep-open');
const LIMIT = (() => {
  const i = args.indexOf('--limit');
  if (i >= 0 && args[i + 1]) return parseInt(args[i + 1], 10);
  return cfg.dailyLimit || 3;
})();

const UPLOAD_URL = 'https://member.bilibili.com/platform/upload/video/frame';
const profileDir = resolveProfileDir(cfg);
const debugDir = path.resolve(ROOT, './logs/debug');

async function dump(page, tag) {
  fs.mkdirSync(debugDir, { recursive: true });
  const stamp = localStamp();
  const base = path.join(debugDir, `${stamp}-${tag}`);
  try {
    await page.screenshot({ path: base + '.png', fullPage: false });
    fs.writeFileSync(base + '.html', await page.content(), 'utf8');
    log(`已保存调试快照: ${base}.png`);
  } catch (e) {
    log(`保存调试快照失败: ${e.message}`);
  }
}

async function waitLogin(page) {
  const ctx = page.context();
  const cookies = await ctx.cookies('https://www.bilibili.com');
  const sess = cookies.find((c) => c.name === 'SESSDATA');
  return !!(sess && sess.value);
}

async function clickByText(page, texts, opts = {}) {
  for (const t of texts) {
    const loc = page.getByText(t, { exact: false }).first();
    try {
      if (await loc.count()) {
        await loc.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
        await loc.click({ timeout: 5000, force: true });
        return t;
      }
    } catch (e) {}
  }
  return null;
}

async function setReactInput(locator, value) {
  await locator.evaluate((el, v) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

async function findVideoInput(page) {
  const inputs = page.locator('input[type="file"]');
  const n = await inputs.count();
  for (let i = 0; i < n; i++) {
    const el = inputs.nth(i);
    const accept = (await el.getAttribute('accept')) || '';
    if (/video|mp4|\*/.test(accept) || accept === '') return el;
  }
  return inputs.first();
}

async function waitUploadDone(page, timeoutSec) {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    const title = page.locator('input.input-val, input[placeholder*="标题"]').first();
    if (await title.count()) {
      const disabled = await title.isDisabled().catch(() => true);
      const val = await title.inputValue().catch(() => '');
      if (!disabled && val.length > 0) {
        await page.waitForTimeout(3000);
        return true;
      }
    }
    const pct = await page.locator('text=/上传完成|等待上传|上传中/').first().textContent().catch(() => '');
    if (pct && /上传完成|等待上传/.test(pct)) {
      await page.waitForTimeout(4000);
      return true;
    }
    await page.waitForTimeout(3000);
  }
  return false;
}

async function fillTitle(page, title) {
  const cands = [
    'input.input-val',
    'input[placeholder*="稿件标题"]',
    'input[placeholder*="标题"]',
  ];
  for (const sel of cands) {
    const loc = page.locator(sel).first();
    if (await loc.count()) {
      await loc.click({ timeout: 5000 }).catch(() => {});
      await loc.fill('').catch(() => {});
      await setReactInput(loc, title);
      const got = await loc.inputValue().catch(() => '');
      if (got.trim()) return true;
    }
  }
  return false;
}

async function fillDesc(page, desc) {
  const ta = page.locator('.desc-container textarea, textarea[placeholder*="简介"], textarea').first();
  if (await ta.count()) {
    await ta.click({ timeout: 5000 }).catch(() => {});
    await ta.fill('').catch(() => {});
    await setReactInput(ta, desc);
    if ((await ta.inputValue().catch(() => '')).length > 10) return true;
  }
  const ed = page.locator('.ql-editor, [contenteditable="true"]').first();
  if (await ed.count()) {
    await ed.click({ timeout: 5000 }).catch(() => {});
    await page.keyboard.press('Control+A').catch(() => {});
    await page.keyboard.press('Delete').catch(() => {});
    await ed.evaluate((el, v) => {
      el.innerText = v;
      el.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }, desc);
    return true;
  }
  return false;
}

async function clearDefaultTags(page) {
  const chip = page.locator('.tag-input-wrp .label-item-v2-container svg.close');
  let removed = 0;
  for (let round = 0; round < 12; round++) {
    const n = await chip.count();
    if (!n) break;
    try {
      await chip.first().click({ force: true, timeout: 2500 });
      removed++;
    } catch (e) {
      const ok = await chip
        .first()
        .evaluate((el) => {
          el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          return true;
        })
        .catch(() => false);
      if (!ok) break;
      removed++;
    }
    await page.waitForTimeout(350);
  }
  return removed;
}

async function readTags(page) {
  return await page.evaluate(() =>
    [...document.querySelectorAll('.tag-input-wrp .label-item-v2-content')].map((el) =>
      (el.textContent || '').trim()
    )
  );
}

async function addTags(page, tags) {
  const input = page.locator('.tag-input-wrp input.input-val').first();
  if (!(await input.count())) return [];

  for (const t of tags) {
    try {
      await input.click({ timeout: 3000 });
      await input.fill('');
      await input.type(t, { delay: 60 });
      await page.waitForTimeout(500);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(500);
    } catch (e) {}
  }

  let got = await readTags(page);
  let missing = tags.filter((t) => !got.includes(t));
  for (const t of missing) {
    try {
      await input.click({ timeout: 3000 });
      await input.fill('');
      await page.keyboard.type(t, { delay: 80 });
      await page.waitForTimeout(700);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(700);
    } catch (e) {}
  }
  got = await readTags(page);

  // 清理被输入联想拆出的残缺标签：删除不在目标集合里的 chip
  const intended = new Set(tags.map((x) => String(x).trim()));
  const chips = page.locator('.tag-input-wrp .label-item-v2-container');
  const cn = await chips.count();
  for (let i = cn - 1; i >= 0; i--) {
    const chip = chips.nth(i);
    const txt = ((await chip.locator('.label-item-v2-content').textContent().catch(() => '')) || '').trim();
    if (txt && !intended.has(txt)) {
      await chip.locator('svg.close').first().click({ force: true }).catch(() => {});
      await page.waitForTimeout(250);
    }
  }

  return await readTags(page);
}

const VIS_FN = `(el) => { const s = getComputedStyle(el); return el.getClientRects().length > 0 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; }`;

async function clickVisibleText(page, text) {
  return await page.evaluate(
    ({ t, visSrc }) => {
      const vis = eval(visSrc);
      const els = [...document.querySelectorAll('*')].filter((el) => {
        const tx = (el.innerText || '').replace(/\s+/g, '');
        return tx === t && vis(el);
      });
      if (!els.length) return false;
      const el = els[els.length - 1];
      const target = el.closest('button, [class*=btn], [class*=button]') || el;
      target.click();
      return true;
    },
    { t: text.replace(/\s+/g, ''), visSrc: VIS_FN }
  );
}

async function coverUiOpen(page) {
  return await page.evaluate(
    ({ visSrc }) => {
      const vis = eval(visSrc);
      const marks = ['完成', '确认同步', '封面制作'];
      return [...document.querySelectorAll('div,span,button')].some((el) => {
        const tx = (el.innerText || '').replace(/\s+/g, '');
        return marks.some((m) => tx === m) && vis(el);
      });
    },
    { visSrc: VIS_FN }
  );
}

async function modalOpen(page) {
  return await page.evaluate(
    ({ visSrc }) => {
      const vis = eval(visSrc);
      return [...document.querySelectorAll('.bcc-dialog__wrap')].filter(vis).length;
    },
    { visSrc: VIS_FN }
  );
}

// 平台封面 URL 形如 .../bfs/archive/<32位hex>.jpg，B 站按图片内容生成，可用于判定「是不是这张图」。
function coverHash(url) {
  const m = String(url || '').match(/\/([0-9a-f]{32,})\.jpg/i);
  return m ? m[1] : null;
}

// 回读投稿页「主封面」当前生效的图片 URL。
async function readMainCover(page) {
  return await page.evaluate(() => {
    const el = document.querySelector('.cover-module-main .cover-img') || document.querySelector('.cover-img');
    if (!el) return null;
    const s = el.getAttribute('style') || '';
    const m = s.match(/url\(["']?([^"')]+)/);
    return m ? m[1] : null;
  });
}

// 收集本次封面上传接口 cover/up 返回的 URL，作为「本地 png 确实被平台接收」的证据。
async function withCoverUp(page, fn) {
  const urls = [];
  const handler = async (r) => {
    if (!/x\/vu\/web\/cover\/up/i.test(r.url())) return;
    try {
      const j = await r.json();
      if (j && j.code === 0 && j.data && j.data.url) urls.push(j.data.url);
    } catch (e) {}
  };
  page.on('response', handler);
  try { return await fn(urls); }
  finally { page.off('response', handler); }
}

// 打开「封面制作」弹窗：hover 主封面 → 点「封面设置」，以 image input 真正出现为准。
// 逐条独立进程时封面区常还没渲染完，固定 waitForTimeout 会把「弹窗还没打开」
// 误判成「找不到图片上传控件」；填完表单后页面也可能滚到下方、或残留浮层接住坐标点击，
// 所以按「滚动入视口 → 原生点击 → DOM click 兜底 → Escape 关浮层重试」多路保证弹窗打开。
async function openCoverDialog(page, main) {
  const imgIn = page.locator('input[type=file][accept*="image"]').first();
  const diag = [];
  for (let k = 0; k < 4; k++) {
    await main.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
    await main.hover({ force: true }).catch(() => {});
    await page.waitForTimeout(700);
    const edit = page.locator('.cover-module-main span.edit-text').first();
    const editVisible = !!(await edit.count()) && !!(await edit.isVisible().catch(() => false));
    if (editVisible) await edit.click({ force: true, timeout: 5000 }).catch(() => {});
    else await main.click({ force: true, timeout: 5000 }).catch(() => {});
    try { await imgIn.waitFor({ state: 'attached', timeout: 8000 }); return imgIn; }
    catch (e) {}

    // 坐标点击可能被浮层/滚动位置接住：直接给「封面设置」派发一次 DOM click。
    for (const sel of ['.cover-module-main .cover-img .edit-text',
                       '.cover-module-main span.edit-text',
                       '.cover-module-main .cover-img']) {
      const loc = page.locator(sel).first();
      if (!(await loc.count())) continue;
      await loc.evaluate((el) => {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      }).catch(() => {});
      try { await imgIn.waitFor({ state: 'attached', timeout: 6000 }); return imgIn; }
      catch (e) {}
    }

    const st = await page.evaluate(() => {
      const txt = document.body.innerText || '';
      const el = document.querySelector('.cover-module-main .cover-img');
      const r = el ? el.getBoundingClientRect() : null;
      return {
        mainBox: r ? [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] : null,
        modal: /封面制作/.test(txt), uploadCover: /上传封面/.test(txt),
        imageInputs: document.querySelectorAll('input[type=file][accept*="image"]').length,
        dialogs: [...document.querySelectorAll('.bcc-dialog__wrap')].filter((d) => getComputedStyle(d).display !== 'none').length,
      };
    }).catch(() => ({}));
    diag.push(`第${k + 1}轮 editVisible=${editVisible} ${JSON.stringify(st)}`);
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(1200);
  }
  if (diag.length) log('  [封面诊断] ' + diag.join(' | '));
  return null;
}

// 投稿时直接「改主封面」：点主封面的「封面设置」→ 上传用户 png → 完成 → 回读主封面 URL。
// 旧实现点 .cover-empty「添加封面」，只会把用户图加成第二张候选封面，
// 主封面仍是视频抽帧（base64），提交后平台保存的就是智能封面，且会触发多封面定向分发。
async function uploadCover(page, coverPath) {
  if (!coverPath || !fs.existsSync(coverPath)) return { ok: false, reason: '本地封面文件不存在' };
  const main = page.locator('.cover-module-main .cover-img').first();
  try { await main.waitFor({ state: 'attached', timeout: 40000 }); }
  catch (e) { return { ok: false, reason: '主封面控件未出现（视频未上传完？）' }; }

  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = await withCoverUp(page, async (urls) => {
      const imgIn = await openCoverDialog(page, main);
      if (!imgIn) return { ok: false, reason: '封面弹窗未打开（主封面区尚未可交互）' };
      await imgIn.setInputFiles(coverPath);
      await page.waitForTimeout(3500);

      for (let i = 0; i < 10; i++) {
        if (await clickVisibleText(page, '确认同步')) { await page.waitForTimeout(2500); continue; }
        if (await clickVisibleText(page, '完成')) { await page.waitForTimeout(2500); continue; }
        break;
      }
      for (let i = 0; i < 40 && !urls.length; i++) await page.waitForTimeout(500);
      if (!urls.length) return { ok: false, reason: '封面上传接口未返回 URL' };
      await page.waitForTimeout(1500);

      const cur = await readMainCover(page);
      const h = coverHash(cur);
      const hit = !!h && urls.some((u) => u.includes(h));
      return {
        ok: hit, url: cur, urls,
        reason: hit ? '主封面已回读命中本次上传的封面' : '主封面仍是默认帧/抽帧',
      };
    });
    log(`  封面第 ${attempt} 次: ${r.ok ? '✓' : '✗'} ${r.reason}`);
    if (r.ok) return r;
    await page.waitForTimeout(1500);
  }
  return { ok: false, reason: '两次尝试都未能把主封面换成用户提供的图片' };
}

const FIND_FORM_SELECT = `function findFormSelect(h) {
  const vis = (el) => { const st = getComputedStyle(el); return el.getClientRects().length > 0 && st.display !== 'none' && st.visibility !== 'hidden'; };
  const h3 = [...document.querySelectorAll('h3')].find((el) => (el.textContent || '').trim() === h);
  if (!h3) return null;
  const hr = h3.getBoundingClientRect();
  const inputs = [...document.querySelectorAll('.bcc-select-input-inner')].filter(vis);
  let best = null, bd = 1e9;
  for (const el of inputs) {
    const r = el.getBoundingClientRect();
    if (r.left < hr.right - 30) continue;
    const dy = Math.abs((r.top + r.height / 2) - (hr.top + hr.height / 2));
    if (dy > 40) continue;
    if (dy < bd) { bd = dy; best = el; }
  }
  return best;
}`;

function pickInput(sel) {
  if (!sel) return null;
  return sel.matches && sel.matches('.bcc-select-input-inner') ? sel : sel.querySelector('.bcc-select-input-inner');
}

async function clickSelectByHeading(page, heading) {
  return await page.evaluate(
    ({ h, findSrc }) => {
      const findFormSelect = eval('(' + findSrc + ')');
      const el = findFormSelect(h);
      if (!el) return false;
      el.click();
      return true;
    },
    { h: heading, findSrc: FIND_FORM_SELECT }
  );
}

async function readSelectByHeading(page, heading) {
  return await page.evaluate(
    ({ h, findSrc }) => {
      const findFormSelect = eval('(' + findSrc + ')');
      const el = findFormSelect(h);
      return el ? el.value || '' : null;
    },
    { h: heading, findSrc: FIND_FORM_SELECT }
  );
}

async function selectCreationStatement(page) {
  const want = cfg.creationStatement || '内容无需标注';
  const cur = await readSelectByHeading(page, '创作声明');
  if (cur === want) return true;

  for (let attempt = 0; attempt < 3; attempt++) {
    const opened = await clickSelectByHeading(page, '创作声明');
    if (!opened) return false;
    await page.waitForTimeout(1500);
    const clicked = await clickVisibleText(page, want);
    await page.waitForTimeout(1200);
    if (!clicked) {
      await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(600);
      continue;
    }
    const got = await readSelectByHeading(page, '创作声明');
    if (got === want) return true;
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(600);
  }
  return false;
}

async function readCategory(page) {
  return await page.evaluate(() => {
    const el = document.querySelector('.select-controller .select-item-cont');
    return el ? el.textContent.replace(/\s+/g, '') : null;
  });
}

async function pickPanelItem(page, text) {
  const loc = page.locator('p.item-cont-main').filter({ hasText: new RegExp('^\\s*' + text + '\\s*$') });
  const n = await loc.count();
  for (let i = 0; i < n; i++) {
    const el = loc.nth(i);
    try {
      await el.scrollIntoViewIfNeeded({ timeout: 3000 });
      await el.click({ timeout: 4000 });
      return true;
    } catch (e) {}
  }
  return false;
}

async function selectCategory(page) {
  const main = cfg.category?.main || '科技';
  const sub = cfg.category?.sub || '数码';
  const want = `${main}${sub}`;

  for (let attempt = 0; attempt < 5; attempt++) {
    const cur = await readCategory(page);
    if (cur && cur.includes(want)) return true;

    await page.locator('.select-controller').first().click({ force: true }).catch(() => {});
    await page.waitForTimeout(2000);

    const okMain = await pickPanelItem(page, want);
    await page.waitForTimeout(1800);

    let got = await readCategory(page);
    if (!got || !got.includes(want)) {
      const okSub = await pickPanelItem(page, sub);
      if (okSub) await page.waitForTimeout(1800);
      got = await readCategory(page);
      if (got && got.includes(want)) return true;
      log(`  分区第 ${attempt + 1} 次未生效（当前 ${got}，主 ${okMain ? '✓' : '✗'}，子 ${okSub ? '✓' : '✗'}）`);
    } else {
      return true;
    }

    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(1500);
  }
  return false;
}

async function pickTimeItem(page, text, column) {
  const items = page.locator('.time-picker-panel-select-item');
  const n = await items.count();
  const boxes = [];
  for (let i = 0; i < n; i++) {
    const b = await items.nth(i).boundingBox().catch(() => null);
    if (!b) continue;
    const t = (await items.nth(i).innerText().catch(() => '')).trim();
    boxes.push({ i, b, t });
  }
  if (!boxes.length) return false;
  const minX = Math.min(...boxes.map((o) => o.b.x));
  const pool = boxes.filter((o) => (column === 'hour' ? o.b.x < minX + 40 : o.b.x >= minX + 40));
  const hit = pool.find((o) => o.t === text);
  if (!hit) return false;
  await items.nth(hit.i).click({ force: true }).catch(() => {});
  return true;
}

async function readTiming(page) {
  return await page.evaluate(() => {
    const d = document.querySelector('.date-picker-date .date-show');
    const t = document.querySelector('.date-picker-timer .date-show');
    return { date: d ? d.textContent.trim() : null, time: t ? t.textContent.trim() : null };
  });
}

async function setTimedPublish(page, offsetMin = 0) {
  let pubTime = process.env.BILI_PUBLISH_TIME || cfg.publishTime || '20:00';
  if (offsetMin > 0 && !process.env.BILI_PUBLISH_TIME) {
    const [h0, m0] = pubTime.split(':').map((x) => parseInt(x, 10));
    const t = new Date();
    t.setHours(h0, m0 + offsetMin, 0, 0);
    pubTime = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
  }
  const [hh, mm] = pubTime.split(':').map((x) => parseInt(x, 10));
  const sw = page.locator('.time-switch-wrp .switch-container').first();
  if (!(await sw.count())) return false;
  const active = await sw.evaluate((el) => String(el.className).includes('active')).catch(() => false);
  if (!active) {
    await sw.click({ force: true }).catch(() => {});
    await page.waitForTimeout(2500);
  }

  const now = new Date();
  const target = new Date(now);
  target.setHours(hh, mm, 0, 0);
  const ahead = target.getTime() - now.getTime();

  if (ahead < 10 * 60 * 1000) {
    const got = await readTiming(page);
    log(`  [补跑] 今天 ${pubTime} 已过，按 ${got.date} ${got.time} 定时发布`);
    return true;
  }

  const want = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const timerCtrl = page.locator('.date-picker-timer').first();
    await timerCtrl.click({ force: true }).catch(() => {});
    await page.waitForTimeout(1800);
    await pickTimeItem(page, String(hh), 'hour');
    await page.waitForTimeout(900);
    await pickTimeItem(page, String(mm).padStart(2, '0'), 'minute');
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(700);

    const got = await readTiming(page);
    if (got.time === want) {
      log(`  定时发布: ${got.date} ${got.time}`);
      await page.keyboard.press('Escape').catch(() => {});
      await page.locator('h3').filter({ hasText: '简介' }).first().click({ force: true }).catch(() => {});
      await page.waitForTimeout(1200);
      return true;
    }
    log(`  定时发布第 ${attempt + 1} 次未生效（读回 ${got.time}），重试`);
  }
  return false;
}

async function existingTitles(page) {
  try {
    const j = await page.evaluate(async () => {
      const r = await fetch(
        'https://member.bilibili.com/x/web/archives?status=is_pubing,pubed,not_pubed&pn=1&ps=50&coop=1&interactive=1',
        { credentials: 'include' }
      );
      return await r.json();
    });
    const list = (j && j.data && j.data.arc_audits) || [];
    return new Set(list.map((a) => ((a.Archive || a).title || '').trim()).filter(Boolean));
  } catch (e) {
    log('  [警告] 查询已有稿件失败，跳过查重: ' + e.message.split('\n')[0]);
    return new Set();
  }
}

async function selectCollection(page, name) {
  if (!name) return true;
  const trigger = page.locator('.video-season .season-enter').first();
  if (!(await trigger.count())) {
    log('  [警告] 未找到合集控件，跳过');
    return false;
  }
  const normName = String(name).replace(/\s+/g, '');
  let cur = ((await page.locator('.video-season .season-enter-text').first().innerText().catch(() => '')) || '').trim();
  if (cur.replace(/\s+/g, '').includes(normName)) {
    log(`  合集已是: ${cur}`);
    return true;
  }

  await trigger.click({ force: true }).catch(() => {});
  await page.waitForTimeout(1200);

  const tryClick = async () => {
    const items = page.locator('.season-dropdown .season-item');
    const n = await items.count();
    for (let i = 0; i < n; i++) {
      const t = ((await items.nth(i).locator('.season-item-title').first().textContent().catch(() => '')) || '').trim();
      if (t.replace(/\s+/g, '').includes(normName)) {
        const it = items.nth(i);
        await it.scrollIntoViewIfNeeded().catch(() => {});
        await it.click({ force: true }).catch(() => {});
        return t;
      }
    }
    return null;
  };

  let hit = await tryClick();
  for (let k = 0; !hit && k < 4; k++) {
    await page.evaluate(() => {
      const c = document.querySelector('.season-dropdown .season-content');
      if (c) c.scrollTop = c.scrollHeight;
    }).catch(() => {});
    await page.waitForTimeout(900);
    hit = await tryClick();
  }

  if (!hit) {
    log(`  [警告] 合集列表无「${name}」`);
    await page.keyboard.press('Escape').catch(() => {});
    return false;
  }

  await page.waitForTimeout(1000);
  cur = ((await page.locator('.video-season .season-enter-text').first().innerText().catch(() => '')) || '').trim();
  const ok = cur.replace(/\s+/g, '').includes(normName);
  log(ok ? `  合集: ${cur}` : `  [警告] 合集设置失败（当前: ${cur || '空'}）`);
  return ok;
}

async function uploadOne(page, item, index = 0) {
  const title = buildTitle(item, cfg);
  const desc = buildDescription(item, cfg);
  const tags = buildTags(item, cfg);
  log(`→ 开始: ${title}`);

  await page.goto(UPLOAD_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4000);

  if (!(await waitLogin(page))) throw new Error('未登录或登录态已失效');

  const input = await findVideoInput(page);
  if (!(await input.count())) throw new Error('找不到上传文件输入框');
  await input.setInputFiles(item.video);
  log('  已投递文件，等待上传与转码…');

  const done = await waitUploadDone(page, cfg.uploadTimeoutSec || 1800);
  if (!done) {
    await dump(page, 'upload-timeout');
    throw new Error('等待上传完成超时');
  }
  log('  上传完成，开始填表');

  if (!(await fillTitle(page, title))) log('  [警告] 标题填写失败');
  if (!(await fillDesc(page, desc))) log('  [警告] 简介填写失败');

  const csOk = await selectCreationStatement(page);
  log(csOk ? `  创作声明: ${cfg.creationStatement || '内容无需标注'}` : '  [警告] 创作声明设置失败');

  const removed = await clearDefaultTags(page);
  log(`  清除默认标签 ${removed} 个`);
  const actualTags = await addTags(page, tags);
  log(`  标签(${actualTags.length}/${tags.length}): ${actualTags.join(' / ')}`);
  const lostTags = tags.filter((t) => !actualTags.includes(t));
  if (lostTags.length) log(`  [警告] 未写入的标签: ${lostTags.join(' / ')}`);

  // 封面铁律：必须把主封面换成用户提供的 png，且回读命中本次上传的 URL，否则不投稿。
  let coverUrls = [];
  if (!item.cover || !fs.existsSync(item.cover)) {
    await dump(page, 'no-cover');
    throw new Error('缺少对应封面，按封面铁律中止投稿');
  }
  const cr = await uploadCover(page, item.cover);
  if (!cr.ok) {
    await dump(page, 'cover-failed');
    throw new Error('封面未能设为用户提供的图片：' + cr.reason + '，按封面铁律中止投稿');
  }
  coverUrls = cr.urls;
  log(`  封面已核验（主封面 hash 命中本地上传）: ${coverHash(cr.url)}`);

  const catOk = await selectCategory(page);
  log(catOk ? `  分区: ${cfg.category.main}-${cfg.category.sub}` : '  [严重] 分区选择失败，未提交');

  if (!catOk) {
    await dump(page, 'no-category');
    throw new Error('分区未能设置，为避免投错分区已中止');
  }

  await selectCollection(page, cfg.collection);

  if ((cfg.publishMode || 'timed') === 'timed') {
    const timed = await setTimedPublish(page, (index || 0) * (cfg.staggerMinutes || 0));
    log(timed ? '  定时发布已设置' : '  [警告] 定时发布设置失败，将按立即发布处理');
  } else {
    log('  发布方式: 立即投稿（提交后自动发布）');
  }

  if (DRY) {
    await page.screenshot({ path: path.join(debugDir, 'dry-' + Date.now() + '.png'), fullPage: true });
    await dump(page, 'dry');
    log('  [dry-run] 已停在提交前，未点击立即投稿');
    return { title, submitted: false };
  }

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(1000);

  let ok = false;
  const submitBtn = page.locator('span.submit-add').first();
  if (await submitBtn.count()) {
    try {
      await submitBtn.scrollIntoViewIfNeeded({ timeout: 5000 });
      await submitBtn.click({ timeout: 10000 });
      ok = true;
    } catch (e) {
      log('  原生点击失败: ' + e.message.split('\n')[0]);
    }
  }
  if (!ok) ok = await clickVisibleText(page, '立即投稿');
  if (!ok) {
    const btn = page.locator('div,button,span').filter({ hasText: /^立即投稿$/ }).last();
    if (await btn.count()) {
      await btn.click({ force: true }).catch(() => {});
      ok = true;
    }
  }
  if (!ok) {
    await dump(page, 'no-submit');
    throw new Error('找不到投稿按钮');
  }
  log('  已点击立即投稿，等待结果…');
  await page.waitForTimeout(1500);
  const diag = await page.evaluate(() => {
    const toasts = [...document.querySelectorAll('[class*=message],[class*=toast],[class*=tip]')]
      .filter((el) => el.getClientRects().length && (el.innerText || '').trim())
      .map((el) => (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60))
      .slice(0, 8);
    const btn = [...document.querySelectorAll('*')].find((el) => (el.innerText || '').trim() === '立即投稿');
    return { url: location.href, toasts, btnClass: btn ? String(btn.className) : null };
  });
  log('  诊断: ' + JSON.stringify(diag));

  const deadline = Date.now() + 40000;
  let verified = null;
  while (Date.now() < deadline) {
    const r = await page.evaluate(() => {
      const t = document.body.innerText || '';
      if (/投稿成功|稿件投递成功|提交成功/.test(t)) return 'success-toast';
      if (/审核中|稿件审核/.test(t)) return 'review';
      if (/请填写|不能为空|错误|失败/.test(t)) return 'error-text';
      return null;
    });
    const url = page.url();
    if (r === 'success-toast' || r === 'review') {
      verified = r;
      break;
    }
    if (/platform\/(upload\/text|home|content)/.test(url) && !/upload\/video\/frame/.test(url)) {
      verified = 'url:' + url.slice(0, 80);
      break;
    }
    await page.waitForTimeout(2000);
  }

  await page.waitForTimeout(3000);
  await dump(page, 'after-submit');
  if (!verified) log('  [注意] 未捕捉到明确的成功提示，请到创作中心确认');
  else log(`  投稿结果: ${verified}`);

  // 平台证据：新稿 Archive.cover 的 hash 必须命中本次 cover/up 返回的 URL。
  if (verified && coverUrls.length) {
    let platformCover = null;
    for (let k = 0; k < 5 && !platformCover; k++) {
      await page.waitForTimeout(1800);
      platformCover = await page.evaluate(async (t) => {
        const u = `https://member.bilibili.com/x/web/archives?status=is_pubing,pubed,not_pubed&pn=1&ps=50&coop=1&interactive=1&keyword=${encodeURIComponent(t)}`;
        const r = await fetch(u, { credentials: 'include' });
        const j = await r.json();
        const list = (j && j.data && j.data.arc_audits) || [];
        const hit = list.find((a) => ((a.Archive || a).title || '').trim() === t);
        return hit ? ((hit.Archive || hit).cover || null) : null;
      }, title).catch(() => null);
    }
    const ph = coverHash(platformCover);
    const hit = !!ph && coverUrls.some((u) => u.includes(ph));
    if (hit) log('  ✓ 平台证据：新稿封面命中本次上传的本地封面');
    else {
      log('  [警告] 平台证据：新稿封面未命中本次上传的封面，需补换');
      const f = path.resolve(ROOT, './data/cover-needs-fix.json');
      let arr = [];
      try { arr = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) {}
      arr.push({ at: localStamp(), title, cover: platformCover, urls: coverUrls, local: item.cover });
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, JSON.stringify(arr, null, 2), 'utf8');
      log('  已记录待补换: ' + f);
    }
  }
  return { title, submitted: !!verified };
}

function acquireLock() {
  const lockFile = path.resolve(ROOT, './data/run.lock');
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  if (fs.existsSync(lockFile)) {
    const ageMin = (Date.now() - fs.statSync(lockFile).mtimeMs) / 60000;
    if (ageMin < 180) return null;
  }
  fs.writeFileSync(lockFile, String(process.pid), 'utf8');
  return lockFile;
}

function releaseLock(lockFile) {
  try {
    if (lockFile && fs.existsSync(lockFile)) fs.unlinkSync(lockFile);
  } catch (e) {}
}

(async () => {
  const lockFile = acquireLock();
  if (!lockFile) {
    log('已有任务在运行（锁未过期），本次退出');
    return;
  }
  process.on('exit', () => releaseLock(lockFile));
  process.on('SIGINT', () => process.exit(1));
  process.on('SIGTERM', () => process.exit(1));
  process.on('uncaughtException', (e) => {
    log('未捕获异常: ' + e.message);
    process.exit(1);
  });
  let { items, state } = pickQueue(args.includes('--file') ? 999 : LIMIT);
  const fi = args.indexOf('--file');
  if (fi >= 0 && args[fi + 1]) {
    const kw = args[fi + 1];
    items = items.filter((it) => it.base.includes(kw)).slice(0, LIMIT);
  }
  if (!items.length) {
    log('没有待上传的视频（或已全部完成）');
    return;
  }
  const today = localDate();
  if (!args.includes('--force') && !DRY && state.lastRunDate === today) {
    log(`今天已执行过（${state.lastRunDate}），跳过。需要强制再跑请加 --force`);
    return;
  }
  log(`本轮计划 ${items.length} 条${DRY ? '（演练模式）' : ''}`);

  const ctx = await chromium.launchPersistentContext(
    profileDir,
    browserLaunchOptions(cfg, { viewport: { width: 1500, height: 950 } })
  );
  const page = ctx.pages()[0] || (await ctx.newPage());

  await page.goto('https://member.bilibili.com/platform/home', { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.waitForTimeout(3000);
  const existing = await existingTitles(page);
  log(`账号已有稿件 ${existing.size} 条，用于查重`);

  state.skipped = state.skipped || {};
  const skipped = [];
  const skippedNoCover = [];
  items = items.filter((it) => {
    const t = buildTitle(it, cfg);
    if (it.missingCover) {
      skippedNoCover.push(it);
      state.skipped[it.base] = { at: localStamp(), title: t, reason: 'missing-cover' };
      return false;
    }
    if (existing.has(t.trim())) {
      skipped.push(it);
      state.skipped[it.base] = { at: localStamp(), title: t, reason: 'already-exists' };
      return false;
    }
    return true;
  });
  if (skippedNoCover.length) {
    saveState(state);
    log(`跳过 ${skippedNoCover.length} 条（无对应封面，按封面铁律不投稿）: ${skippedNoCover.map((x) => x.base).join(' / ')}`);
  }
  if (skipped.length) {
    saveState(state);
    log(`跳过 ${skipped.length} 条（账号上已存在同名稿件）: ${skipped.map((x) => x.base).join(' / ')}`);
  }
  if (!items.length) {
    log('查重后没有需要上传的稿件');
    await ctx.close();
    return;
  }

  let fail = 0;
  let idx = 0;
  let consecFail = 0;
  let lastSubmit = 0;
  const gapMs = (cfg.gapSeconds || 90) * 1000;
  for (const item of items) {
    if (lastSubmit && Date.now() - lastSubmit < gapMs) {
      const wait = gapMs - (Date.now() - lastSubmit);
      log(`  距上一条 ${Math.round((Date.now() - lastSubmit) / 1000)} 秒，再等 ${Math.round(wait / 1000)} 秒`);
      await page.waitForTimeout(wait);
    }
    try {
      const r = await uploadOne(page, item, idx);
      if (r.submitted) {
        state.done[item.base] = { at: localStamp(), title: r.title };
        state.lastRun = localStamp();
        state.lastRunDate = today;
        saveState(state);
        log(`✓ 完成: ${r.title}`);
        idx++;
        consecFail = 0;
        lastSubmit = Date.now();
      }
    } catch (e) {
      fail++;
      consecFail++;
      log(`✗ 失败: ${item.base} — ${e.message}`);
      await dump(page, 'error');
      if (consecFail >= 3) {
        log('连续失败 3 次，中止本轮');
        break;
      }
      await page.goto(UPLOAD_URL, { waitUntil: 'domcontentloaded' }).catch(() => {});
      await page.waitForTimeout(4000);
      continue;
    }
  }

  if (KEEP_OPEN || DRY) {
    log('浏览器保持打开 1 分钟后自动关闭');
    await page.waitForTimeout(60 * 1000);
  }
  await ctx.close();
  releaseLock(lockFile);
  log(`本轮结束，成功 ${items.length - fail}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
