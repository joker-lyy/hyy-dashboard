# -*- coding: utf-8 -*-
"""验证 10 月区间 __rectByTypeMap 的 ZJ 汇总，与截图数字对照"""
import json, collections, os

BASE = r'E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard'
d = json.load(open(BASE + '/data/unqualified_v2.json', encoding='utf-8'))
rows = d['rectify']
STORE = '广州天河正佳广场店'
DIRECT = ['中山远洋城店','广州海珠同创店','中山黄圃店',STORE,'中山康华店',
          '广州佳润广场店','中山利和店','中山悦盈店','珠海横琴励骏庞都广场店']

out = []
# 1. 正佳店全部 rectify 行（按日期）
zj_all = [r for r in rows if (r.get('sn') or '').strip() == STORE]
out.append('=== 正佳店 rectify 全部 %d 行 ===' % len(zj_all))
for r in sorted(zj_all, key=lambda x: x.get('d','')):
    out.append('  %s typ=%s rid=%s total=%s done=%s open=%s rev=%s' % (
        r.get('d'), r.get('typ'), r.get('rid'), r.get('total'), r.get('done'), r.get('open'), r.get('rev')))

# 2. 模拟 __rectByTypeMap：按区间过滤、按 total 累加
def by_range(s, e, typ='ZJ'):
    m = collections.defaultdict(lambda: {'total':0,'done':0,'cnt':0})
    for r in rows:
        dd = (r.get('d') or '')[:10]
        if dd < s or dd > e: continue
        if r.get('typ') != typ: continue
        sn = (r.get('sn') or '').strip()
        m[sn]['total'] += Number(r.get('total'))
        m[sn]['done']  += Number(r.get('done'))
        m[sn]['cnt']   += 1
    return m

def Number(v):
    try: return float(v)
    except: return 0

for s, e, label in [('2026-10-01','2026-10-31','10月整月'),
                    ('2026-11-01','2026-11-30','11月至今日'),
                    ('2026-09-01','2026-09-30','9月整月')]:
    m = by_range(s, e)
    out.append('=== 区间 %s (%s~%s) 直营9店 ZJ 应整改单数 ===' % (label, s, e))
    for sn in DIRECT:
        o = m.get(sn)
        out.append('  %s -> %s' % (sn, ('total=%g done=%g 报告数=%d' % (o['total'], o['done'], o['cnt'])) if o else '无记录(0)'))

# 3. 全量：10 月正佳店所有 typ 的明细
out.append('=== 10 月正佳店各类型 rectify ===')
for r in sorted([x for x in zj_all if '2026-10-01' <= (x.get('d') or '')[:10] <= '2026-10-31'], key=lambda x:x['d']):
    out.append('  %s' % json.dumps(r, ensure_ascii=False))

# 4. types.ZJ.entries 里 10 月正佳店的不合格条目（含 st 状态）
ents = ((d.get('types') or {}).get('ZJ') or {}).get('entries') or []
hits = [x for x in ents if (x.get('sn') or '').strip() == STORE and '2026-10-01' <= (x.get('d') or '')[:10] <= '2026-10-31']
out.append('=== types.ZJ.entries 10月正佳 %d 条 ===' % len(hits))
for x in hits[:30]:
    out.append('  d=%s rid=%s st=%s cat=%s t=%s' % (x.get('d'), x.get('rid'), x.get('st'), x.get('cat'), str(x.get('t'))[:40]))

# 5. 对照：其他直营店 10 月 ZJ 报告 rid，看有没有「st=3 无整改单」被剔除的
out.append('=== 全库 10 月 ZJ 条目 st 分布 ===')
oct_ents = [x for x in ents if '2026-10-01' <= (x.get('d') or '')[:10] <= '2026-10-31']
st_cnt = collections.Counter(str(x.get('st')) for x in oct_ents)
out.append('  %s' % dict(st_cnt))
zheng_oct = [x for x in oct_ents if (x.get('sn') or '').strip() == STORE]
out.append('  正佳10月条目 %d 条, st分布=%s' % (len(zheng_oct), dict(collections.Counter(str(x.get('st')) for x in zheng_oct))))

txt = '\n'.join(out)
open(r'C:/Users/Rain/AppData/Local/Temp/probe_zhengjia2.txt','w',encoding='utf-8').write(txt)
print('WROTE', len(txt))
