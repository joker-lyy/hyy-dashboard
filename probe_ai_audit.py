# -*- coding: utf-8 -*-
"""probe AI audit report api (fix252)"""
import json, urllib.request

TOKEN = "eyJhbGciOiJIUzUxMiJ9.eyJ4ZXRVc2VySWQiOm51bGwsImlzU3RvcmVFbXAiOjAsInN1YiI6ImNqc3N8MTAwMDAwMDAwMDAxMDh8MTAwMDAwMDE5MzEzMjIiLCJlbXBsb3llZU5hbWUiOiLpq5jnkZ7nkZwiLCJkaW5ndGFsa0NvcnBJZCI6bnVsbCwid2VDaGF0VXNlclJpZCI6bnVsbCwiY3JlYXRlZCI6MTc5NjI2NDQxMzgzNiwicm9sZXMiOlsxMDQsMTA0LDQ4NzAsNTE3OTNdLCJlbXBsb3llZUlkIjoxMDAwMDAwMDAwMDEwOCwiZW50IjoiY2pzcyIsImlzR3JleSI6ZmFsc2UsImF1dGhvcml0aWVzIjpbeyJhdXRob3JpdHkiOiJCQVNFIn1dLCJ4ZXRTZGtVc2VySWQiOm51bGwsImVtcGxveWVlQ29kZSI6Ijg4OCIsImlzTmV3T3BlbkxpYnJhcnkiOmZhbHNlLCJpc1N0b3JlRW1wbG95ZWUiOjAsImRpbmdVc2VySWQiOm51bGwsInBhc3N3b3JkIjoiYWZkZDBiNGFkMmVjMTcyYzU4NmUyMTUwNzcwZmJmOWUiLCJ3ZUNoYXRDb3JwSWQiOm51bGwsIm9yZ2FuaXphdGlvbnMiOlsxMDAwMDAwMDAxOTk2MCwxLDEwMDAwMDAwMzk5MDE1LDEwMDAwMDAwMzk5MDE1XSwiY3VycmVudFJvbGUiOjEwNCwiY3VycmVudE9yZ2FuaXphdGlvbiI6MSwiZXhwIjoxNzk2MzUwODEzLCJyb2xlR3JvdXBJZCI6MTAwMDAwMDE5MzEzMjJ9.yVqA4ChGbL2KpDmN4tZzUYQunqT7QjQnKkBDfCtgl_kwmUmSN0kdYMEKaAbRlxxiF624q7fFVjn5BOYshmtTog"

def post(url, body):
    req = urllib.request.Request(url, data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "ent": "cjss", "token": TOKEN,
                 "Origin": "https://zhyy.ruipos.com", "Referer": "https://zhyy.ruipos.com/",
                 "User-Agent": "Mozilla/5.0", "timeZone": "Asia/Shanghai"})
    return json.loads(urllib.request.urlopen(req, timeout=30).read().decode("utf-8"))

url = "https://zhyyapp.ruipos.com/statRi/web/ai/audit/report/page/list?ent=cjss&version=1"
r = post(url, {"pageNumber":1,"pageSize":3,"startReportDate":"2026-11-03","endReportDate":"2026-12-03"})
print("code:", r.get("code"), "msg:", r.get("message"))
d = r.get("data") or {}
print("data keys:", list(d.keys()) if isinstance(d, dict) else type(d))
rows = d.get("list") or d.get("rows") or d.get("records") or []
print("totalRow:", d.get("totalRow"), d.get("total"), "rows:", len(rows))
if rows:
    print(json.dumps(rows[0], ensure_ascii=False, indent=1)[:3000])
with open("probe_ai_out.txt", "w", encoding="utf-8") as f:
    f.write(json.dumps(r, ensure_ascii=False, indent=1))
print("full saved to probe_ai_out.txt")
