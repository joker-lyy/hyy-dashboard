import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hhy_api
info = hhy_api.login()
tok = info.get('token')
orgs = hhy_api.flatten_orgs(hhy_api.org_tree(tok))
oid = next((o.get('organizeId') for o in orgs if o.get('organizeName') == '直营组'), None)
rows = hhy_api.fetch_zj_store_stat(tok, '2026-12-01', '2026-12-31', oid)
for x in rows:
    if '海珠同创' in str(x.get('storeName','')) or '黄圃' in str(x.get('storeName','')):
        print('===', x.get('storeName'))
        print(json.dumps(x, ensure_ascii=False, indent=1))
