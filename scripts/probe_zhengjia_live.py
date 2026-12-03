# -*- coding: utf-8 -*-
"""实时从慧运营平台拉：正佳店 10/12 开店自检报告最新状态 + 该报告是否有整改单"""
import json, os, sys
from datetime import datetime, timedelta

SCRIPTS = r'E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard/scripts'
PIPE = r'E:/Rain/WB/WorkBuddy/工具制作/慧运营看板自动更新'
sys.path.insert(0, SCRIPTS)
sys.path.insert(0, PIPE)
try:
    import auto_update_daily  # noqa: F401  注入 HY_* 凭证
except Exception as e:
    print('auto_update_daily import warn:', e)

import requests
import hhy_api

RID = '10000002099890'
STORE = '广州天河正佳广场店'
ORDER_API = 'https://hyygrayapi.ruipos.com/web/ri/item/list'
out = []

tok = hhy_api.login()
if isinstance(tok, dict):
    tok = tok.get('token') or (tok.get('data') or {}).get('token')
out.append('登录 token 获取: %s' % ('OK' if tok else 'FAIL'))

S = requests.Session()
S.headers.update({
    'Accept': 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    'Origin': 'https://hyygray.ruipos.com',
    'Referer': 'https://hyygray.ruipos.com/rectificationList',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36',
    'accept-language': 'zh-CN,zh;q=0.9',
    'ent': 'cjss',
    'timeZone': 'Asia/Shanghai',
    'token': tok,
})

# ---------- 1. 报告最新明细 ----------
try:
    det = hhy_api.fetch_report_detail(tok, RID, 'ZJ')
    raw = det
    for wrap in ('raw', 'data', 'detail'):
        if isinstance(raw, dict) and wrap in raw and isinstance(raw[wrap], dict):
            raw = raw[wrap]
    out.append('=== 报告 %s 最新明细 ===' % RID)
    if isinstance(raw, dict):
        for k in ['isPassString','score','reportDate','planName','templateName','itemSum',
                  'passScore','evaluated','evaluatorName','submitted','notcategoryList','categoryList']:
            v = raw.get(k)
            if k in ('notcategoryList','categoryList'):
                out.append('  %s = list len=%d' % (k, len(v) if isinstance(v, list) else -1))
                if k == 'notcategoryList' and isinstance(v, list) and v:
                    for it in v[:5]:
                        out.append('    项: %s' % json.dumps(it, ensure_ascii=False)[:600])
            else:
                out.append('  %s = %s' % (k, str(v)[:160]))
        cds = raw.get('correctDeadlineSummary')
        out.append('  correctDeadlineSummary = %s' % json.dumps(cds, ensure_ascii=False) if cds else '  correctDeadlineSummary = None')
except Exception as e:
    out.append('报告明细拉取失败: %r' % (e,))

# ---------- 2. 整改单列表：查该 rid ----------
try:
    start = (datetime.now() - timedelta(days=95)).strftime('%Y-%m-%d')
    end = (datetime.now() + timedelta(days=1)).strftime('%Y-%m-%d')
    hits, total, page = [], 0, 1
    store_hits = []
    while page <= 30:
        j = S.post(ORDER_API + '?version=1', json={
            'pageNumber': page, 'pageSize': 200, 'sortField': 'createTime',
            'sortOrder': 'desc', 'startDate': start, 'endDate': end}, timeout=30).json()
        lst = j.get('data') or []
        if not lst: break
        total += len(lst)
        for it in lst:
            if str(it.get('reportId') or '') == RID:
                hits.append(it)
            if it.get('storeName') == STORE or it.get('fullName') == STORE:
                store_hits.append(it)
        if len(lst) < 200: break
        page += 1
    out.append('=== 整改单接口（%s ~ %s）===' % (start, end))
    out.append('  总单数=%d  页数=%d' % (total, page))
    out.append('  reportId=%s 命中整改单: %d 条' % (RID, len(hits)))
    for h in hits[:5]:
        out.append('    %s' % json.dumps(h, ensure_ascii=False)[:800])
    out.append('  正佳店全部整改单: %d 条' % len(store_hits))
    for h in store_hits[:15]:
        out.append('    d=%s reportId=%s status=%s' % (
            str(h.get('createTime') or h.get('reportDate') or '')[:19],
            h.get('reportId'), h.get('status') or h.get('rectificationStatus') or h.get('st')))
except Exception as e:
    out.append('整改单接口拉取失败: %r' % (e,))

txt = '\n'.join(out)
open(r'C:/Users/Rain/AppData/Local/Temp/zhengjia_live.txt', 'w', encoding='utf-8').write(txt)
print('WROTE', len(txt))
