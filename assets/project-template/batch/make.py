# -*- coding: utf-8 -*-
"""按人名各生成一张视频台账 xlsx：视频文件名 + 平台标题 + 发布状态 + 存在问题。"""
import json
import os
import re
import sys
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.utils import get_column_letter
from PIL import Image, ImageChops, ImageStat

HERE = os.path.dirname(os.path.abspath(__file__))
PROJ = os.path.abspath(os.path.join(HERE, '..', '..'))
DEFAULT_OUT = os.path.join(PROJ, 'reports')
CACHE_DIRS = [
    # 平台封面缓存唯一来源：由 batch/verify-cover.js 写到本目录下的 verify-all/。
    # 缓存缺失时下面的像素比对分支不会执行（静默跳过），需先跑 verify-cover.js。
    os.path.join(HERE, 'verify-all'),
]
FONT = 'Arial'
TH_HEAD = PatternFill('solid', fgColor='1F4E79')
FILL_OK = PatternFill('solid', fgColor='E2EFDA')
FILL_TIMED = PatternFill('solid', fgColor='FFF2CC')
FILL_NONE = PatternFill('solid', fgColor='F2F2F2')
FILL_BAD = PatternFill('solid', fgColor='FCE4EC')
RED = Font(name=FONT, size=10, color='C00000')
NORMAL = Font(name=FONT, size=10)
BOLD = Font(name=FONT, size=10, bold=True)
HEAD_FONT = Font(name=FONT, size=10, bold=True, color='FFFFFF')

args = sys.argv[1:]
OUT = args[args.index('--out') + 1] if '--out' in args else DEFAULT_OUT
DATA = args[args.index('--data') + 1] if '--data' in args else os.path.join(HERE, 'inventory-data.json')
RESOLVED_FILE = os.path.join(HERE, 'cover-mismatch-resolved.json')


def load_resolved():
    """封面与本地 png 不一致已重传解决、表格里不再显示的 BV。"""
    try:
        with open(RESOLVED_FILE, encoding='utf-8') as f:
            return set((json.load(f).get('resolved') or {}).keys())
    except Exception:
        return set()


RESOLVED = load_resolved()


def find_jpg(bvid):
    if not bvid:
        return None
    for d in CACHE_DIRS:
        p = os.path.join(d, bvid + '.jpg')
        if os.path.exists(p):
            return p
    return None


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


def crop16x9(im):
    w, h = im.size
    th = int(w * 9 / 16)
    if th >= h:
        tw = int(h * 16 / 9)
        left = (w - tw) // 2
        return im.crop((left, 0, left + tw, h))
    top = (h - th) // 2
    return im.crop((0, top, w, top + th))


def material_issue(r):
    """素材问题（使用者 2026-11-12 口径）：缺简介 txt、同名/改名重复不算问题。"""
    return '缺对应封面png' if not r.get('cover') else ''


def cover_issue(r):
    """只判封面异常：AB/智能封面、待补换、平台无封面、与本地 png 不一致。"""
    x = []
    ab = r.get('ab')
    if ab not in (0, '0', '', None):
        x.append('AB/智能封面')
    if r.get('needsFix'):
        x.append('封面待补换')
    if r.get('status') != '未发布' and not r.get('platformCover'):
        x.append('平台无封面')
    if r.get('status') == '未发布':
        return '；'.join(x)
    jpg = find_jpg(r.get('bvid'))
    local = r.get('cover')
    if local and os.path.exists(local) and jpg:
        try:
            a = Image.open(jpg).convert('RGB')
            b = load_local(local)
            d = mad(a, b)
            if d >= 12 and b.height > b.width:
                d = mad(a, crop16x9(b))
            if d >= 12:
                x.append('封面与本地png不一致')
        except Exception:
            pass
    elif (not local or not os.path.exists(local)) and r.get('platformCover'):
        # 源图路径不可读时，用补换记录里的平台 URL 核对（不把「文件不可读」当问题）
        if r.get('fixRecord') and r['fixRecord'] != r['platformCover']:
            x.append('平台封面与补换记录不一致')
    return '；'.join(x)


