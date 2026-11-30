const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { loadConfig, resolveStateFile } = require('./config');
const { localDate } = require('./date');
const cfg = loadConfig();
const { listItems, buildTitle, buildDescription, buildTags } = require('../lib/items');

function statePath() {
  return resolveStateFile(cfg);
}

function loadState() {
  const p = statePath();
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    return { done: {}, lastRun: null };
  }
}

function saveState(s) {
  const p = statePath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(s, null, 2), 'utf8');
}

function log(line) {
  const dir = path.resolve(ROOT, cfg.logDir || './logs');
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${localDate()}.log`);
  const msg = `[${new Date().toLocaleString('zh-CN')}] ${line}`;
  fs.appendFileSync(f, msg + '\n', 'utf8');
  console.log(msg);
}

function pickQueue(limit) {
  const state = loadState();
  const items = listItems(cfg).filter((it) => !state.done[it.base]);
  return { items: items.slice(0, limit), state, total: items.length };
}

module.exports = { ROOT, cfg, loadState, saveState, log, pickQueue, buildTitle, buildDescription, buildTags };
