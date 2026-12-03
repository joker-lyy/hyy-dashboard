# -*- coding: utf-8 -*-
"""探针：storeInspectionReport 415 后测试不同请求格式"""
import sys, json, traceback
sys.path.insert(0, r"E:\Rain\WB\WorkBuddy\工具制作\hyy-dashboard\scripts")
import requests
import hhy_api as api

token, _ = api._tree_session()
print("login ok")

HOSTS = ["https://zhyyapp-en.ruipos.com", "https://zhyyapp.ruipos.com"]
path = "/web/ri/cg/stat/storeInspectionReport?version=1"
params = {"startDate": "2026-10-01", "endDate": "2026-10-30", "pageNumber": 1, "pageSize": 500}

def try_case(name, fn):
    for h in HOSTS:
        try:
            r = fn(h + path)
            print(f"[{name}] {h} -> HTTP {r.status_code}")
            if r.status_code == 200:
                try:
                    d = r.json()
                    code = d.get("code", d.get("status"))
                    data = d.get("data")
                    n = len(data) if isinstance(data, list) else (len((data or {}).get("list", [])) if isinstance(data, dict) else "?")
                    print(f"[{name}] OK code={code} rows={n}")
                except Exception as e:
                    print(f"[{name}] 200 但非 JSON: {e} | {r.text[:200]}")
                return True
            else:
                print(f"[{name}] body: {r.text[:200]}")
        except Exception as e:
            print(f"[{name}] {h} EXC {e}")
    return False

# A: 现行方式 query + 空 form body
def a(url):
    hd = dict(api._headers(token)); hd["Content-Type"] = "application/x-www-form-urlencoded"
    return requests.post(url, params=params, data={}, headers=hd, timeout=30)
try_case("A-query+emptyform", a)

# B: query + JSON 空 body
def b(url):
    return requests.post(url, params=params, json={}, headers=api._headers(token), timeout=30)
try_case("B-query+jsonbody", b)

# C: JSON body（参数进 body）
def c(url):
    return requests.post(url, json=params, headers=api._headers(token), timeout=30)
try_case("C-jsonbody-params", c)

# D: form data= 参数进 body
def d(url):
    hd = dict(api._headers(token)); hd["Content-Type"] = "application/x-www-form-urlencoded"
    return requests.post(url, data={"data": json.dumps(params)}, headers=hd, timeout=30)
try_case("D-formdata-data", d)

# E: GET query
def e(url):
    return requests.get(url, params=params, headers=api._headers(token), timeout=30)
try_case("E-get-query", e)
