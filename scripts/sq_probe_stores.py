# -*- coding: utf-8 -*-
"""复现管线取数：切换到培训组岗位后，直营组叶子的门店清单与过滤结果。"""
import sys, os, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hhy_api
import hhy_config as cfg

lg = hhy_api.login()
token0 = lg.get("token") if isinstance(lg, dict) else lg

res = {}
for pos, org in cfg.TARGET_POSITIONS:
    if "培训" not in org:
        continue
    token, matched = hhy_api.switch_position_and_login(pos, org)
    leaves = hhy_api.leaf_regions(token, root_name=org)
    detail = []
    for leaf in leaves:
        rname = leaf.get("organizeName", "")
        if not rname:
            continue
        stores = hhy_api.fetch_stores_by_organize(token, leaf.get("organizeId"))
        valid = [s for s in stores if not (str(s.get("fullName", "")).strip() in {"广州天河正佳广场店"} or "测试" in str(s.get("fullName", "")).lower() or "删除" in str(s.get("fullName", "")).lower()) and s.get("storeStatus") not in ("bd", "ty")]
        detail.append({
            "leaf": rname,
            "currentStoreCount": leaf.get("currentStoreCount"),
            "total": len(stores),
            "valid": len(valid),
            "excluded": [{"n": s.get("fullName"), "st": s.get("storeStatus")} for s in stores if s not in valid],
        })
    res[org] = detail

with open(r"C:\Users\Rain\AppData\Local\Temp\sq_probe2.json", "w", encoding="utf-8") as f:
    json.dump(res, f, ensure_ascii=False, indent=1)
print("done")