def display_issues(r):
    """表格实际显示的两列问题值：已重传解决的封面不一致在表格内删除，判定本身仍保留。"""
    mi = material_issue(r)
    ci = cover_issue(r)
    if r.get('bvid') in RESOLVED:
        ci = '；'.join(y for y in ci.split('；') if y and y != '封面与本地png不一致')
    return mi, ci


def parse_when(w):
    """把 '2026/11/2 14:27:09' / '2026/11/12 18:00:00' 归一成 YYYYMMDDHHMMSS，便于按时间升序。"""
    if not w:
        return ''
    m = re.match(r'(\d{4})/(\d{1,2})/(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})', str(w))
    if not m:
        return ''
    y, mo, d, h, mi, s = (int(x) for x in m.groups())
    return f'{y:04d}{mo:02d}{d:02d}{h:02d}{mi:02d}{s:02d}'


def folder_no(f):
    """取文件夹名里的第一个数字作为投稿批次编号（如 '（1-20）1k'→1、'240-259 (20)'→240）。"""
    m = re.search(r'\d+', str(f or ''))
    return int(m.group()) if m else 999999


def sort_rows(rows):
    """发布顺序：按发布/定时时间早→晚；同一时刻按文件夹编号、文件名排；无时间的未发布排最后。"""
    def key(r):
        t = parse_when(r.get('when'))
        return (1 if not t else 0, t or '', folder_no(r.get('folder')),
                str(r.get('folder') or ''), str(r.get('file') or ''), str(r.get('title') or ''))
    return sorted(rows, key=key)


HEADERS = ['序号', '文件夹', '视频文件名', '平台发布标题', '发布状态', '发布/定时时间',
           'BV号', '素材缺失或重复', '封面异常', '存在问题', '封面文件', '简介文件', '备注']
WIDTHS = [6, 26, 52, 52, 14, 21, 16, 24, 24, 34, 46, 46, 30]


