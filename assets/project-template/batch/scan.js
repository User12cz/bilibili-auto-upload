// 扫描素材根目录下的全部 mp4，匹配平台标题/封面/简介，并结合平台稿件状态生成台账数据。
// 用法：node batch/scan.js                                  （扫描 config.json 的 batchPeople 全部目录）
//       node batch/scan.js --folder "<素材子目录绝对路径>"     （只给一个文件夹）
// 注意：本脚本为作者本机自用版，PROJ 相对层级与平台快照路径需按 batch/README.md 调整。
const fs = require('fs');
const path = require('path');
const PROJ = path.join(__dirname, '..', '..');
const { listItems, buildTitle } = require(path.join(PROJ, 'lib/items.js'));
const BASE = JSON.parse(fs.readFileSync(path.join(PROJ, 'config.json'), 'utf8'));
const OV = JSON.parse(fs.readFileSync(path.join(PROJ, 'accounts/account2.json'), 'utf8'));
const cfg = { ...BASE, ...OV };
const PLATFORM = path.join(__dirname, 'platform-all.json');
const OUT = path.join(__dirname, 'inventory-data.json');

// 人名/目录清单由 config.json 提供（sourceRoot + batchPeople），代码内不保留任何具体人名。
const ROOT = cfg.sourceRoot;
const PEOPLE = (cfg.batchPeople || []).map((n) => ({ name: n, root: path.join(ROOT, n) }));
if (!PEOPLE.length) { console.error('config.json 未配置 batchPeople'); process.exit(2); }
const norm = (s) => String(s || '').replace(/[®™©]/g, '').replace(/\s+/g, '')
  .replace(/[：:·・\-—_]/g, '').toLowerCase();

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

function bjTime(sec) {
  if (!sec || sec <= 0) return '';
  return new Date(sec * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}

const args = process.argv.slice(2);
const fi = args.indexOf('--folder');
const single = fi >= 0 ? args[fi + 1] : null;

const platform = JSON.parse(fs.readFileSync(PLATFORM, 'utf8'));
const pmap = new Map();
for (const r of platform.rows) {
  const k = norm(r.title);
  if (!pmap.has(k)) pmap.set(k, r);
}

// 已补换记录：平台 cover 与补换时记录一致，可作为「封面是用户提供的」历史证据。
const fixStatePath = path.join(PROJ, 'data/cover-fix-state.json');
let fixDone = {};
try { fixDone = JSON.parse(fs.readFileSync(fixStatePath, 'utf8')).done || {}; } catch (e) {}
const needsFix = new Set();
try {
  const arr = JSON.parse(fs.readFileSync(path.join(PROJ, 'data/cover-needs-fix.json'), 'utf8'));
  arr.forEach((x) => needsFix.add(norm(x.title)));
} catch (e) {}

const people = {};
const warnings = [];
for (const p of PEOPLE) {
  if (single && !single.startsWith(p.root)) continue;
  const roots = single ? [single] : walk(p.root, 0, []);
  if (!fs.existsSync(p.root) && !single) warnings.push(`${p.name} 根目录不存在：${p.root}（检查 config.json 的 sourceRoot 与目录名）`);
  const rows = [];
  for (const dir of roots) {
    const cfg = { ...BASE, ...OV, _account: 'account2', sourceDir: dir };
    let items;
    try { items = listItems(cfg); } catch (e) { warnings.push(`无法读取 ${dir}: ${e.message}`); continue; }
    // 前缀回退：txt/png 名带英文原名或时间戳后缀时，别名表可能没覆盖；
    // 只要同目录里有以 mp4 名为前缀的文件，就视为素材存在（不误报「缺简介」）。
    let entries = [];
    try { entries = fs.readdirSync(dir); } catch (e) {}
    const txts = entries.filter((f) => /\.txt$/i.test(f)).map((f) => ({ name: f, base: f.replace(/\.txt$/i, '') }));
    const imgs = entries.filter((f) => /\.(png|jpg|jpeg)$/i.test(f)).map((f) => ({ name: f, base: f.replace(/\.[^.]+$/, '') }));
    const byPrefix = (arr, base) => {
      const c = arr.filter((x) => x.base.startsWith(base));
      if (!c.length) return null;
      c.sort((a, b) => a.base.length - b.base.length);
      return c[0].name;
    };
    for (const it of items) {
      const vbase = it.base.replace(/_batch$/i, '');
      let txtPath = it.txt, coverPath = it.cover;
      if (!txtPath) {
        const hit = byPrefix(txts, vbase);
        if (hit) txtPath = path.join(dir, hit);
      }
      if (!coverPath) {
        const hit = byPrefix(imgs, vbase);
        if (hit) coverPath = path.join(dir, hit);
      }
      const title = buildTitle(it, cfg);
      const pr = pmap.get(norm(title));
      let status = '未发布';
      if (pr && pr.state === 0) status = '已发布';
      else if (pr && (pr.state === -40 || (pr.dtime && pr.state !== 0))) status = '定时发布中';
      else if (pr && pr.state !== 0) status = '未发布';
      const when = pr ? (pr.state === 0 ? bjTime(pr.ptime) : bjTime(pr.dtime)) : '';
      rows.push({
        person: p.name,
        folder: path.relative(p.root, dir).split(path.sep).join('/'),
        file: path.basename(it.video),
        title,
        status,
        when,
        bvid: pr ? pr.bvid : '',
        platformCover: pr ? pr.cover : '',
        ab: pr ? pr.ab : '',
        cover: coverPath || '',
        coverName: coverPath ? path.basename(coverPath) : '',
        txt: txtPath || '',
        txtName: txtPath ? path.basename(txtPath) : '',
        missingCover: !coverPath,
        fixRecord: pr && fixDone[pr.bvid] ? fixDone[pr.bvid].cover : '',
        needsFix: needsFix.has(norm(title)),
      });
    }
  }
  // 同名/改名重复：同一人内平台标题归一化后重复出现
  const cnt = {};
  rows.forEach((r) => { const k = norm(r.title); cnt[k] = (cnt[k] || 0) + 1; });
  rows.forEach((r) => { r.dupTitle = cnt[norm(r.title)] > 1; });
  people[p.name] = rows;
}

const out = {
  at: new Date().toLocaleString('zh-CN'),
  platformAt: platform.at,
  platformTotal: platform.total,
  people,
  warnings,
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 2), 'utf8');
for (const [name, rows] of Object.entries(people)) {
  const st = {};
  rows.forEach((r) => { st[r.status] = (st[r.status] || 0) + 1; });
  console.log(`${name}: ${rows.length} 个视频 | 状态 ${JSON.stringify(st)} | 缺封面 ${rows.filter((r) => !r.cover).length} | 缺简介 ${rows.filter((r) => !r.txt).length} | 重复标题 ${rows.filter((r) => r.dupTitle).length}`);
}
warnings.forEach((w) => console.log('  警告: ' + w));
console.log('已写出', OUT);
