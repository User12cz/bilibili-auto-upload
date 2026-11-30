// 计划：按素材根目录枚举候选项，生成当天投稿计划（日期在运行时取）。
// 素材根目录取 config.json 的 sourceRoot；4K 视频标题加【4K】前缀；简介不留空行（已在 lib/items.js）。
// 4K 判定：ffprobe 探测入选 mp4 的 width>=3840，把 base 的 norm 写入 data/4k-titles.json，
// 使 upload.js 的 buildTitle() 在投稿时才加前缀（台账/核验同口径）。
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const PROJ = path.join(__dirname, '..', '..');
const { listItems, buildTitle, norm, reloadFourK } = require(path.join(PROJ, 'lib/items.js'));

const BASE = JSON.parse(fs.readFileSync(path.join(PROJ, 'config.json'), 'utf8'));
const OV = JSON.parse(fs.readFileSync(path.join(PROJ, 'accounts/account2.json'), 'utf8'));
const cfg = { ...BASE, ...OV };

// ffprobe 走配置或 PATH；缺失时 probe() 会失败并打一行 warning（不再硬编码本机路径）。
const FFPROBE = cfg.ffprobePath || 'ffprobe';
const ROOT = cfg.sourceRoot || '';

// 人名/目录清单由 config.json 提供（sourceRoot + batchPeople），代码内不保留任何具体人名。
const PEOPLE = (cfg.batchPeople || []).map((n) => ({ name: n, root: path.posix.join(ROOT, n) }));
if (!PEOPLE.length) { console.error('config.json 未配置 batchPeople'); process.exit(2); }

const platform = JSON.parse(fs.readFileSync(path.join(PROJ, '.tmp/inventory/platform-all.json'), 'utf8'));
const pset = new Set(platform.rows.map((r) => norm(r.title)));
const done = JSON.parse(fs.readFileSync(path.join(PROJ, 'accounts/account2/state.json'), 'utf8')).done || {};

function walk(dir, depth, out) {
  if (depth > 4) return out;
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return out; }
  const hasMp4 = ents.some((e) => e.isFile() && /\.mp4$/i.test(e.name));
  if (hasMp4) { out.push(dir); return out; }
  for (const e of ents) {
    if (!e.isDirectory()) continue;
    if (/^(Adobe Premiere Pro Auto-Save|\.|__)/.test(e.name)) continue;
    walk(path.join(dir, e.name), depth + 1, out);
  }
  return out;
}

const num = (s) => { const m = String(s).match(/\d+/); return m ? parseInt(m[0], 10) : 1e9; };
const stat = {}, byPerson = {};
for (const p of PEOPLE) {
  if (!fs.existsSync(p.root)) { stat[p.name] = { exists: false }; byPerson[p.name] = []; continue; }
  const dirs = walk(p.root, 0, []);
  const cand = [];
  const s = { exists: true, dirs: dirs.length, mp4: 0, done: 0, platform: 0, noCover: 0, dup: 0, avail: 0 };
  const seen = new Set();
  for (const dir of dirs) {
    let items;
    try { items = listItems({ ...cfg, sourceDir: dir }); } catch (e) { continue; }
    for (const it of items) {
      s.mp4++;
      const title = buildTitle(it, cfg);
      const k = norm(title);
      if (done[it.base]) { s.done++; continue; }
      if (pset.has(k)) { s.platform++; continue; }
      if (!it.cover || !fs.existsSync(it.cover)) { s.noCover++; continue; }
      if (!fs.existsSync(it.video)) continue;
      if (seen.has(k)) { s.dup++; continue; }
      seen.add(k);
      const folder = path.relative(p.root, dir).split(path.sep).join('/');
      cand.push({
        person: p.name, root: p.root, folder,
        dir: path.posix.join(p.root, folder),
        base: it.base, file: path.basename(it.video), title,
        cover: it.cover, txt: it.txt || '',
        coverName: it.cover ? path.basename(it.cover) : '',
        txtName: it.txt ? path.basename(it.txt) : '',
        key: k,
      });
    }
  }
  cand.sort((a, b) => num(a.folder) - num(b.folder) || a.file.localeCompare(b.file, 'zh'));
  s.avail = cand.length;
  stat[p.name] = s;
  byPerson[p.name] = cand;
}

