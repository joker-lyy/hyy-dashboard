# -*- coding: utf-8 -*-
"""定位 fix249 重建后的重复 rid / 空日期行"""
import json, collections
p = r'E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard/data/unqualified_v2.json'
rows = json.load(open(p, encoding='utf-8'))['rectify']
out = []
cnt = collections.Counter(str(r['rid']) for r in rows)
dups = [k for k, v in cnt.items() if v > 1]
out.append('=== 重复 rid %d 个 ===' % len(dups))
for rid in dups:
    for r in rows:
        if str(r['rid']) == rid:
            out.append('  %s' % json.dumps(r, ensure_ascii=False))
out.append('=== d 为空 %d 行 ===' % sum(1 for r in rows if not (r.get('d') or '')[:10]))
for r in rows:
    if not (r.get('d') or '')[:10]:
        out.append('  %s' % json.dumps(r, ensure_ascii=False))
# 这些 rid 在本地明细里是什么
import glob, os
DET = r'E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard/data/details'
out.append('=== 相关明细文件 ===')
for rid in set(dups + [str(r['rid']) for r in rows if not (r.get('d') or '')[:10]]):
    fs = glob.glob(os.path.join(DET, '*_%s.json' % rid))
    for f in fs:
        try:
            j = json.load(open(f, encoding='utf-8'))
            det = j.get('detail') or {}
            raw = det.get('raw') or {}
            out.append('  %s | planType=%s reportDate=%s raw.reportDate=%s storeName=%s' % (
                os.path.basename(f), det.get('planType'), det.get('reportDate'),
                raw.get('reportDate'), det.get('storeName') or raw.get('storeName')))
        except Exception as e:
            out.append('  %s | 读取失败 %r' % (os.path.basename(f), e))
open(r'C:/Users/Rain/AppData/Local/Temp/fix249_anomalies.txt', 'w', encoding='utf-8').write('\n'.join(out))
print('WROTE', len('\n'.join(out)))
