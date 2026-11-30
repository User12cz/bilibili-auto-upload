const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function getArg(argv, flag) {
  const i = argv.indexOf(flag);
  if (i < 0) return null;
  return argv[i + 1] || null;
}

function loadConfig(argv = process.argv.slice(2)) {
  const baseFile = path.join(ROOT, 'config.json');
  const base = JSON.parse(fs.readFileSync(baseFile, 'utf8'));
  const account = getArg(argv, '--account');
  if (!account) return { ...base, _account: null };

  const accFile = path.join(ROOT, 'accounts', `${account}.json`);
  if (!fs.existsSync(accFile)) {
    throw new Error(`找不到账号配置：accounts/${account}.json（请先复制模板并填写）`);
  }
  const ov = JSON.parse(fs.readFileSync(accFile, 'utf8'));
  const cfg = { ...base, ...ov, _account: account };
  if (!cfg.profileDir) cfg.profileDir = `./accounts/${account}/profile`;
  if (!cfg.stateFile) cfg.stateFile = `./accounts/${account}/state.json`;
  if (!cfg.logDir) cfg.logDir = `./logs/${account}`;
  return cfg;
}

function resolveProfileDir(cfg) {
  const p = cfg.browser && cfg.browser.userDataDir ? cfg.browser.userDataDir : cfg.profileDir || './browser-profile';
  return path.isAbsolute(p) ? p : path.resolve(ROOT, p);
}

function resolveStateFile(cfg) {
  const p = cfg.stateFile || './data/state.json';
  return path.isAbsolute(p) ? p : path.resolve(ROOT, p);
}

function browserLaunchOptions(cfg, base = {}) {
  const opts = {
    headless: false,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    args: ['--disable-blink-features=AutomationControlled'],
    ...base,
  };
  if (cfg.storageState) {
    const sp = path.isAbsolute(cfg.storageState) ? cfg.storageState : path.resolve(ROOT, cfg.storageState);
    if (fs.existsSync(sp)) opts.storageState = sp;
  }
  if (cfg.browser) {
    if (cfg.browser.channel) opts.channel = cfg.browser.channel;
    if (cfg.browser.executablePath) opts.executablePath = cfg.browser.executablePath;
    if (cfg.browser.headless !== undefined) opts.headless = cfg.browser.headless;
  }
  return opts;
}

module.exports = { ROOT, loadConfig, resolveProfileDir, resolveStateFile, browserLaunchOptions, getArg };