// 按用户列出的目录顺序取满 70 条。
const picked = [];
for (const p of PEOPLE) for (const r of byPerson[p.name]) { if (picked.length >= 70) break; picked.push(r); }

// 用户选择立即发布：只保留投稿顺序，不设置定时档位。
picked.forEach((r, i) => {
  r.slotIndex = i;
  r.pubTime = '立即';
  r.expectedDtime = 0;
  r.expectedAt = '';
});

// 探测分辨率：生成 4K 前缀表（在 buildTitle 之前探测，用未加前缀的 base norm 作键）。
// ffprobe 缺失/不可执行时只打一次 warning，然后跳过 4K 探测（不静默降级）。
let ffprobeWarned = false;
function probe(video) {
  try {
    const out = execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height', '-of', 'csv=s=x:p=0', video],
      { encoding: 'utf8', timeout: 30000 });
    const m = String(out).trim().match(/(\d+)x(\d+)/);
    return m ? { w: +m[1], h: +m[2] } : { w: 0, h: 0 };
  } catch (e) {
    if (!ffprobeWarned) {
      ffprobeWarned = true;
      console.warn(`[警告] 未检测到可用的 ffprobe（${FFPROBE}），跳过 4K 探测，本轮标题不加【4K】前缀。可在 config.json 配置 ffprobePath，或把 ffmpeg 加入 PATH。`);
    }
    return { w: 0, h: 0 };
  }
}
const fourK = [];
for (const r of picked) {
  const dim = probe(path.join(r.dir, r.file));
  r.w = dim.w; r.h = dim.h;
  r.is4K = dim.w >= 3840 || dim.h >= 3840;
  if (r.is4K) fourK.push(norm(r.base));
}
fs.writeFileSync(path.join(PROJ, 'data/4k-titles.json'), JSON.stringify([...new Set(fourK)], null, 2) + '\n', 'utf8');
reloadFourK(); // 清掉上面的旧缓存，让重新生成的标题带上【4K】前缀

// 前缀表写好后，重新用 buildTitle() 生成真正的投稿标题（含【4K】）。
for (const r of picked) {
  const items = listItems({ ...cfg, sourceDir: r.dir });
  const it = items.find((x) => x.base === r.base);
  r.title = it ? buildTitle(it, cfg) : r.title;
  delete r.key;
}
const composition = {};
picked.forEach((r) => { composition[r.person] = (composition[r.person] || 0) + 1; });
const out = {
  at: new Date().toLocaleString('zh-CN'),
  need: 70,
  root: ROOT,
  publishMode: 'immediate',
  publishStart: '立即发布',
  stepMinutes: 0,
  sourceOrder: PEOPLE.map((p) => p.root),
  composition, stat,
  filter: '排除 state.done 断点、平台快照已有标题、缺对应封面 png、同轮标题重复；缺简介不算问题',
  fourKCount: fourK.length,
  check: {
    total: picked.length,
    fourK: picked.filter((r) => r.is4K).length,
    prefixOk: picked.filter((r) => r.is4K ? r.title.startsWith('【4K】') : !r.title.startsWith('【4K】')).length,
    noBlankInDesc: picked.filter((r) => {
      if (!r.txt) return true;
      const raw = fs.readFileSync(r.txt, 'utf8').replace(/\r\n/g, '\n');
      return raw.split('\n').filter((l) => l.trim() === '').length === 0;
    }).length,
    orderUnique: picked.length,
  },
  plan: picked,
};
fs.writeFileSync(path.join(__dirname, 'plan.json'), JSON.stringify(out, null, 2), 'utf8');

console.log('=== 各目录可投统计 ===');
for (const [n, s] of Object.entries(stat)) console.log(' ', n, JSON.stringify(s));
console.log('=== 计划 ===', picked.length, '| 组成', JSON.stringify(composition));
console.log('4K 条数', out.check.fourK, '| 前缀正确', out.check.prefixOk, '| 原始txt无空行', out.check.noBlankInDesc);
picked.filter((r) => r.is4K).forEach((r) => console.log('  4K:', r.title, r.w + 'x' + r.h, Math.round(fs.statSync(path.join(r.dir, r.file)).size / 1024 / 1024) + 'MB'));
console.log('前 5 条:'); picked.slice(0, 5).forEach((r) => console.log(' ', r.person, r.folder, r.title));
