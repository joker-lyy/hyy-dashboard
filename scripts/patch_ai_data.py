# -*- coding: utf-8 -*-
"""
fix252 一次性补丁：把 data.json 的 aiInspection 用最新 AI 报告列表重建（本地补数据，
让线上 AI 页签立即生效；下轮管线 server.py 聚合将自动产出同样口径）。
"""
import json
import os
from collections import defaultdict

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

ai_rep = json.load(open(os.path.join(BASE, "data", "aiReports.json"), encoding="utf-8"))["reports"]
data_doc = json.load(open(os.path.join(BASE, "data", "data.json"), encoding="utf-8"))
data = data_doc["data"]

# 每店最新一份（reportTime 降序取首个）
latest = {}
for r in sorted(ai_rep, key=lambda x: x.get("reportTime") or "", reverse=True):
    sc = str(r.get("storeCode") or "")
    sn = (r.get("storeName") or "").strip()
    if not sc or not sn or "测试" in sn:
        continue
    if sc not in latest:
        latest[sc] = r

def store_row(r):
    return {
        "storeName": r["storeName"],
        "storeCode": r["storeCode"],
        "score": r.get("score"),
        "isPass": r.get("isPass"),
        "unRectifyNum": r.get("unqItems") if r.get("unqItems") is not None else 0,
        "reportId": r["reportId"],
        "_date": r.get("reportDate") or "",
        "testTask": "测试" in (r.get("taskName") or ""),
    }

rows = list(latest.values())
inspected = len(rows)
scores = [float(r["score"]) for r in rows if r.get("score") is not None]
passed = sum(1 for r in rows if r.get("isPass"))
avg = round(sum(scores) / len(scores), 2) if scores else 0.0
unq_total = sum(int(r.get("unqItems") or 0) for r in rows)

region_row = {
    "region": "直营组",
    "position": "培训组（直营组）",
    "storeCount": 9,
    "inspectedCount": inspected,
    "avgScore": avg,
    "hasData": inspected > 0,
    "submitRate": round(inspected / 9 * 100, 1),
    "commentRate": 100.0 if inspected else 0.0,
    "qualifiedRate": round(passed / inspected * 100, 1) if inspected else 0.0,
    "unqualifiedItems": unq_total,
    "scoreMin": min(scores) if scores else None,
    "scoreMax": max(scores) if scores else None,
    "stores": sorted([store_row(r) for r in rows], key=lambda x: x.get("score") or -1, reverse=True),
}

# positions：沿用现有占位（其他组 0 检出），培训组用真实值
old_pos = {p["position"]: p for p in (data.get("aiInspection") or {}).get("positions") or []}
positions = []
for p_old in (data.get("aiInspection") or {}).get("positions") or []:
    p = dict(p_old)
    if p["position"] == "培训组（直营组）":
        p["inspectedCount"] = inspected
        p["avgScore"] = avg
    positions.append(p)

ai = {
    "positions": positions,
    "regions": [region_row],
    "stores": [dict(store_row(r), position="培训组（直营组）", region="直营组", planType="AI")
               for r in rows],
    "rankStores": [dict(store_row(r), position="培训组（直营组）", region="直营组", planType="AI")
                   for r in sorted(rows, key=lambda x: float(x.get("score") or 0), reverse=True)],
    "totalStores": sum(p.get("storeCount") or 0 for p in positions),
    "totalInspected": inspected,
    "_fix252": "aiInspection rebuilt by patch_ai_data.py (fix252)",
}
data["aiInspection"] = ai
data_doc.setdefault("meta", {})["aiRebuiltAt"] = __import__("datetime").datetime.now().strftime("%Y-%m-%d %H:%M:%S")
json.dump(data_doc, open(os.path.join(BASE, "data", "data.json"), "w", encoding="utf-8"), ensure_ascii=False)
print(f"aiInspection 重建：{inspected} 家门店，平均分 {avg}，合格 {passed}，不合格项 {unq_total}")
for r in rows:
    print(" ", r["storeName"], r.get("score"), r.get("reportDate"), "测试" if "测试" in (r.get("taskName") or "") else "正式")
