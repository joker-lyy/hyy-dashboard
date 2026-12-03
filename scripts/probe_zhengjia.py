# -*- coding: utf-8 -*-
"""排查：广州天河正佳广场店 自检门店清单「应整改单数」= 0 的原因"""
import json, os, sys, glob, collections

BASE = r'E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard'
RAWDIRS = [
    r'E:/Rain/WB/WorkBuddy/工具制作/慧运营看板自动更新/cloudrun/data/raw',
    BASE + '/data/raw',
]
STORE = '广州天河正佳广场店'

def jload(p):
    with open(p, encoding='utf-8') as f:
        return json.load(f)

out = []

# ---------- 1. unqualified_v2.json：unq2 逐报告整改明细 ----------
p = BASE + '/data/unqualified_v2.json'
d = jload(p)
out.append('=== unqualified_v2.json 顶层 keys: %s' % list(d.keys()))
for k, v in d.items():
    if isinstance(v, list):
        out.append('  key=%s len=%d' % (k, len(v)))
        if v:
            out.append('  sample=%s' % json.dumps(v[0], ensure_ascii=False)[:400])
    elif isinstance(v, dict):
        out.append('  key=%s dict len=%d sample_keys=%s' % (k, len(v), list(v.keys())[:4]))

# 找所有含正佳的行
for k, v in d.items():
    if isinstance(v, list):
        hits = [r for r in v if isinstance(r, dict) and STORE in json.dumps(r, ensure_ascii=False)]
        out.append('--- unq2[%s] 正佳命中 %d 行' % (k, len(hits)))
        for r in hits[:20]:
            out.append('    %s' % json.dumps(r, ensure_ascii=False)[:500])

# ---------- 2. __rectByTypeMap 的等价数据：按 typ + sn 聚合 ----------
# 前端映射来源见 app.js __rectByTypeMap / aggregate.js rectTypBucket
rows = d.get('rectify') or []
if rows:
    bytyp = collections.defaultdict(lambda: collections.defaultdict(lambda: {'total':0,'done':0,'open':0,'rev':0}))
    for r in rows:
        sn = (r.get('sn') or r.get('storeName') or '').strip()
        typ = (r.get('typ') or r.get('type') or '').strip()
        bytyp[typ][sn]['total'] += 1
        out_keys = list(r.keys())
    out.append('=== rectify 行字段: %s' % out_keys)
    for typ, mp in bytyp.items():
        if STORE in mp:
            out.append('  rectify typ=%s %s -> %s' % (typ, STORE, mp[STORE]))
    # 该组其它店的 ZJ 汇总做对照
    zj = bytyp.get('ZJ', {})
    out.append('=== ZJ 桶门店数=%d，直营9店对照:' % len(zj))
    for sn in ['中山远洋城店','广州海珠同创店','中山黄圃店',STORE,'中山康华店','广州佳润广场店','中山利和店','中山悦盈店','珠海横琴励骏庞都广场店']:
        out.append('  %s -> %s' % (sn, zj.get(sn)))

# ---------- 3. raw 月度文件：正佳店自检(ZJ)报告 + rectification ----------
for rd in RAWDIRS:
    files = sorted(glob.glob(rd + '/2026-*.json'))
    out.append('=== raw dir %s files=%s' % (rd, [os.path.basename(f) for f in files]))
    for f in files:
        try:
            raw = jload(f)
        except Exception as e:
            out.append('  %s LOAD FAIL %s' % (os.path.basename(f), e)); continue
        if isinstance(raw, dict) and 'data' in raw:
            raw = raw['data']
        positions = raw.get('positions') or {}
        for org, pdata in positions.items():
            if not isinstance(pdata, dict): continue
            for key in ['zj', 'cg', 'sp']:
                arr = pdata.get(key) or []
                hits = [r for r in arr if isinstance(r, dict) and (r.get('sn') or '').strip() == STORE]
                if hits:
                    out.append('  %s / %s / %s -> %d 份' % (os.path.basename(f), org, key, len(hits)))
                    for r in hits:
                        s = r.get('s', r.get('score'))
                        try: s = float(s)
                        except: s = None
                        # 不合格判定（自检按 90 分）
                        if s is not None and s < 90:
                            out.append('    !! 不合格: %s' % json.dumps(r, ensure_ascii=False)[:600])
            rect = pdata.get('rectification') or []
            rhits = [r for r in rect if isinstance(r, dict) and STORE in json.dumps(r, ensure_ascii=False)]
            if rhits:
                out.append('  %s / %s / rectification -> 正佳 %d 单' % (os.path.basename(f), org, len(rhits)))
                for r in rhits[:10]:
                    out.append('    %s' % json.dumps(r, ensure_ascii=False)[:400])

txt = '\n'.join(out)
with open(r'C:/Users/Rain/AppData/Local/Temp/probe_zhengjia.txt', 'w', encoding='utf-8') as f:
    f.write(txt)
print('WROTE', len(txt), 'chars')
