const fs = require('fs');
const path = require('path');
const { autoTags } = require('./autotag');

const ALIAS_FILE = path.join(__dirname, '..', 'data', 'title-alias.json');
const FOURK_FILE = path.join(__dirname, '..', 'data', '4k-titles.json');

function baseNorm(s) {
  return String(s)
    .replace(/\.00_\d+_\d+_\d+.*$/i, '')
    .replace(/[®™©]/g, '')
    .replace(/\s+/g, '')
    .replace(/[：:·・\-—_]/g, '')
    .toLowerCase()
    .replace(/^sandvikcoromant/, '');
}

// 成片 mp4 自带 _batch 后缀，投稿标题与素材匹配时都要先去掉。
function norm(s) {
  return baseNorm(String(s).replace(/_batch$/i, ''));
}

// title-alias.json：键=封面/简介的原始名，值=成片 mp4 的 base。
// 建「成片 norm -> [原始 norm...]」的候选键表，供 listItems 查三件套。
let aliasKeys = null;
function loadAliasKeys() {
  if (aliasKeys) return aliasKeys;
  aliasKeys = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(ALIAS_FILE, 'utf8'));
    for (const [orig, produced] of Object.entries(raw)) {
      if (orig.startsWith('_')) continue;
      const from = norm(produced);
      const to = norm(orig);
      if (!aliasKeys.has(from)) aliasKeys.set(from, []);
      const arr = aliasKeys.get(from);
      if (!arr.includes(to)) arr.push(to);
    }
  } catch (e) {}
  return aliasKeys;
}

function keysFor(name) {
  const k = norm(name);
  return [k, ...(loadAliasKeys().get(k) || [])];
}

// 4K 视频标题前缀表：由每轮计划脚本按 ffprobe 分辨率生成，键为成片 base 的 norm。
// 原片与 _batch 成片共用同一 norm，所以两者都会命中，标题口径一致。
let fourKSet = null;
function loadFourK() {
  if (fourKSet) return fourKSet;
  fourKSet = new Set();
  try {
    const raw = JSON.parse(fs.readFileSync(FOURK_FILE, 'utf8'));
    (Array.isArray(raw) ? raw : Object.keys(raw)).forEach((k) => fourKSet.add(norm(k)));
  } catch (e) {}
  return fourKSet;
}
// 计划脚本写完 4k-titles.json 后需清缓存，否则同一进程内 buildTitle 仍用旧表（前缀不生效）。
function reloadFourK() { fourKSet = null; }

function loadTags(tagsFile) {
  try {
    const raw = JSON.parse(fs.readFileSync(tagsFile, 'utf8'));
    const map = new Map();
    for (const [k, v] of Object.entries(raw)) map.set(norm(k), v);
    return map;
  } catch (e) {
    return new Map();
  }
}

function assertSourceDir(dir) {
  if (dir === undefined || dir === null || String(dir).trim() === '') {
    throw new Error('未配置素材目录：请把 config.json 的 sourceDir 改成你本机素材目录的绝对路径');
  }
  if (/[<>]/.test(String(dir)) || /^[\[{]/.test(String(dir))) {
    throw new Error(`素材目录还是占位符（${dir}）：请改成你本机素材目录的绝对路径`);
  }
  let st;
  try {
    st = fs.statSync(dir);
  } catch (e) {
    throw new Error(`素材目录不存在：${dir}（${e.code || e.message}）。请检查 sourceDir 是否写对、磁盘是否挂载`);
  }
  if (!st.isDirectory()) throw new Error(`sourceDir 指向的不是目录：${dir}`);
}

function listItems(cfg) {
  const dir = cfg.sourceDir;
  assertSourceDir(dir);
  const files = fs.readdirSync(dir);
  const vids = files.filter((f) => /\.(mp4|mov|flv|mkv)$/i.test(f));
  const txts = files.filter((f) => /\.txt$/i.test(f));
  const imgs = files.filter((f) => /\.(png|jpg|jpeg)$/i.test(f));

  const txtMap = new Map();
  for (const t of txts) txtMap.set(norm(path.parse(t).name), t);
  const imgMap = new Map();
  for (const i of imgs) imgMap.set(norm(path.parse(i).name), i);

  const tagsFile = path.join(__dirname, '..', 'data', 'tags.json');
  const tagCfg = loadTags(tagsFile);

  const items = [];
  for (const v of vids) {
    const base = path.parse(v).name;
    const keys = keysFor(base);
    const txt = keys.map((k) => txtMap.get(k)).find(Boolean) || null;
    const img = keys.map((k) => imgMap.get(k)).find(Boolean) || null;
    const tags = keys.map((k) => tagCfg.get(k)).find((x) => x && x.length) || [];
    items.push({
      video: path.join(dir, v),
      videoFile: v,
      base,
      txt: txt ? path.join(dir, txt) : null,
      cover: img ? path.join(dir, img) : null,
      tags,
      missingDesc: !txt,
      missingCover: !img,
    });
  }
  items.sort((a, b) => a.base.localeCompare(b.base, 'zh'));
  return items;
}

function buildDescription(item, cfg) {
  let body = '';
  if (item.txt) body = fs.readFileSync(item.txt, 'utf8').replace(/\r\n/g, '\n').trim();
  const footer = (cfg.descFooter || '').replace(/\r\n/g, '\n');
  let full = body ? body + footer : footer.trim();
  // 使用者 2026-11-17 要求：简介中间不要留空行（含正文与页脚之间的空行）。
  full = full.split('\n').filter((line) => line.trim() !== '').join('\n');
  const max = cfg.descMaxLen || 1900;
  if (full.length > max) full = full.slice(0, max);
  return full;
}

function buildTitle(item, cfg) {
  let t = item.base.replace(/_batch$/i, '');
  if (cfg.titlePrefixStrip) t = t.replace(/^sandvik\s*coromant\s*[-—]\s*/i, '').trim();
  if (loadFourK().has(norm(item.base))) t = '【4K】' + t;
  return t.slice(0, 80);
}

function buildTags(item, cfg) {
  const black = (cfg.tagBlacklist || []).map((s) => s.toLowerCase());
  const out = [];
  let source = item.tags;
  if (!source || !source.length) {
    let text = item.base;
    if (item.txt) {
      try {
        text += ' ' + fs.readFileSync(item.txt, 'utf8');
      } catch (e) {}
    }
    source = autoTags(text, 4);
  }
  for (const t of source) {
    if (!t) continue;
    if (black.includes(String(t).toLowerCase())) continue;
    if (out.some((x) => x.toLowerCase() === String(t).toLowerCase())) continue;
    out.push(String(t).trim());
  }
  for (const t of cfg.defaultTags || []) {
    if (out.length >= (cfg.tagMax || 10)) break;
    if (!out.some((x) => x.toLowerCase() === String(t).toLowerCase())) out.push(t);
  }
  return out.slice(0, cfg.tagMax || 10);
}

module.exports = { listItems, buildDescription, buildTitle, buildTags, norm, reloadFourK };
