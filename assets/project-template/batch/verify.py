# -*- coding: utf-8 -*-
"""本轮 70 条终检：逐条立即发布证据 + 平台封面 vs 本地 png（竖版 16:9 裁剪）。"""
import json
import os
import urllib.request
from PIL import Image, ImageChops, ImageStat
from io import BytesIO

HERE = os.path.dirname(os.path.abspath(__file__))
plan = json.load(open(os.path.join(HERE, 'plan.json'), encoding='utf-8'))['plan']
covers = json.load(open(os.path.join(HERE, 'final-covers.json'), encoding='utf-8'))
chk = json.load(open(os.path.join(HERE, 'remaining.json'), encoding='utf-8'))
by_title = {c['title']: c for c in covers}
by_sub = {r['title']: r for r in chk.get('submittedRows', [])}


def mad(a, b):
    ar, br = a.resize((64, 64)), b.resize((64, 64))
    return sum(ImageStat.Stat(ImageChops.difference(ar, br)).mean) / 3.0


def load_local(path):
    """B 站会把半透明 png 的透明区合成到黑底，比对前按同样方式处理，避免误判封面不一致。"""
    im = Image.open(path)
    if im.mode in ('RGBA', 'LA') or 'transparency' in im.info:
        rgba = im.convert('RGBA')
        bg = Image.new('RGBA', rgba.size, (0, 0, 0, 255))
        return Image.alpha_composite(bg, rgba).convert('RGB')
    return im.convert('RGB')


def center_crop_16_9(im):
    w, h = im.size
    th = int(w * 9 / 16)
    if th >= h:
        tw = int(h * 16 / 9)
        left = (w - tw) // 2
        return im.crop((left, 0, left + tw, h))
    top = (h - th) // 2
    return im.crop((0, top, w, top + th))


rows = []
for p in plan:
    row = {'title': p['title'], 'person': p['person'], 'dir': p['dir'],
           'file': p['file'], 'slot': p['slotIndex'],
           'pubTime': p['pubTime'], 'expectedDtime': p['expectedDtime'],
           'coverName': p.get('coverName', ''), 'txtName': p.get('txtName', '')}
    s = by_sub.get(p['title'])
    # 立即发布口径：dtime=0、state 为已发布/审核中、ptime 存在。
    row['timed'] = bool(s and str(s.get('state')) in ('0', '-1', '-30')
                        and str(s.get('dtime') or '0') in ('0', 'None', '')
                        and s.get('ptime'))
    if s:
        row.update(bvid=s.get('bvid'), state=s.get('state'), dtime=s.get('dtime'), ptime=s.get('ptime'))
    c = by_title.get(p['title'])
    if not c:
        row.update(ok=False, reason='平台未查到该稿件')
        rows.append(row)
        continue
    img = os.path.join(HERE, 'verify-all', c['bvid'] + '.jpg')
    loc = p['cover']
    row.update(ab=c.get('ab'), cover=c.get('cover'))
    if not loc or not os.path.exists(loc):
        row.update(ok=False, reason='本地 png 缺失')
        rows.append(row)
        continue
    try:
        a = Image.open(img).convert('RGB')
    except Exception:
        # CDN 偶发 429/串图会把 HTML 存成 .jpg 缓存；用该稿件自身 cover URL 现下载并回填缓存。
        if not c.get('cover'):
            row.update(ok=False, reason='平台封面缓存损坏且无 cover URL')
            rows.append(row)
            continue
        try:
            req = urllib.request.Request(c['cover'].replace('http://', 'https://'),
                                         headers={'User-Agent': 'Mozilla/5.0', 'Referer': 'https://www.bilibili.com/'})
            raw = urllib.request.urlopen(req, timeout=25).read()
            with open(img, 'wb') as fh:
                fh.write(raw)
            a = Image.open(BytesIO(raw)).convert('RGB')
            print('  缓存损坏已现下载回填:', c['bvid'])
        except Exception as e:
            row.update(ok=False, reason='平台封面缓存损坏且现下载失败: ' + str(e)[:50])
            rows.append(row)
            continue
    b = load_local(loc)
    d = mad(a, b)
    mode = 'direct'
    # Windows 文件系统大小写不敏感：bvid 仅大小写不同的两条稿件会共用同一个缓存文件名，
    # 造成拿到另一条稿件的封面 -> MAD 虚高。对异常条目，用该稿件自身的平台 URL 现下载复核。
    if d >= 12 and c.get('cover'):
        try:
            req = urllib.request.Request(c['cover'].replace('http://', 'https://'),
                                         headers={'User-Agent': 'Mozilla/5.0', 'Referer': 'https://www.bilibili.com/'})
            raw = urllib.request.urlopen(req, timeout=25).read()
            a2 = Image.open(BytesIO(raw)).convert('RGB')
            d2 = mad(a2, b)
            if d2 < 12:
                d = d2
                mode = 'redownload'
        except Exception as e:
            print('  复核下载失败:', c['bvid'], str(e)[:50])
    if d >= 12 and b.height > b.width:
        d = mad(a, center_crop_16_9(b))
        mode = 'crop16x9'
    row.update(mad=round(d, 2), mode=mode)
    row['ok'] = row['timed'] and d < 12 and str(c.get('ab')) in ('0', 'None')
    row['reason'] = '立即发布且封面为用户提供的 png' if row['ok'] else '立即发布状态或封面异常'
    rows.append(row)

good = [r for r in rows if r['ok']]
bad = [r for r in rows if not r['ok']]
found = [r for r in rows if r['reason'] != '平台未查到该稿件']
timed_ok = [r for r in rows if r.get('timed')]
print('本轮', len(rows), '条终检 | 平台已提交', len(found), '| 逐条立即发布正确', len(timed_ok),
      '| 全部通过', len(good), '| 异常', len(bad))
mads = [r['mad'] for r in rows if isinstance(r.get('mad'), (int, float))]
if mads:
    print('像素差 min/max/avg: %.2f / %.2f / %.2f' % (min(mads), max(mads), sum(mads) / len(mads)))
print('竖版裁剪判定条数:', len([r for r in rows if r.get('mode') == 'crop16x9']))
print('ab != 0 条数:', len([r for r in rows if str(r.get('ab')) not in ('0', 'None')]))
print('投稿方式:', rows[0]['pubTime'] if rows else '-')
for r in bad[:15]:
    print('  异常:', r['title'], '|', r['reason'], '| state=', r.get('state'),
          '| dtime=', r.get('dtime'), '| ptime=', r.get('ptime'), '| mad=', r.get('mad'))
out = os.path.join(HERE, 'final-report.json')
json.dump(rows, open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print('报告:', out)
