"""生成 data/selfCompletion.json：直营门店自检完成率（月报口径，整改追踪明细表用）。

口径与「直营门店自检月报」一致：
  完成率 = 已完成报告 ÷ 应完成报告，应完成 = 当月自然日 × 2（开店自检 + 打烊检查）。
  例：12 月 = 31 × 2 = 62；12/06 已完成 11 → 17.7%。
取数：storeZjStat（报表中心 → 门店完成情况汇总），按 orgName 含「直营组」过滤。
"""
import sys, os, json, calendar, datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hhy_api

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(BASE, "data", "selfCompletion.json")

now = datetime.datetime.now()
month_start = now.strftime("%Y-%m-01")
month_end = now.strftime("%Y-%m-") + str(calendar.monthrange(now.year, now.month)[1])
expected = calendar.monthrange(now.year, now.month)[1] * 2

info = hhy_api.login()
token = info.get("token")
if not token:
    raise RuntimeError("登录失败，未拿到 token")
orgs = hhy_api.flatten_orgs(hhy_api.org_tree(token))
oid = next((o.get("organizeId") for o in orgs if o.get("organizeName") == "直营组"), None)

rows = hhy_api.fetch_zj_store_stat(token, month_start, month_end, oid)
stores = []
for x in rows:
    name = str(x.get("storeName") or "")
    org = str(x.get("orgName") or "")
    if "直营组" not in org or "测试" in name:
        continue
    done = int(float(x.get("reportNum") or 0))
    reviewed = int(float(x.get("ydpReportNum") or 0))
    qualified = int(float(x.get("passReportNum") or 0))
    avg = float(x.get("dpAvg") or 0)
    stores.append({
        "storeName": name,
        "storeCode": str(x.get("storeCode") or ""),
        "completed": done,
        "expected": expected,
        "expectedPlan": int(float(x.get("shouldNum") or 0)),
        "reviewed": reviewed,
        "qualified": qualified,
        "dpRate": round(reviewed / done * 100, 1) if done else 0,
        "passRate": round(qualified / reviewed * 100, 1) if reviewed else 0,
        "avgScore": avg,
        "rate": round(done / expected * 100, 1) if expected else 0,
    })
stores.sort(key=lambda s: (-s["rate"], s["storeName"]))

out = {
    "month": now.strftime("%Y-%m"),
    "start": month_start,
    "end": month_end,
    "generatedAt": now.strftime("%Y-%m-%d %H:%M:%S"),
    "basis": "当月自然日 × 2（开店自检 + 打烊检查）",
    "stores": stores,
}
with open(OUT, "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, indent=1)
print("selfCompletion:", out["month"], "stores", len(stores), "expected", expected,
      "totalCompleted", sum(s["completed"] for s in stores))
for s in stores[:10]:
    print(" ", s["storeName"], s["completed"], "/", s["expected"], "=", s["rate"], "%")
