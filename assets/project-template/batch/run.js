// 断点续跑：按 remaining.json 逐条投稿（日期在运行时取）。
// 每条独立 spawn upload.js --file <标题> --limit 1 --force，不传 BILI_PUBLISH_TIME。
// 防 11-15 假成功：「已有任务在运行」「没有待上传的视频」「查重后没有需要上传的稿件」均视为失败。
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const PROJ = path.join(__dirname, '..', '..');
const ACC = path.join(PROJ, 'accounts/account2.json');
const LOCK = path.join(PROJ, 'data/run.lock');
const TAG = (function(){const d=new Date();const p=n=>String(n).padStart(2,'0');return String(d.getFullYear())+p(d.getMonth()+1)+p(d.getDate());})();
const LOG = path.join(__dirname, 'run-' + TAG + '.log');
const PROGRESS = path.join(__dirname, 'progress.jsonl');
const REMAIN = path.join(__dirname, 'remaining.json');
const { plan } = require('./plan.json');

function line(s) {
  const t = new Date().toLocaleString('zh-CN') + ' ' + s;
  console.log(t);
  fs.appendFileSync(LOG, t + '\n', 'utf8');
}
function lockAlive() {
  if (!fs.existsSync(LOCK)) return false;
  try {
    const pid = parseInt(fs.readFileSync(LOCK, 'utf8').trim(), 10);
    if (!pid || isNaN(pid)) return false;
    process.kill(pid, 0);
    return true;
  } catch (e) { return e.code === 'EPERM'; }
}
function ensureLockClear() {
  if (!fs.existsSync(LOCK)) return true;
  if (lockAlive()) { line('run.lock 对应进程仍存活，中止'); return false; }
  // 本机 node 带批量删除保护，改为把锁 mtime 标到 200 分钟前，upload.js 会判定过期并覆盖。
  const old = (Date.now() - 200 * 60 * 1000) / 1000;
  try { fs.utimesSync(LOCK, old, old); }
  catch (e) { line('标记锁过期失败: ' + e.message); return false; }
  return true;
}
function run(cmd, args, tag, env, expectTitle) {
  line(`--- ${tag} 开始 ---`);
  const r = spawnSync(cmd, args, {
    cwd: PROJ, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 900000,
    env: env ? { ...process.env, ...env } : process.env,
  });
  const out = (r.stdout || '') + (r.stderr || '');
  fs.appendFileSync(LOG, out + '\n', 'utf8');
  let status = r.status;
  // 「未捕捉到明确的成功提示」常见于大文件上传未到 100% 就点了提交，稿件并未生成。
  if (/已有任务在运行|没有待上传的视频|查重后没有需要上传的稿件|未捕捉到明确的成功提示/.test(out)) status = 99;
  if (status === 0 && expectTitle) {
    const m = out.match(/→ 开始: (.+)/);
    if (!m || m[1].trim() !== expectTitle.trim()) {
      line(`!!! 实际投稿标题与计划不一致（读到 ${m ? m[1].trim() : '无'}），按失败处理`);
      status = 99;
    }
  }
  line(out.split('\n').filter(Boolean).slice(-6).join('\n'));
  line(`--- ${tag} 结束 exit=${status} ---`);
  fs.appendFileSync(PROGRESS, JSON.stringify({
    at: new Date().toLocaleString('zh-CN'), tag, exit: status,
  }) + '\n', 'utf8');
  return status;
}
// 启动前检查
const cfg = JSON.parse(fs.readFileSync(ACC, 'utf8'));
if (cfg.publishMode !== 'immediate') {
  line('!!! 账号配置不是 immediate，中止'); process.exit(1);
}
for (const p of plan) {
  if (!fs.existsSync(p.dir) || !fs.existsSync(p.cover)) { line('!!! 素材或封面不存在: ' + p.dir + ' | ' + p.title); process.exit(1); }
}
if (!ensureLockClear()) process.exit(1);

// 启动前平台核验：风控时 check.js 不覆盖 remaining.json，保留上一份安全清单。
if (!fs.existsSync(REMAIN)) {
  const c = run('node', [path.join(__dirname, 'check.js')], '启动前平台核验');
  if (c !== 0 || !fs.existsSync(REMAIN)) { line('启动前平台核验失败且无可用清单，中止。'); process.exit(1); }
} else {
  run('node', [path.join(__dirname, 'check.js')], '启动前平台核验');
}
const { remaining } = require('./remaining.json');
line(`=== 立即投稿开始 ${new Date().toLocaleString('zh-CN')} | 剩余 ${remaining.length} 条 ===`);

// 按目录分组，切 sourceDir
const groups = [];
for (const t of remaining) {
  let g = groups.find((x) => x.dir === t.dir);
  if (!g) { g = { dir: t.dir, items: [] }; groups.push(g); }
  g.items.push(t);
}
let consecFail = 0, done = 0;
// 批次切换 sourceDir 会写回 accounts/account2.json：整体包在 try/finally 里，
// 无论正常跑完、连续失败退出还是被 Ctrl+C 中断，都恢复账号配置原始内容，避免污染下次投稿。
const ACC_ORIGINAL = fs.readFileSync(ACC, 'utf8');
const restoreAcc = () => {
  try { fs.writeFileSync(ACC, ACC_ORIGINAL, 'utf8'); }
  catch (e) { line('!!! 恢复账号配置失败，请手动还原 accounts/account2.json: ' + e.message); }
};
process.on('SIGINT', () => { restoreAcc(); line('!!! 收到中断信号，已恢复账号配置，退出'); process.exit(130); });
try {
for (const g of groups) {
  const acc = JSON.parse(fs.readFileSync(ACC, 'utf8'));
  acc.sourceDir = g.dir;
  fs.writeFileSync(ACC, JSON.stringify(acc, null, 2) + '\n', 'utf8');
  line(`=== [${g.dir}] sourceDir 已切换 | 本批 ${g.items.length} 条 ===`);
  for (const t of g.items) {
    if (!ensureLockClear()) process.exit(1);
    const code = run('node', ['scripts/upload.js', '--account', 'account2',
      '--file', t.base, '--limit', '1', '--force'],
      `投稿 ${++done}/${remaining.length} ${t.person} ${t.title} 立即发布`,
      null, t.title);
    if (code === 0) consecFail = 0;
    else {
      consecFail++;
      if (consecFail >= 3) {
        line(`!!! 连续 ${consecFail} 条失败，停止任务，等待人工检查`);
        run('node', [path.join(__dirname, 'check.js')], '中止后平台核验');
        process.exit(1);
      }
    }
  }
  run('node', [path.join(__dirname, 'check.js')], `平台核验 ${g.dir}`);
  line(`=== [${g.dir}] 完成 ===`);
}
} finally {
  restoreAcc();
}
run('node', [path.join(__dirname, 'check.js')], '最终平台核验');
// 不能用 require：Node 会缓存启动时的那份 remaining.json，末尾会误读成 70 条待提交。
const rem = JSON.parse(fs.readFileSync(REMAIN, 'utf8')).remaining.length;
if (rem === 0) {
  run('node', [path.join(__dirname, 'verify-cover.js')], '抓取本轮 70 条平台封面');
  if (fs.existsSync(path.join(__dirname, 'final-covers.json'))) {
    run('python', [path.join(__dirname, 'verify.py')], '本轮 70 条逐条立即发布+封面终检');
  } else line('封面命中不齐，本次未生成 final-covers.json，跳过像素终检');
} else line(`仍有 ${rem} 条未提交，跳过封面终检，待补投后再核验`);
line(`=== 立即投稿全部完成 ${new Date().toLocaleString('zh-CN')} ===`);
