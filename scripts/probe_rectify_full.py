# -*- coding: utf-8 -*-
"""fix249 探针：整改单接口按月分段全量拉取 / 状态字段取值 / 漏单分类（为「一份不漏」补齐做底）"""
import json, os, sys, glob, collections
from datetime import datetime, timedelta

SCRIPTS = r'E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard/scripts'
PIPE = r'E:/Rain/WB/WorkBuddy/工具制作/慧运营看板自动更新'
BASE = r'E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard'
sys.path.insert(0, SCRIPTS)
sys.path.insert(0, PIPE)
import auto_update_daily  # noqa: F401  注入 HY_* 凭证
import requests
import hhy_api

ORDER_API = 'https://hyygrayapi.ruipos.com/web/ri/item/list'
OUT_TXT = r'C:/Users/Rain/AppData/Local/Temp/rectify_full_probe.txt'
out = []


def flush():
    open(OUT_TXT, 'w', encoding='utf-8').write('\n'.join(out))


tok = hhy_api.login()
if isinstance(tok, dict):
    tok = tok.get('token') or (tok.get('data') or {}).get('token')
S = requests.Session()
S.headers.update({
    'Accept': 'application/json, text/plain, */*', 'Content-Type': 'application/json',
    'Origin': 'https://hyygray.ruipos.com',
    'Referer': 'https://hyygray.ruipos.com/rectificationList',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36',
    'accept-language': 'zh-CN,zh;q=0.9', 'ent': 'cjss', 'timeZone': 'Asia/Shanghai',
    'token': tok,
})


def fetch_range(start, end, tag):
    """拉一个日期窗口的全部整改单 → rid -> [整改项]；返回 (orders, 条数, 页数)"""
    orders = collections.defaultdict(list)
    page, total, meta = 1, 0, None
    while page <= 200:
        try:
            j = S.post(ORDER_API + '?version=1', json={
                'pageNumber': page, 'pageSize': 200, 'sortField': 'createTime',
                'sortOrder': 'desc', 'startDate': start, 'endDate': end}, timeout=30).json()
        except Exception as e:
            out.append('  [%s] 第 %d 页异常: %r' % (tag, page, e))
            break
        lst = j.get('data') or []
        if page == 1:
            meta = {k: j.get(k) for k in ('isLastPage', 'totalRow', 'totalPage', 'message', 'success')}
        total += len(lst)
        for it in lst:
            rid = str(it.get('reportId') or '')
            if rid:
                orders[rid].append(it)
        if not lst or j.get('isLastPage') or len(lst) < 200:
            break
        page += 1
    out.append('  [%s] %s ~ %s：%d 条 / %d 份报告 / %d 页，首页=%s' % (
        tag, start, end, total, len(orders), page, json.dumps(meta, ensure_ascii=False)))
    flush()
    return orders, total, page


# ---- 1. 长窗口诊断 ----
out.append('=== 1. 长窗口诊断 ===')
o95, _, _ = fetch_range((datetime.now() - timedelta(days=95)).strftime('%Y-%m-%d'),
                        (datetime.now() + timedelta(days=1)).strftime('%Y-%m-%d'), '95天')
o400, _, _ = fetch_range('2025-10-01',
                         (datetime.now() + timedelta(days=1)).strftime('%Y-%m-%d'), '400天')

# ---- 2. 按月分段全量（覆盖看板全部历史：2026-06-01 起） ----
out.append('=== 2. 按月分段全量 ===')
segments = []
cur = datetime(2026, 6, 1)
endall = datetime.now() + timedelta(days=1)
while cur < endall:
    nxt = datetime(cur.year + (cur.month == 12), (cur.month % 12) + 1, 1)
    segments.append((cur.strftime('%Y-%m-%d'), min(nxt, endall).strftime('%Y-%m-%d')))
    cur = nxt
allorders = collections.defaultdict(list)
for s, e in segments:
    o, _, _ = fetch_range(s, e, s[:7])
    for rid, its in o.items():
        allorders[rid].extend(its)
