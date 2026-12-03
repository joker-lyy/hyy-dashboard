# -*- coding: utf-8 -*-
"""fix249 校验：新旧 unqualified_v2.json 对比 + 前端口径模拟（10 月 ZJ 应整改单数）"""
import json, collections

BASE = r'E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard'
NEW = BASE + '/data/unqualified_v2.json'
OLD = BASE + '/data/unqualified_v2.json.bak_20261110_fix249'
new = json.load(open(NEW, encoding='utf-8'))
old = json.load(open(OLD, encoding='utf-8'))
nr, orr = new['rectify'], old['rectify']
out = []


def d(r):
    return (r.get('d') or '')[:10]


def agg(rows, s, e, typ='ZJ'):
    """模拟 app.js __rectByTypeMap：按 d 过滤区间、按 typ+sn 累加 total/done"""
    m = {}
    for r in rows:
        dd = d(r)
        if s and dd and dd < s:
            continue
        if e and dd and dd > e:
            continue
        if (r.get('typ') or 'CG') != typ:
            continue
        sn = (r.get('sn') or '').strip()
        if not sn:
            continue
        b = m.setdefault(sn, [0, 0])
        b[0] += r.get('total') or 0
        b[1] += r.get('done') or 0
    return m


out.append('=== 总量 ===')
out.append('旧 rectify %d 行 → 新 %d 行（净增 %d）' % (len(orr), len(nr), len(nr) - len(orr)))
nid = {str(r['rid']) for r in nr}
oid = {str(r['rid']) for r in orr}
out.append('新增 rid %d 个；消失 rid %d 个' % (len(nid - oid), len(oid - nid)))
dup = [k for k, v in collections.Counter(str(r['rid']) for r in nr).items() if v > 1]
out.append('重复 rid %d 个（必须 0）' % len(dup))
out.append('新按 typ: %s' % collections.Counter(r['typ'] for r in nr).most_common())
out.append('新按 d 月: %s' % dict(sorted(collections.Counter(d(r)[:7] for r in nr).items())))
out.append('空值检查：d 空 %d 行 / sn 空 %d 行 / total<=0 %d 行 / done>total %d 行' % (
    sum(1 for r in nr if not d(r)),
    sum(1 for r in nr if not (r.get('sn') or '').strip()),
    sum(1 for r in nr if (r.get('total') or 0) <= 0),
    sum(1 for r in nr if (r.get('done') or 0) > (r.get('total') or 0))))

out.append('=== 正佳店 10/12 报告 rid=10000002099890 ===')
out.append('旧: %s' % json.dumps([r for r in orr if str(r['rid']) == '10000002099890'], ensure_ascii=False))
out.append('新: %s' % json.dumps([r for r in nr if str(r['rid']) == '10000002099890'], ensure_ascii=False))

out.append('=== 10 月 ZJ 应整改单数（模拟前端 __rectByTypeMap，与用户截图 9 家直营店对齐）===')
mo, mn = agg(orr, '2026-10-01', '2026-10-31'), agg(nr, '2026-10-01', '2026-10-31')
for k in ['远洋城', '海珠同创', '黄圃', '正佳', '康华', '佳润', '利和', '悦盈', '横琴']:
    hits = sorted(sn for sn in set(list(mo) + list(mn)) if k in sn)
    for sn in hits:
        out.append('  %-24s 应整改 %s → %s   已整改 %s → %s' % (
            sn, mo.get(sn, [0, 0])[0], mn.get(sn, [0, 0])[0],
            mo.get(sn, [0, 0])[1], mn.get(sn, [0, 0])[1]))

out.append('=== 10 月 ZJ 全量合计 ===')
for tag, m in [('旧', mo), ('新', mn)]:
    out.append('  %s：%d 家店，应整改 %d 项，已整改 %d 项，整改率 %.1f%%' % (
        tag, len(m), sum(v[0] for v in m.values()), sum(v[1] for v in m.values()),
        100 * sum(v[1] for v in m.values()) / max(1, sum(v[0] for v in m.values()))))

out.append('=== 新增行按月份（验证 6/7/8 月历史单也补上了）===')
add = [r for r in nr if str(r['rid']) not in oid]
out.append('  新增 %d 行，按月: %s' % (len(add), dict(sorted(collections.Counter(d(r)[:7] for r in add).items()))))
out.append('  新增按 typ: %s' % collections.Counter(r['typ'] for r in add).most_common())

open(r'C:/Users/Rain/AppData/Local/Temp/verify_fix249.txt', 'w', encoding='utf-8').write('\n'.join(out))
print('WROTE', len('\n'.join(out)))