def build(name, rows, outdir):
    wb = Workbook()
    ws = wb.active
    ws.title = '视频台账'
    ws.append(HEADERS)
    for c in range(1, len(HEADERS) + 1):
        cell = ws.cell(row=1, column=c)
        cell.font = HEAD_FONT
        cell.fill = TH_HEAD
        cell.alignment = Alignment(horizontal='center', vertical='center')
    ws.row_dimensions[1].height = 26
    for i, w in enumerate(WIDTHS, 1):
        ws.column_dimensions[get_column_letter(i)].width = w

    for i, r in enumerate(rows, 1):
        mi, ci = display_issues(r)
        all_issue = '；'.join([y for y in (mi, ci) if y])
        note = ''
        if not r.get('bvid'):
            note = '平台未查到同名稿件'
        elif r.get('status') == '定时发布中':
            note = '平台 state=-40，定时待发'
        values = [i, r.get('folder', ''), r.get('file', ''), r.get('title', ''),
                  r.get('status', ''), r.get('when', ''), r.get('bvid', ''),
                  mi, ci, all_issue or None, r.get('coverName', ''), r.get('txtName', ''), note]
        ws.append(values)
        row = i + 1
        for c in range(1, len(HEADERS) + 1):
            ws.cell(row=row, column=c).font = NORMAL
        st = ws.cell(row=row, column=5)
        st.alignment = Alignment(horizontal='center')
        if r.get('status') == '已发布':
            st.fill = FILL_OK
            st.font = Font(name=FONT, size=10, bold=True, color='006100')
        elif r.get('status') == '定时发布中':
            st.fill = FILL_TIMED
            st.font = Font(name=FONT, size=10, bold=True, color='9C6500')
        else:
            st.fill = FILL_NONE
            st.font = Font(name=FONT, size=10, color='7F7F7F')
        for c in (8, 9, 10):
            if ws.cell(row=row, column=c).value:
                ws.cell(row=row, column=c).fill = FILL_BAD
                ws.cell(row=row, column=c).font = RED
    last = len(rows) + 1
    ws.freeze_panes = 'A2'
    ws.auto_filter.ref = f'A1:M{last}'

    # 汇总与说明：统计一律用公式，保证数据变化后可重算
    s = wb.create_sheet('汇总与说明')
    s.column_dimensions['A'].width = 30
    s.column_dimensions['B'].width = 16
    s.column_dimensions['C'].width = 88

    def put(row, col, value, font=NORMAL):
        c = s.cell(row=row, column=col, value=value)
        c.font = font
        return c

    put(1, 1, f'{name} · 视频台账汇总', Font(name=FONT, size=14, bold=True, color='1F4E79'))
    put(2, 1, '数据时间', BOLD); put(2, 2, DATA_TIME)
    put(3, 1, '平台数据抓取时间', BOLD); put(3, 2, PLATFORM_AT)
    put(4, 1, '平台稿件总数（账号全量）', BOLD); put(4, 2, PLATFORM_TOTAL)
    for c in (1, 2, 3):
        cell = put(6, c, ['指标', '数值', '说明'][c - 1], HEAD_FONT)
        cell.fill = TH_HEAD
        cell.alignment = Alignment(horizontal='center')
    items = [
        ('视频总数', f"=COUNTA('视频台账'!$C$2:$C$10000)", '该人名下素材目录里的全部 mp4'),
        ('已发布', f"=COUNTIF('视频台账'!$E$2:$E$10000,\"已发布\")", '只认 B 站平台线上已发布（state=0）'),
        ('定时发布中', f"=COUNTIF('视频台账'!$E$2:$E$10000,\"定时发布中\")", '平台已设定发布时间、尚未发布'),
        ('未发布', f"=COUNTIF('视频台账'!$E$2:$E$10000,\"未发布\")", '平台查不到同名稿件'),
        ('有素材缺失或重复', f"=COUNTA('视频台账'!$H$2:$H$10000)", '只标缺对应封面 png；缺简介 txt、同名/改名重复不算问题'),
        ('有封面异常', f"=COUNTA('视频台账'!$I$2:$I$10000)", 'AB/智能封面、待补换、平台无封面；封面不一致重传解决后不在表内显示'),
        ('存在问题（合计行）', f"=COUNTA('视频台账'!$J$2:$J$10000)", '同一行两类问题只计一次'),
    ]
    for j, (k, f, d) in enumerate(items, 7):
        put(j, 1, k)
        put(j, 2, f, BOLD).alignment = Alignment(horizontal='center')
        put(j, 3, d)
    base = 7 + len(items) + 1
    put(base, 1, '口径与假设（使用者 2026-11-12 确认）', BOLD)
    notes = [
        '「已发布」只认 B 站平台稿件列表里 state=0 的线上稿件；不认投稿脚本日志或本机 state.done。',
        '「定时发布中」= 平台已设定 dtime、尚未发布（state=-40 等）；发布时间列显示该定时时间。',
        '视频文件名保留 mp4 原始名（含 _batch 等后缀）；平台发布标题为实际投稿标题，两者可能不同。',
        '「存在问题」只标两类：素材缺失或重复、封面异常；发布状态异常与文件不可读不计入问题列。',
        '使用者 2026-11-12 更新口径：缺简介 txt、同名/改名重复不算问题；素材问题只标缺对应封面 png。',
        '「封面与本地png不一致」出现时自动重传封面，解决后把该 BV 记入 cover-mismatch-resolved.json，表格内不再显示该项。',
        '人名归属按素材路径第一层目录（{0}），一人一个 xlsx。'.format('、'.join(sorted(people_names))),
        '本表只列 F 盘素材目录中现存的 mp4；平台上已发布但本地素材已移走或改名的稿件不在表内。',
        f'平台账号稿件总数 {PLATFORM_TOTAL}，状态判定取平台最新列表（已覆盖各人名目录稿件）。',
        '封面一致性判定：平台下载的 Archive.cover 与本地 png 缩放到 64×64 后的平均绝对差 MAD < 12 视为同一张图；',
        '  本地 png 为竖版时先按 16:9 中心裁剪再比对（B 站会自动裁竖版封面）。阈值 12 为本脚本固定假设。',
        '本地源 png 路径不可读时，改用补换记录里的平台封面 URL 核对，不把「文件不可读」算作问题。',
        '数据来源：B 站创作中心稿件列表 + F 盘本地素材目录扫描；汇总数字均为公式，可随数据变化重算。',
        '行顺序：按发布/定时时间从早到晚；同一时刻按文件夹批次编号与文件名排；未发布（无时间）排最后。',
    ]
    for j, t in enumerate(notes, base + 1):
        put(j, 1, t)
        s.merge_cells(start_row=j, start_column=1, end_row=j, end_column=3)
    os.makedirs(outdir, exist_ok=True)
    out = os.path.join(outdir, name + '.xlsx')
    wb.save(out)
    inject_cached(out, rows)
    return out