# 去重（分段边界不会重叠，但同一条可能被两段都返回时保险起见）
for rid, its in list(allorders.items()):
    seen, uniq = set(), []
    for it in its:
        k = str(it.get('disqualifiedId') or it.get('itemId') or id(it))
        if k not in seen:
            seen.add(k)
            uniq.append(it)
    allorders[rid] = uniq
out.append('按月分段合计：%d 条 / %d 份报告' % (
    sum(len(v) for v in allorders.values()), len(allorders)))
out.append('  与 95 天窗口差集：分段独有报告 %d 份；95 天独有 %d 份' % (
    len(set(allorders) - set(o95)), len(set(o95) - set(allorders))))
flush()

items = [x for its in allorders.values() for x in its]
out.append('=== 3. 字段取值分布（%d 条整改项）===' % len(items))
if items:
    for fld in ('ifCorrected', 'correctedStatus', 'source1', 'source', 'ifQualified'):
        c = collections.Counter(str(x.get(fld)) for x in items)
        out.append('  %s: %s' % (fld, c.most_common(12)))
    out.append('  完整样例: %s' % json.dumps(items[0], ensure_ascii=False)[:1600])
flush()

# ---- 4. 本地明细 / unq2 分类 ----
local, empty_local = set(), set()
for fp in glob.glob(os.path.join(BASE, 'data', 'details', '*.json')):
    bn = os.path.basename(fp)
    parts = bn.split('_', 1)
    if len(parts) < 2 or not parts[1].endswith('.json'):
        continue
    rid = parts[1][:-5]
    local.add(rid)
    try:
        j = json.load(open(fp, encoding='utf-8'))
        det = j.get('detail') or {}
        raw = det.get('raw') or {}
        bad = 0
        for cat in (raw.get('notcategoryList') or []):
            for it in (cat.get('itemList') or []):
                if not it.get('isQualified'):
                    bad += 1
        if not bad:
            for cat in (raw.get('categoryList') or []):
                for it in (cat.get('itemList') or []):
                    if it.get('isQualified') is False or str(it.get('isQualified')).strip().lower() == 'false':
                        bad += 1
        if bad == 0:
            empty_local.add(rid)
    except Exception:
        empty_local.add(rid)
out.append('=== 4. 分类 ===')
out.append('  本地明细文件 %d 份；其中无有效不合格项 %d 份' % (len(local), len(empty_local)))
unq2 = json.load(open(os.path.join(BASE, 'data', 'unqualified_v2.json'), encoding='utf-8'))
have = {str(r['rid']) for r in unq2.get('rectify', [])}
out.append('  unq2 rectify 已收录 rid %d 个' % len(have))
cat = collections.Counter()
need = {}
for rid in allorders:
    if rid in have:
        cat['已收录'] += 1
    elif rid not in local:
        cat['无本地明细文件'] += 1
        need[rid] = 'nolocal'
    elif rid in empty_local:
        cat['本地明细无有效项'] += 1
        need[rid] = 'empty'
    else:
        cat['本地明细有项但未收录'] += 1
        need[rid] = 'hasitems'
out.append('  平台有单 %d 份分类: %s' % (len(allorders), dict(cat)))
out.append('  需补齐候选 %d 份: %s' % (len(need), dict(collections.Counter(need.values()))))

nolocal = [rid for rid, v in need.items() if v == 'nolocal']
out.append('=== 5. 无本地明细样例（看能否构造 meta）===')
for rid in nolocal[:3]:
    out.append('  rid=%s 字段: %s' % (rid, json.dumps(allorders[rid][0], ensure_ascii=False)[:1300]))
out.append('  无本地明细 source1 分布: %s' % collections.Counter(
    str(allorders[rid][0].get('source1')) for rid in nolocal).most_common())
c2 = collections.Counter(str(allorders[rid][0].get('createTime') or '')[:7] for rid in need)
out.append('=== 6. 需补齐候选按整改单 createTime 月份: %s' % dict(sorted(c2.items())))
flush()
print('WROTE', len('\n'.join(out)))
