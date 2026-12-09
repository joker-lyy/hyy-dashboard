# -*- coding: utf-8 -*-
"""
fix258：把 aiReports.json 里有、但 data/details/AI_<rid>.json 缺失的 AI 报告明细，
从精简版 reportDetails.json 的 details["AI:<rid>"] 补成单文件。

背景：build_ai_reports.py 每天把新 AI 报告明细抓进精简版 reportDetails.json（约2MB），
但 sync_ghpages.py 的 2b 拆单文件步骤在 build_ai_reports 之前跑，且从 hhy-deploy 全量源拆，
导致当天新增 AI 报告（如 12-07/12-08）没有 details 单文件 → 前端弹窗懒加载取不到 → 点开无内容。
本脚本作为即时修复，把缺的单文件补齐。

幂等：已存在的单文件不覆盖。
"""
import json
import os
from datetime import datetime

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DETAIL_PATH = os.path.join(BASE, "data", "reportDetails.json")
AI_REPORTS_PATH = os.path.join(BASE, "data", "aiReports.json")
DETAILS_DIR = os.path.join(BASE, "data", "details")


def main():
    reports = json.load(open(AI_REPORTS_PATH, encoding="utf-8"))["reports"]
    rd = json.load(open(DETAIL_PATH, encoding="utf-8"))
    details = rd.get("details", {})
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    added, skipped, no_raw = 0, 0, 0
    for r in reports:
        rid = str(r.get("reportId") or "")
        if not rid:
            continue
        out = os.path.join(DETAILS_DIR, "AI_" + rid + ".json")
        if os.path.exists(out):
            skipped += 1
            continue
        src = details.get("AI:" + rid)
        if not (isinstance(src, dict) and src.get("raw")):
            no_raw += 1
            continue
        payload = {
            "generatedAt": now,
            "detail": {
                "planType": "AI",
                "reportId": rid,
                "storeName": (r.get("storeName") or "").strip(),
                "storeCode": str(r.get("storeCode") or ""),
                "reportDate": str(r.get("reportDate") or "")[:10],
                "raw": src["raw"],
            },
        }
        with open(out, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)
        added += 1
    print(f"[backfill_ai_details] 补 {added} 份, 已存在跳过 {skipped}, 无raw {no_raw}")


if __name__ == "__main__":
    main()