def inject_cached(out, rows):
    """本机无 LibreOffice：在保留公式的同时写入缓存值，保证预览器能直接读到汇总数字。"""
    import re
    import zipfile
    vals = [
        len(rows),
        sum(1 for r in rows if r.get('status') == '已发布'),
        sum(1 for r in rows if r.get('status') == '定时发布中'),
        sum(1 for r in rows if r.get('status') == '未发布'),
        sum(1 for r in rows if display_issues(r)[0]),
        sum(1 for r in rows if display_issues(r)[1]),
        sum(1 for r in rows if any(display_issues(r))),
    ]
    zin = zipfile.ZipFile(out, 'r')
    entries = [(i, zin.read(i.filename)) for i in zin.infolist()]
    zin.close()
    target = 'xl/worksheets/sheet2.xml'
    patched = []
    for info, data in entries:
        if info.filename == target:
            s = data.decode('utf-8')
            for idx, val in enumerate(vals, 7):
                # openpyxl 随版本/数据不同会写出 <v></v>、<v>0</v> 或自闭合 <v />，三种都要兼容。
                cell_pat = r'(<c r="B%d"[^>]*><f>[^<]*</f>)(<v\b[^>]*/>|<v>.*?</v>)' % idx
                s, n = re.subn(cell_pat,
                    lambda m: m.group(1) + '<v>' + str(val) + '</v>', s, count=1)
                if n != 1:
                    raise RuntimeError(f'缓存值注入失败：B{idx}')
            data = s.encode('utf-8')
        patched.append((info, data))
    tmp = out + '.tmp'
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as zout:
        for info, data in patched:
            zout.writestr(info, data)
    # Windows 下刚写出的 xlsx 可能被索引/杀软短暂占用，替换时偶发 WinError 5，重试即可。
    import time
    for attempt in range(6):
        try:
            os.replace(tmp, out)
            break
        except PermissionError:
            if attempt == 5:
                raise
            time.sleep(0.4)


if __name__ == '__main__':
    d = json.load(open(DATA, encoding='utf-8'))
    DATA_TIME = d.get('at', '')
    PLATFORM_AT = d.get('platformAt', '')
    PLATFORM_TOTAL = d.get('platformTotal', 0)
    for w in d.get('warnings', []):
        print('  警告:', w)
    for name, rows in d['people'].items():
        bad = sum(1 for r in rows if r.get('when') and not parse_when(r.get('when')))
        if bad:
            print(f'  警告: {name} 有 {bad} 条发布/定时时间格式无法解析，已排到最后')
        rows = sort_rows(rows)
        p = build(name, rows, OUT)
        st = {}
        for r in rows:
            st[r['status']] = st.get(r['status'], 0) + 1
        print(f'已生成 {p} | {len(rows)} 行 | {st}')
