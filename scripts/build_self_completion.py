"""生成 data/selfCompletion.json：直营门店自检完成率（月报算法，整改追踪明细表用）。

算法严格复刻「直营门店自检月报」（huiyunying_daily_report/src/api.js shapeRow + monthly 覆盖）：
  应完成报告 = 该月自然日 × 2（早班 + 晚班）；11月=30×2=60，12月=31×2=62。
  已完成报告 = Σ planList[].reportNum
  已点评报告 = Σ planList[].ydpReportNum
  合格报告   = Σ planList[].passReportNum
  完成率 = 已完成 ÷ 应完成；点评率 = 已点评 ÷ 已完成；合格率 = 合格 ÷ 已点评。
  注意：不能用顶层 reportNum/shouldNum 字段（口径不同，shouldNum 会到 64）。

同时输出【当月】和【上月】两个月，供整改追踪表两列对比展示：
  顶层 = 当月（兼容旧前端 stores/month）；
  previous = 上月。
"""
import sys, os, json, calendar, datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import hhy_api

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(BASE, "data", "selfCompletion.json")

now = datetime.datetime.now()

def month_bounds(y, m, expected_override=None):
    days = calendar.monthrange(y, m)[1]
    exp = expected_override if expected_override is not None else days * 2
    return f"{y:04d}-{m:02d}-01", f"{y:04d}-{m:02d}-{days:02d}", exp

# 月报算法（huiyunying_daily_report）：应完成 = 已过天数 × 2（每天开店+打烊各1份）。
#   完整历史月 = 当月天数×2（11月=60）；当月进行中 = 今天日号×2（12/07=14）。
#   之前误用整月天数×2（12月=62）导致 12/07 已完成14 → 14/62=22.6%，与月报口径不符。
cur_start, cur_end, cur_expected = month_bounds(now.year, now.month, now.day * 2)
if now.month == 1:
    py, pm = now.year - 1, 12
else:
    py, pm = now.year, now.month - 1
prev_start, prev_end, prev_expected = month_bounds(py, pm)

info = hhy_api.login()
token = info.get("token")
if not token:
    raise RuntimeError("登录失败，未拿到 token")
orgs = hhy_api.flatten_orgs(hhy_api.org_tree(token))
oid = next((o.get("organizeId") for o in orgs if o.get("organizeName") == "直营组"), None)

def fetch_month(start, end, expected):
    rows = hhy_api.fetch_zj_store_stat(token, start, end, oid)
    stores = []
    for x in rows:
        name = str(x.get("storeName") or "")
        org = str(x.get("orgName") or "")
        if "直营组" not in org or "测试" in name:
            continue
        plan = x.get("planList") or []
        done = int(sum(float(p.get("reportNum") or 0) for p in plan))
        reviewed = int(sum(float(p.get("ydpReportNum") or p.get("dpNum") or 0) for p in plan))
        qualified = int(sum(float(p.get("passReportNum") or p.get("passNum") or 0) for p in plan))
        avgs = [float(p.get("dpAvg")) for p in plan if p.get("dpAvg") and float(p.get("dpAvg")) > 0]
        avg = round(sum(avgs) / len(avgs), 1) if avgs else 0
        # 看板「直营组·自检门店清单」弹窗口径（用户定稿 12/7）：
        #   应完成 = max(已完成, 该月自然日×2)，完成率 = 已完成 ÷ 应完成，封顶 100%。
        #   例：已完成 64、基准 60 → 应完成显示 64、完成率 100%（而非 106.7%）。
        eff_expected = max(done, expected)
        stores.append({
            "storeName": name,
            "storeCode": str(x.get("storeCode") or ""),
            "completed": done,
            "expected": expected,
            "expectedEff": eff_expected,
            "reviewed": reviewed,
            "qualified": qualified,
            "dpRate": round(reviewed / done * 100, 1) if done else 0,
            "passRate": round(qualified / reviewed * 100, 1) if reviewed else 0,
            "avgScore": avg,
            "rate": round(done / eff_expected * 100, 1) if eff_expected else 0,
        })
    stores.sort(key=lambda s: (-s["rate"], s["storeName"]))
    return stores

cur_stores = fetch_month(cur_start, cur_end, cur_expected)
prev_stores = fetch_month(prev_start, prev_end, prev_expected)

out = {
    "month": now.strftime("%Y-%m"),
    "start": cur_start,
    "end": cur_end,
    "expected": cur_expected,
    "generatedAt": now.strftime("%Y-%m-%d %H:%M:%S"),
    "basis": "应完成=该月自然日×2；已完成=planList.reportNum 求和（复刻直营门店自检月报算法）",
    "stores": cur_stores,
    "previous": {
        "month": f"{py:04d}-{pm:02d}",
        "start": prev_start,
        "end": prev_end,
        "expected": prev_expected,
        "stores": prev_stores,
    },
}
with open(OUT, "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, indent=1)

print("selfCompletion: cur", out["month"], "expected", cur_expected,
      "stores", len(cur_stores), "| prev", out["previous"]["month"],
      "expected", prev_expected, "stores", len(prev_stores))
print(" 当月:")
for s in cur_stores[:10]:
    print("  ", s["storeName"], s["completed"], "/", s["expected"], "=", s["rate"], "%")
print(" 上月:")
for s in prev_stores[:10]:
    print("  ", s["storeName"], s["completed"], "/", s["expected"], "=", s["rate"], "%")
