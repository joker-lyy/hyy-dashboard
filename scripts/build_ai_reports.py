# -*- coding: utf-8 -*-
"""
fix252：重生成 data/aiReports.json（AI 慧检全量报告列表，带 reportDate/score/taskName）。

旧文件停在 2026-09-04 且行无日期无分数（fix87 时代接口参数已失效），
前端 aggregateAi 的 loadAiReportsIndex 依赖本文件做区间过滤与测试任务标注。
管线顺序：fetch_data → build_ai_reports → build_unqualified_v2 → 2b/2c…
"""
import json
import os
import sys
import time
from datetime import datetime, timedelta

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(BASE, "scripts"))

import hhy_api  # noqa: E402

OUT_PATH = os.path.join(BASE, "data", "aiReports.json")
DETAIL_PATH = os.path.join(BASE, "data", "reportDetails.json")
MONTHS_BACK = 12


def main():
    tok_res = hhy_api.login()
    tok = tok_res.get("token") if isinstance(tok_res, dict) else tok_res
    today = datetime.now()
    start = (today - timedelta(days=30 * MONTHS_BACK)).replace(day=1).strftime("%Y-%m-%d")
    end = today.strftime("%Y-%m-%d")
    rows = hhy_api.fetch_ai_reports(tok, start, end)
    print(f"[build_ai_reports] {start}~{end} 共 {len(rows)} 份 AI 报告")

    # 明细缓存（isPass/unRectifyNum 用；缺失时补抓——同时服务 build_unqualified_v2 的 entries 生成）
    doc = {}
    try:
        doc = json.load(open(DETAIL_PATH, encoding="utf-8"))
    except Exception:
        doc = {}
    details = doc.setdefault("details", {}) if isinstance(doc, dict) else {}

    def ai_unq_from_cache(rid):
        v = details.get("AI:" + str(rid))
        if not (isinstance(v, dict) and v.get("raw")):
            return None
        items = v["raw"].get("itemList") or []
        unq = 0
        for it in items:
            r = it.get("result")
            rn = str(it.get("resultName") or "")
            if (r is not None and int(r) == 0) or rn == "不合格":
                unq += 1
        return {"unq": unq, "total": len(items)}

    reports = []
    n_new_detail = 0
    for r in rows:
        rid = str(r.get("reportId") or r.get("id") or "")
        if not rid:
            continue
        rt = str(r.get("reportTime") or r.get("reportDate") or "")
        meta = ai_unq_from_cache(rid)
        if meta is None:
            try:
                det = hhy_api.fetch_report_detail(tok, rid, "AI")
                if det and det.get("raw"):
                    details["AI:" + rid] = {"planType": "AI", "reportId": rid, "signId": None,
                                            "endpoint": det.get("endpoint"), "raw": det["raw"]}
                    n_new_detail += 1
                    time.sleep(0.4)
                meta = ai_unq_from_cache(rid)
            except Exception as e:
                print(f"[build_ai_reports][WARN] 明细抓取失败 {rid}: {str(e)[:100]}")
        reports.append({
            "reportId": rid,
            "storeName": (r.get("storeName") or r.get("fullName") or "").strip(),
            "storeCode": str(r.get("storeCode") or ""),
            "orgName": r.get("orgName") or "",
            "taskName": r.get("taskName") or "",
            "reportDate": rt[:10],
            "reportTime": rt,
            "score": r.get("totalScore") if r.get("totalScore") is not None else r.get("score"),
            "isPass": (meta or {}).get("unq") == 0 if meta else None,
            "unqItems": (meta or {}).get("unq"),
            "totalItems": (meta or {}).get("total"),
        })

    out = {"success": True, "generatedAt": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
           "reports": reports}
    json.dump(out, open(OUT_PATH, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    if n_new_detail:
        json.dump(doc, open(DETAIL_PATH, "w", encoding="utf-8"), ensure_ascii=False)
    print(f"[build_ai_reports] 写出 {len(reports)} 份 → aiReports.json（新补明细 {n_new_detail} 份）")


if __name__ == "__main__":
    main()
