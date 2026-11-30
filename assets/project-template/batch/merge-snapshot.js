// 以现有完整快照为老稿基础，并入本轮 70 条立即发布证据（bvid 覆盖/追加）。
// 不用 batch/refresh-platform.js 直接覆盖，避免只回最新 1000 条冲掉历史证据。
const fs = require('fs');
const path = require('path');
const DIR = __dirname;
const SNAP = path.join(DIR, 'platform-all.json');
const snap = JSON.parse(fs.readFileSync(SNAP, 'utf8'));
const chk = JSON.parse(fs.readFileSync((process.env.REMAIN_JSON || path.join(DIR, 'remaining.json')), 'utf8'));

const merged = new Map();
for (const r of snap.rows) if (r.bvid) merged.set(r.bvid, r);
let added = 0, updated = 0;
for (const r of (chk.submittedRows || [])) if (r.bvid) {
  if (merged.has(r.bvid)) updated++;
  else added++;
  merged.set(r.bvid, { ...(merged.get(r.bvid) || {}),
    bvid: r.bvid, title: r.title, cover: r.coverUrl, state: r.state,
    dtime: r.dtime, ptime: r.ptime, ab: r.ab, stateDesc: '' });
}
const rows = [...merged.values()];
const byState = {};
rows.forEach((r) => { byState[r.state] = (byState[r.state] || 0) + 1; });
const total = Math.max(snap.total || 0, Number(chk.total) || 0);
fs.writeFileSync(SNAP, JSON.stringify({
  at: new Date().toLocaleString('zh-CN') + ' 合并快照（完整老稿 + 11-29 本轮 70 条立即发布证据）',
  total, rows,
}, null, 2), 'utf8');
console.log('合并后行数', rows.length, '| 新增', added, '| 覆盖', updated, '| total', total, '| state', JSON.stringify(byState));
const hit = (chk.submittedRows || []).every((r) => merged.has(r.bvid));
console.log('本轮 70 条证据全部在快照中:', hit);
if (!hit) process.exit(2);
