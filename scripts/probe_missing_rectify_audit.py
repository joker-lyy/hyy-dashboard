# -*- coding: utf-8 -*-
"""审计：明细抓取时报告未点评(notcategoryList 空) → 次日平台才生成整改单 → unq2 / 看板漏显示"""
import json, os, sys, glob, collections
from datetime import datetime, timedelta

SCRIPTS = r'E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard/scripts'
PIPE = r'E:/Rain/WB/WorkBuddy/工具制作/慧运营看板自动更新'
BASE = r'E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard'
sys.path.insert(0, SCRIPTS)
sys.path.insert(0, PIPE)
try:
    import auto_update_daily  # noqa: F401
except Exception as e:
    print('warn:', e)
import requests, hhy_api

out = []
# ---- 1. 本地明细：notcategoryList 为空 / 未点评 的 ZJ 报告 ----
empty = {}   # rid -> {d, sn, score}
allzj = 0
for fp in glob.glob(os.path.join(BASE, 'data', 'details', 'ZJ_*.json')):
    try:
        j = json.load(open(fp, encoding='utf-8'))
    except Exception:
        continue
    det = j.get('detail') or {}
    raw = det.get('raw') or {}
    if not isinstance(raw, dict):
        continue
    allzj += 1
    nc = raw.get('notcategoryList')
    if isinstance(nc, list) and len(nc) == 0:
        rid = str(det.get('reportId') or raw.get('reportId') or os.path.basename(fp)[3:-5])
        empty[rid] = {
            'd': str(det.get('reportDate') or raw.get('reportDate') or '')[:10],
            'sn': det.get('storeName') or raw.get('fullName') or '',
            'score': raw.get('score'),
            'isPass': raw.get('isPassString'),
        }
out.append('=== 本地 ZJ 明细文件 %d 份；notcategoryList 为空 %d 份 ===' % (allzj, len(empty)))
by_month = collections.Counter(v['d'][:7] for v in empty.values())
out.append('  按月: %s' % dict(sorted(by_month.items())))
zheng = {k: v for k, v in empty.items() if v['sn'] == '广州天河正佳广场店'}
out.append('  其中正佳店 %d 份: %s' % (len(zheng), json.dumps(zheng, ensure_ascii=False)[:600]))

# ---- 2. unq2 已收录的 rid ----
unq2 = json.load(open(os.path.join(BASE, 'data', 'unqualified_v2.json'), encoding='utf-8'))
have = {str(r['rid']) for r in unq2.get('rectify', [])}
out.append('=== unq2 rectify 已收录 rid %d 个 ===' % len(have))

# ---- 3. 平台整改单（近 95 天） ----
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
start = (datetime.now() - timedelta(days=95)).strftime('%Y-%m-%d')
end = (datetime.now() + timedelta(days=1)).strftime('%Y-%m-%d')
orders = collections.defaultdict(list)   # rid -> [items]
page, total = 1, 0
while page <= 40:
    try:
        j = S.post('https://hyygrayapi.ruipos.com/web/ri/item/list?version=1', json={
            'pageNumber': page, 'pageSize': 200, 'sortField': 'createTime',
            'sortOrder': 'desc', 'startDate': start, 'endDate': end}, timeout=30).json()
    except Exception as e:
        out.append('整改单第 %d 页失败: %r' % (page, e)); break
    lst = j.get('data') or []
    if not lst: break
    total += len(lst)
    for it in lst:
        rid = str(it.get('reportId') or '')
        if rid: orders[rid].append(it)
    if len(lst) < 200: break
    page += 1
out.append('=== 平台整改单 %s~%s：%d 条，%d 份报告，%d 页 ===' % (start, end, total, len(orders), page))

# ---- 4. 交集：明细空 + 平台有单 + unq2 未收录 ----
miss = {rid: v for rid, v in empty.items() if rid in orders and rid not in have}
out.append('=== 漏显示报告（明细无不合格项，但平台有整改单，unq2 未收录）：%d 份 ===' % len(miss))
by_store = collections.Counter(v['sn'] for v in miss.values())
out.append('  按门店 TOP20: %s' % by_store.most_common(20))
by_m = collections.Counter(v['d'][:7] for v in miss.values())
out.append('  按月: %s' % dict(sorted(by_m.items())))
for rid, v in sorted(miss.items(), key=lambda kv: kv[1]['d'], reverse=True)[:40]:
    its = orders[rid]
    done = sum(1 for x in its if str(x.get('ifCorrected') or '') == '已整改')
    out.append('  %s %s rid=%s 整改项=%d 已整改=%d 描述=%s' % (
        v['d'], v['sn'], rid, len(its), done,
        ' / '.join(str(x.get('description') or '')[:20] for x in its[:2])))

open(r'C:/Users/Rain/AppData/Local/Temp/missing_rectify_audit.txt', 'w', encoding='utf-8').write('\n'.join(out))
print('WROTE', len('\n'.join(out)))
