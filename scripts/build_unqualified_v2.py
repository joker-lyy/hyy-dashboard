#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
重建 data/unqualified_v2.json（「巡检问题汇总及整改跟进」板块唯一数据源）。

数据来源（全部本地，无需登录）：
  data/details/<TYP>_<rid>.json   逐份报告明细（raw.notcategoryList = 不合格项）
  data/unqualified_v2.json        旧文件 —— 仅用于继承 AI 条目与 skippedAiTest（AI 报告无本地明细管线）

输出 schema 与 v2/app.js 前端完全对齐：
  types.CG/ZJ/SP/AI.entries[]  {rid,sn,sc,d,cat,t,desc,img:[{u,ts}],rg,ps}
  cgCompare[]                  {sn,rg,ps,pd,cd,pu,cu,delta,verdict,repeated,regressed,improved}
  rectify[]                    {typ,rid,sn,rg,ps,d,total,done}

要点：
  - fix148：commitImgUploadTime 按逗号拆分与 commitImgurl 逐张配对
  - fix123：剥离照片 URL 的 OSS 压缩参数，保留原始图
  - fix205：cgCompare 对比链剔除自检报告（手动标记 + 直营自检表模板），只对比真实巡检
  - fix249：rectify 以平台整改单接口为准反向补齐（明细常在报告当天「未点评」时抓取，
    次日督导点评出整改单后明细不回补 → items 空 → 应整改单数显示 0）。整改单接口
    按月分段全量拉取（跨度不可超 1 年，95 天窗口会漏 6/7/8 月历史单），平台有单的
    报告一律按平台整改项生成 rectify 行；接口失败则完整回退本地明细旧逻辑。
  - 每次运行全量重建（脚本幂等），由每日管线在 collect_raw 之后调用
"""
import glob
import json
import os
import re
import sys
from datetime import datetime, timedelta

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # 仓库根
DETAIL_DIR = os.path.join(BASE, "data", "details")
OUT_PATH = os.path.join(BASE, "data", "unqualified_v2.json")

# fix187：无单判定需要整改单实时接口，登录态注入方式与 2b2（refresh_rectify_details）一致
PIPE = os.path.join(os.path.dirname(BASE), "慧运营看板自动更新")
sys.path.insert(0, PIPE)
import auto_update_daily  # noqa: F401,E402  模块层注入 HY_* 凭证
import requests  # noqa: E402
import hhy_api  # noqa: E402

TYPES = ("CG", "ZJ", "SP")

# fix205：巡检变化对比只串「真实巡检」——自检报告不入对比链（口径与前端 fix195/fix203 一致）：
#   ① 手动标记：data/selfCheckMarks.json marks 键「rid:<rid>」（key=888 页面勾选）
#   ② 直营自检表模板：明细 raw.templateId == 10000001677588（QSC常规巡检·直营自检表）
# 自检是门店日常行为，串进链里会产出「自检→自检」「同日 9/22→9/22」等无效对比。
SELF_CHECK_TPL_ID = "10000001677588"

RAW_SN_MAP = {}  # rid -> 门店名（从 raw 月度汇总反查，兜底历史明细文件缺 storeName）
RAW_NL_MAP = {}  # rid -> 组织路径（raw 月度汇总 nl 字段，fix182 区域兜底）
RAW_D_MAP = {}   # rid -> 报告日期 d（fix249：本地无明细文件、只有整改单时用它拿准确报告日）


def load_raw_maps():
    """扫 raw 月度汇总建两张反查表：
    ① rid->sn：部分历史明细文件（如 9/06 一次性脚本所抓的 21 份）顶层无 storeName，
       导致板块按门店分组时出现「-」卡片，反查兜底。
    ② rid->nl：明细 raw.nameLink 对 ZJ（门店自检）恒为 '总部'，无区域信息（fix182），
       用月度汇总的 nl（检查人组织路径，如 '总经办/加盟服务部/新店运营组/陈晓君区域'）兜底。"""
    RAW_SN_MAP.clear()
    RAW_NL_MAP.clear()
    RAW_D_MAP.clear()
    raw_dir = os.path.join(BASE, "data", "raw")
    if not os.path.isdir(raw_dir):
        return
    for fp in glob.glob(os.path.join(raw_dir, "*.json")):
        if os.path.basename(fp) == "index.json":
            continue
        try:
            j = json.load(open(fp, encoding="utf-8"))
        except Exception:
            continue
        for g in (j.get("positions") or {}).values():
            for t in ("cg", "zj", "sp"):
                for r in g.get(t, []) or []:
                    rid = str(r.get("rid") or "")
                    if not rid:
                        continue
                    sn = (r.get("sn") or "").strip()
                    if sn and rid not in RAW_SN_MAP:
                        RAW_SN_MAP[rid] = sn
                    nl = (r.get("nl") or "").strip()
                    if nl and rid not in RAW_NL_MAP:
                        RAW_NL_MAP[rid] = nl
                    d = to_date(r.get("d") or r.get("reportDate"))
                    if d and rid not in RAW_D_MAP:
                        RAW_D_MAP[rid] = d


def parse_nl(nl):
    """组织路径 → (区域rg, 组别ps)。'总经办/加盟服务部/加盟营运组/赖先晓区域' → ('赖先晓区域','加盟营运组')"""
    if not nl or not isinstance(nl, str):
        return "", ""
    # fix182：多检查人路径会用「、」拼接（'.../超级加盟商、.../谢艺坤区域'），先取首段再解析
    nl = nl.split("、")[0]
    parts = [p for p in nl.split("/") if p]
    if not parts:
        return "", ""
    rg = parts[-1]
    ps = parts[-2] if len(parts) >= 2 else ""
    # 2026-12-30：苍井食堂（总经办/加盟服务部/苍井食堂）组别应归「苍井食堂」而非「加盟服务部」
    if "苍井食堂" in nl:
        ps = "苍井食堂"
        rg = "苍井食堂"
    return rg, ps


CLOSED_STORES = ["广州天河正佳广场店"]  # fix269：已关店（12/7 关店），全链路不统计


def is_test_store(name):
    """AI 明细过滤（fix252）：与 server.is_test_store 同口径——测试/已关店门店不入条目。"""
    n = str(name or "")
    if any(c in n for c in CLOSED_STORES):
        return True
    return ("测试" in n) or ("test" in n.lower())


def norm_img_url(u):
    """fix123/fix151：剥 OSS 签名参数（防 GitHub Push Protection），保留 x-oss-process 缩略参数
    并确保首参数用 '?' 分隔。fix151 修复：旧版 split('?')[0] 对已被坏剥离的 URL
    （xxx.jpg&x-oss-process=... 缺问号）无能为力，坏 URL 直接入库致全站图片 404。"""
    if not isinstance(u, str):
        return ""
    import re as _re
    u = u.strip()
    for pat in (_re.compile(r'[?&]Expires=\d+'),
                _re.compile(r'[?&]OSSAccessKeyId=[^&"\' ]+'),
                _re.compile(r'[?&]Signature=[^&"\' ]+')):
        u = pat.sub('', u)
    return _re.compile(r'(?<!\?)&x-oss-process=').sub('?x-oss-process=', u)


def item_photos(it):
    """commitImgurl 与 commitImgUploadTime 逐张配对（fix148）。"""
    urls = it.get("commitImgurl") or []
    if isinstance(urls, str):
        urls = [urls] if urls else []
    times = it.get("commitImgUploadTime") or ""
    tlist = [t.strip() for t in str(times).split(",")] if times else []
    photos = []
    for i, u in enumerate(urls):
        nu = norm_img_url(u)
        if not nu:
            continue
        photos.append({"u": nu, "ts": tlist[i] if i < len(tlist) else ""})
    return photos


def to_date(s):
    if not s:
        return ""
    return str(s)[:10]


ORDER_API = "https://hyygrayapi.ruipos.com/web/ri/item/list"


def fetch_orders(months_back=11):
    """fix187 + fix249：整改单实时接口「按月分段全量」→ {reportId: [整改项, ...]}。

    为什么必须按月分段（11/10 实测）：
      ① 接口硬限制 startDate~endDate 跨度 ≤ 1 年，超了直接返回
         {"message":"查询时间不可超过1年"} 且 data 为空（静默 0 条，极易误判）；
      ② 旧版单窗口 95 天只覆盖近 3 个月，6/7/8 月的历史整改单全漏
         （按月分段后比 95 天窗口多出 322 份报告有单）。
    每段用首页 totalRow 做条数校验，累计不足不结束，确保翻页不漏单。
    失败返回 ({}, False)：调用方完整回退本地明细旧逻辑，绝不因本功能挂掉整条重建。
    """
    from collections import defaultdict
    try:
        tok = hhy_api.login()
        if isinstance(tok, dict):
            tok = tok.get("token") or (tok.get("data") or {}).get("token")
        S = requests.Session()
        S.headers.update({
            "Accept": "application/json, text/plain, */*",
            "Content-Type": "application/json",
            "Origin": "https://hyygray.ruipos.com",
            "Referer": "https://hyygray.ruipos.com/rectificationList",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/153.0.0.0 Safari/537.36",
            "accept-language": "zh-CN,zh;q=0.9",
            "ent": "cjss",
            "timeZone": "Asia/Shanghai",
            "token": tok,
        })
        # 从约 months_back 个月前的月初起，逐月分段到今天（每段 ≤ 1 个月，规避 1 年限制）
        cur = (datetime.now() - timedelta(days=30 * months_back)).replace(day=1)
        endall = datetime.now() + timedelta(days=1)
        orders = defaultdict(list)
        n_pages, n_items, n_seg = 0, 0, 0
        while cur < endall:
            nxt = datetime(cur.year + (1 if cur.month == 12 else 0),
                           (cur.month % 12) + 1, 1)
            s = cur.strftime("%Y-%m-%d")
            e = min(nxt, endall).strftime("%Y-%m-%d")
            page, got, want = 1, 0, None
            while page <= 200:
                j = S.post(ORDER_API + "?version=1", json={
                    "pageNumber": page, "pageSize": 200, "sortField": "createTime",
                    "sortOrder": "desc", "startDate": s, "endDate": e}, timeout=30).json()
                lst = j.get("data") or []
                if page == 1:
                    try:
                        want = int(j.get("totalRow") or 0) or None
                    except (TypeError, ValueError):
                        want = None
                    if j.get("message"):
                        print(f"[fix249][WARN] 整改单段 {s}~{e} 接口提示：{j.get('message')}")
                for it in lst:
                    rid = str(it.get("reportId") or "")
                    if rid:
                        orders[rid].append(it)
                got += len(lst)
                n_pages += 1
                n_items += len(lst)
                if not lst or j.get("isLastPage"):
                    break
                if want and got >= want:
                    break
                if len(lst) < 200:
                    break
                page += 1
            if want and got < want:
                print(f"[fix249][WARN] 整改单段 {s}~{e} 只拉到 {got}/{want} 条，可能漏单！")
            n_seg += 1
            cur = nxt
        # 分段边界可能重复返回同一整改项（endDate 闭区间），按 disqualifiedId 去重
        for rid, its in list(orders.items()):
            seen, uniq = set(), []
            for it in its:
                k = str(it.get("disqualifiedId") or it.get("itemId") or "")
                if k and k in seen:
                    continue
                if k:
                    seen.add(k)
                uniq.append(it)
            orders[rid] = uniq
        print(f"[fix249] 整改单按月分段拉取：{n_seg} 段 / {n_pages} 页 / "
              f"{n_items} 条（去重后 {sum(len(v) for v in orders.values())}）/ {len(orders)} 份报告有单")
        return dict(orders), True
    except Exception as e:
        print(f"[fix249][WARN] 整改单接口拉取失败，本轮跳过反向补齐与无单判定: {e}")
        return {}, False


def order_status_counts(its):
    """平台整改项 → (total, done, open, rev)。ifCorrected 取值：已整改/待整改/待审核。"""
    c = {"已整改": 0, "待整改": 0, "待审核": 0}
    for x in its:
        k = str(x.get("ifCorrected") or "").strip()
        if k in c:
            c[k] += 1
    return len(its), c["已整改"], c["待整改"], c["待审核"]


def meta_from_order(rid, it):
    """fix249：本地完全没有明细文件、但平台有整改单的报告，用整改单 + raw 反查构造 meta。
    报告日期优先 RAW_D_MAP（raw 月度汇总里的真实报告日，避免用整改单 createTime
    导致跨月区间错档）；门店/组织/类型取整改单字段。"""
    src = str(it.get("source1") or "").upper()
    # fix252：AI 稽核整改单 source1='aa' → 归到前端 AI 慧检板块（typ='AI'）
    typ = src if src in ("CG", "ZJ", "SP", "FI", "ZX") else ("AI" if src == "AA" else "CG")
    rg, ps = parse_nl(it.get("nameLink") or "")
    return {
        "typ": typ, "rid": rid,
        "sn": (it.get("fullName") or "").strip(),
        "sc": str(it.get("storeCode") or ""),
        "d": RAW_D_MAP.get(rid) or to_date(it.get("createTime")),
        "rg": rg, "ps": ps,
    }


def extract_report(fp):
    """读取一份明细文件 → (report_meta, unq_items) ；无不合格项时 items 为空。"""
    try:
        j = json.load(open(fp, encoding="utf-8"))
    except Exception as e:
        print(f"[skip] {os.path.basename(fp)}: {e}")
        return None, []
    det = j.get("detail") or {}
    raw = det.get("raw") or {}
    typ = (det.get("planType") or os.path.basename(fp).split("_")[0]).upper()
    rid = str(raw.get("reportId") or det.get("reportId") or "")
    if not rid:
        return None, []
    sn = raw.get("storeName") or det.get("storeName") or RAW_SN_MAP.get(rid, "")
    d = to_date(raw.get("reportDate") or det.get("reportDate"))
    # fix182：ZJ（门店自检）明细 raw.nameLink 恒为 '总部'（报告归属部门，无区域信息），
    # 曾致整改追踪表区域列 325 行全显示「总部」。三层取值：
    #   nameLink(≥2段) → creatorNameLink → raw月度汇总 nl 反查。
    # CG 两字段一致不受影响；SP 的 nameLink 为 3 段（…/加盟营运组）保持原判。
    nl1 = raw.get("nameLink") or ""
    rg, ps = parse_nl(nl1)
    if len([p for p in nl1.split("/") if p]) < 2:
        rg2, ps2 = parse_nl(raw.get("creatorNameLink") or "")
        if rg2:
            rg, ps = rg2, ps2
    if (not rg or rg == "总部") and rid in RAW_NL_MAP:
        rg2, ps2 = parse_nl(RAW_NL_MAP[rid])
        if rg2 and rg2 != "总部":
            rg, ps = rg2, ps2
    sc = str(raw.get("storeCode") or "")
    meta = {"typ": typ, "rid": rid, "sn": sn, "sc": sc, "d": d, "rg": rg, "ps": ps,
            "tid": str(raw.get("templateId") or "")}  # fix205：模板 id 随 meta 透出供对比链剔除自检
    items = []
    for cat in raw.get("notcategoryList") or []:
        cname = cat.get("categoryName") or ""
        for it in cat.get("itemList") or []:
            if it.get("isQualified"):
                continue  # 只要不合格项
            items.append({
                "cat": cname or (it.get("categoryName") or ""),
                "t": it.get("title") or "",
                "desc": it.get("disQualifiedDesc") or "",
                "img": item_photos(it),
                "st": it.get("isCorrected"),  # fix186：整改状态随条目透出（0未整改/1已整改/2待审核）
                "corrected": it.get("isCorrected") == 1,  # fix185：isCorrected 三态 0未整改/1已整改/2待审核，仅1算已整改
            })
    # fix179：部分明细（尤其 ZJ 打烊/开店检查新模板）notcategoryList 为空，
    # 不合格项只存在 categoryList.itemList（isQualified=False）。兜底提取，避免整份报告漏条目。
    if not items:
        for cat in raw.get("categoryList") or []:
            cname = cat.get("categoryName") or ""
            for it in cat.get("itemList") or []:
                q = it.get("isQualified")
                if q is not False and str(q).strip().lower() != "false":
                    continue  # 只取明确不合格；未点评(None)不算
                items.append({
                    "cat": cname or (it.get("categoryName") or ""),
                    "t": it.get("title") or "",
                    "desc": it.get("disQualifiedDesc") or "",
                    "img": item_photos(it),
                    "st": it.get("isCorrected"),  # fix186：整改状态随条目透出（0未整改/1已整改/2待审核）
                    "corrected": it.get("isCorrected") == 1,  # fix185：isCorrected 三态 0未整改/1已整改/2待审核，仅1算已整改
                })
    return meta, items


def load_selfcheck_marks():
    """fix205：读 fix195 手动自检标记（键格式 rid:<rid>）。文件缺失/损坏返回空集（不阻断重建）。
    fix250：合并 selfCheckAuto.json（直营店 CG 报告非稽核三人组提交 = 自动自检）。"""
    keys = set()
    for fname in ("selfCheckMarks.json", "selfCheckAuto.json"):
        try:
            j = json.load(open(os.path.join(BASE, "data", fname), encoding="utf-8"))
            keys |= set((j.get("marks") or {}).keys())
        except Exception:
            pass
    return keys


def main():
    load_raw_maps()
    files = sorted(glob.glob(os.path.join(DETAIL_DIR, "*.json")))
    reports = {}
    for fp in files:
        meta, items = extract_report(fp)
        if not meta:
            continue
        # fix249：历史遗留「同一 rid 双写」空壳明细（如 VIDEO_10000001213422.json 与
        # SP_10000001213422.json 其实是同一份视频巡检报告，VIDEO 那份 reportDate/
        # storeName 全空、无不合格项）。旧逻辑因 items 空自然跳过；fix249 用平台整改单
        # 反向补齐后它会被当成另一份报告，生成重复 rid 行 + 空 d 行（空 d 会被前端
        # __rectByTypeMap 计入所有月份区间，数字虚高）。真正数据由同名 SP 明细提供；
        # 若某 rid 只有空壳，下方 ② 会用整改单 + raw 反查补齐，不会漏。
        # 注意：sn 可能被 RAW_SN_MAP 反查补上，不能拿 sn 判空；报告日 d 才是硬指标。
        if not meta["d"]:
            continue
        reports[(meta["typ"], meta["rid"])] = (meta, items)

    # ---- fix190：报告归属统一按门店组织 ----
    # 背景（9/18 用户实测）：SP 视频巡检由总部督导执行，fix182 三层取到的是督导组织
    # （rg=加盟营运组 ps=加盟服务部），致同一家店的行散落到督导组——黄圃（直营组·培训组）
    # 的视频巡检未完成项，在整改追踪筛「培训组/直营组」都看不到，与门店清单（按门店
    # 组织分组）对不上，用户质疑两边数据矛盾。
    # 规则：以库内 CG/ZJ 行（店长提交=门店组织）的众数为该店归属，覆盖 SP 行 rg/ps；
    # 库内无该店 CG/ZJ 行的（极少）保持原值。entries/rectify/cgCompare 均继承 meta，自动生效。
    from collections import Counter as _Counter
    sn_org_cnt = {}
    for (_t, _rid), (meta, _items) in reports.items():
        if meta["typ"] in ("CG", "ZJ") and meta["sn"] and meta["rg"]:
            sn_org_cnt.setdefault(meta["sn"], _Counter())[(meta["rg"], meta["ps"])] += 1
    sn_org = {sn: c.most_common(1)[0][0] for sn, c in sn_org_cnt.items()}
    n_fix190 = 0
    for (_t, _rid), (meta, _items) in reports.items():
        if meta["typ"] == "SP" and meta["sn"] in sn_org and (meta["rg"], meta["ps"]) != sn_org[meta["sn"]]:
            meta["rg"], meta["ps"] = sn_org[meta["sn"]]
            n_fix190 += 1
    print(f"[fix190] 门店归属统一：{len(sn_org)} 家店有 CG/ZJ 基准，SP 行改判 {n_fix190} 份")

    # ---- fix187：整改单存在性核验 ----
    # 报告日 ≤ 今天-2（出单最长约 1 天，留 2 天窗口）且整改单接口无此报告的 rid
    # → 该报告内 st=0 的项改标 st=3（无整改单）。st=1/st=2 不动（待审核预期不出单）。
    orders, order_ok = fetch_orders()
    n_st3 = 0
    if order_ok:
        cutoff = (datetime.now() - timedelta(days=2)).strftime("%Y-%m-%d")
        for (_t, _rid), (meta, items) in reports.items():
            if not items or not meta["d"] or meta["d"] > cutoff:
                continue
            if meta["rid"] in orders:
                continue
            for it in items:
                if it.get("st") == 0:
                    it["st"] = 3
                    n_st3 += 1
        n_rep3 = sum(1 for _m, its in reports.values() if any(x.get("st") == 3 for x in its))
        print(f"[fix187] 无整改单项标 st=3：{n_st3} 条，涉及 {n_rep3} 份报告")

    # ---- AI 慧检条目（fix252）：从明细缓存（reportDetails.json 的 AI:rid）实时生成，
    #      替代旧版「继承 6 月旧数据」——旧数据无图片、日期停在 6 月，页面永远空。
    #      明细由 fetch_data.collect_report_details / server._ai_report_meta 随管线补抓。
    old = {}
    if os.path.exists(OUT_PATH):
        try:
            old = json.load(open(OUT_PATH, encoding="utf-8"))
        except Exception:
            old = {}
    old_ai_entries = ((old.get("types") or {}).get("AI") or {}).get("entries") or []

    def _ai_img_url(rel):
        s = str(rel or "")
        if s.startswith("http"):
            return s
        return "https://testhyy.oss-cn-shanghai.aliyuncs.com/" + s.lstrip("/")

    ai_entries = []
    skipped_ai_test = 0
    seen_ai_rid = set()
    details_dir_files = {}
    rd_path = os.path.join(BASE, "data", "reportDetails.json")
    try:
        details_dir_files = ((json.load(open(rd_path, encoding="utf-8")) or {}).get("details")) or {}
    except Exception:
        details_dir_files = {}
    for k, v in details_dir_files.items():
        ku = str(k).upper()
        if not (ku.startswith("AI:") and isinstance(v, dict) and v.get("raw")):
            continue
        rid = str(k).split(":", 1)[1]
        if rid in seen_ai_rid:
            continue
        seen_ai_rid.add(rid)
        raw = v["raw"] or {}
        sn = str(raw.get("storeName") or "").strip()
        if not sn or is_test_store(sn):
            skipped_ai_test += len(raw.get("itemList") or [])
            continue
        nl = str(raw.get("orgName") or raw.get("nameLink") or "")
        rg, ps = parse_nl(nl) if nl else ("", "")
        if not rg:
            rg, ps = nl or "", "培训组（直营组）"
        for it in (raw.get("itemList") or []):
            fail = (it.get("result") is not None and int(it.get("result")) == 0) \
                or str(it.get("resultName") or "") == "不合格"
            if not fail:
                continue
            img = [{"u": _ai_img_url(a.get("imageUrl")), "ts": a.get("captureTime") or ""}
                   for a in (it.get("attachmentList") or []) if a.get("imageUrl")]
            ai_entries.append({
                "rid": rid, "sn": sn, "sc": str(raw.get("storeCode") or ""),
                "d": str(raw.get("reportTime") or "")[:10],
                "cat": it.get("itemName") or "", "t": it.get("itemName") or "",
                "desc": it.get("descText") or "",
                "img": img,
                "st": None,  # 整改状态以 rectify 表（typ=AI）为准
                "rg": rg, "ps": ps or "培训组（直营组）",
            })
    # 兜底：明细缓存里没有、旧文件里日期较新的条目保留（避免管线未跑到时 AI 板块突然清空）
    old_kept = 0
    latest_new = max((x["d"] for x in ai_entries), default="")
    for x in old_ai_entries:
        if x.get("rid") in seen_ai_rid:
            continue
        if str(x.get("d") or "") >= latest_new and x.get("d") >= "2026-09-01":
            ai_entries.append(x)
            seen_ai_rid.add(x.get("rid"))
            old_kept += 1
    ai_entries.sort(key=lambda x: (x["d"], x["rid"]))
    print(f"[fix252] AI 慧检条目：明细实时生成 {len(ai_entries) - old_kept} 条 + 继承旧 {old_kept} 条"
          f"（测试门店跳过 {skipped_ai_test} 条）")

    # ---- entries ----
    types = {}
    for typ in TYPES:
        ents = []
        for (t, _rid), (meta, items) in reports.items():
            if t != typ:
                continue
            for it in items:
                ents.append({
                    "rid": meta["rid"], "sn": meta["sn"], "sc": meta["sc"],
                    "d": meta["d"], "cat": it["cat"], "t": it["t"],
                    "desc": it["desc"], "img": it["img"],
                    "st": it.get("st"),  # fix186：整改状态随条目透出（0未整改/1已整改/2待审核）
                    "rg": meta["rg"], "ps": meta["ps"],
                })
        ents.sort(key=lambda x: (x["d"], x["rid"]))
        types[typ] = {"entries": ents}
    types["AI"] = {"entries": ai_entries}

    # ---- rectify：每份报告一行 {typ,rid,sn,rg,ps,d,total,done,open,rev} ----
    # fix249：以平台整改单为准反向补齐。
    #   根因（正佳 10/12 实锤）：明细在报告当天抓取，那时报告还「未点评」(notcategoryList 空)，
    #   次日督导点评并生成整改单后明细不回补重抓 → items 永远为空 → 原逻辑 continue，
    #   看板「应整改单数」显示 0，而平台其实有单且已闭环。
    #   规则：平台有单的 rid 一律按平台整改项生成行（total=条数，done/open/rev 取
    #   ifCorrected 实时状态）；平台无单 / 接口失败则完整回退本地明细旧逻辑（含 fix187
    #   无单项剔除）。另对「平台有单但本地根本没有明细文件」的报告补一行，保证一份不漏。
    rectify = []
    n_from_order = 0   # 按平台整改单生成的行
    n_order_only = 0   # 本地无明细文件、纯靠平台补齐的行
    seen_rids = set()
    order_used = set()
    for (t, _rid), (meta, items) in sorted(reports.items(), key=lambda kv: (kv[1][0]["d"], kv[0][0])):
        rid = meta["rid"]
        seen_rids.add(rid)
        if order_ok and rid in orders and rid not in order_used:
            order_used.add(rid)
            total_n, done_n, open_n, rev_n = order_status_counts(orders[rid])
            if total_n <= 0:
                continue
            rectify.append({
                "typ": t, "rid": rid, "sn": meta["sn"],
                "rg": meta["rg"], "ps": meta["ps"], "d": meta["d"],
                "total": total_n, "done": done_n, "open": open_n, "rev": rev_n,
            })
            n_from_order += 1
            continue
        if not items:
            continue
        n3 = sum(1 for it in items if it.get("st") == 3)  # fix187：无整改单项不计入应整改/待整改
        total_n = len(items) - n3
        if total_n <= 0:
            continue  # 整份报告无整改单，整改追踪不显示该行
        rectify.append({
            "typ": t, "rid": rid, "sn": meta["sn"],
            "rg": meta["rg"], "ps": meta["ps"], "d": meta["d"],
            "total": total_n,
            "done": sum(1 for it in items if it["corrected"]),
            "open": sum(1 for it in items if it.get("st") == 0),  # fix186：待整改数
            "rev": sum(1 for it in items if it.get("st") == 2),   # fix186：待审核数（门店已提交待督导审核，与待整改同计未完成）
        })
    # fix249 ②：平台有整改单但本地完全没有明细文件的报告（明细管线没抓到），
    # 用整改单字段 + raw 月度汇总反查报告日构造 meta，同样生成一行。
    if order_ok:
        for rid, its in orders.items():
            if rid in seen_rids or not its:
                continue
            m = meta_from_order(rid, its[0])
            if not m["sn"]:
                continue
            total_n, done_n, open_n, rev_n = order_status_counts(its)
            rectify.append({
                "typ": m["typ"], "rid": rid, "sn": m["sn"],
                "rg": m["rg"], "ps": m["ps"], "d": m["d"],
                "total": total_n, "done": done_n, "open": open_n, "rev": rev_n,
            })
            n_from_order += 1
            n_order_only += 1
    # fix249：日期兜底——个别明细缺报告日时先用 raw 月度汇总反查，再退回整改单创建日。
    # 空 d 会被前端 __rectByTypeMap 计入所有月份区间，必须杜绝。
    n_dfix = 0
    for r0 in rectify:
        if not (r0.get("d") or "")[:10]:
            rid0 = str(r0["rid"])
            its0 = orders.get(rid0) or []
            r0["d"] = RAW_D_MAP.get(rid0) or (to_date(its0[0].get("createTime")) if its0 else "")
            if r0["d"]:
                n_dfix += 1
    if n_dfix:
        print(f"[fix249] 报告日兜底补齐 {n_dfix} 行")
    rectify.sort(key=lambda r: (r["d"], r["typ"], r["rid"]))

    # ---- cgCompare：同店相邻两次常规巡检对比 ----
    # fix205：自检报告不入对比链（①手动标记 ②直营自检表模板）——对比只反映真实巡检变化
    # fix207：每店只输出最新一次配对（lst[-2]→lst[-1]），并按本次日期倒序——
    #   此前输出全部历史相邻配对且按旧→新排序，最新巡检的对比卡被压在旧卡后面，
    #   被误读为「对比没更新」（9/24 用户反馈 9/22 五家直营店复巡看不到变化）
    sc_marks = load_selfcheck_marks()
    cg = []
    n_sc_skip = 0
    for (t, _rid), (meta, items) in reports.items():
        if t != "CG" or not meta["d"]:
            continue
        if ("rid:" + meta["rid"]) in sc_marks or meta.get("tid") == SELF_CHECK_TPL_ID:
            n_sc_skip += 1
            continue
        cg.append((meta, {it["t"]: it for it in items}))
    if n_sc_skip:
        print(f"[fix205] cgCompare 自检剔除：{n_sc_skip} 份自检报告不入对比链")
    by_store = {}
    for meta, itemmap in cg:
        by_store.setdefault(meta["sn"], []).append((meta, itemmap))
    cg_compare = []
    for sn, lst in by_store.items():
        if len(lst) < 2:
            continue
        lst.sort(key=lambda x: x[0]["d"])
        # fix207：只取最新一次配对；rep30 的 30 天复发回看仍用完整 lst（不含自检）
        for prev, cur in [(lst[-2], lst[-1])]:
            pm, pmap = prev
            cm, cmap = cur
            pu, cu = len(pmap), len(cmap)
            if pu == 0 and cu == 0:
                continue
            repeated, regressed, improved = [], [], []
            for title, it in cmap.items():
                photos = it["img"]
                if title in pmap:
                    repeated.append({"t": title, "desc": it["desc"], "photos": photos, "rep30": False})
                else:
                    regressed.append({"t": title, "desc": it["desc"], "photos": photos})
            for title, it in pmap.items():
                if title not in cmap:
                    improved.append({"t": title, "pdesc": it["desc"]})
            # rep30：本次往前30天内（不含对比的上一份），该问题是否还出现在其他报告
            try:
                cd_dt = datetime.strptime(cm["d"], "%Y-%m-%d")
            except Exception:
                cd_dt = None
            if cd_dt is not None and repeated:
                lo = (cd_dt - timedelta(days=30)).strftime("%Y-%m-%d")
                hi = (cd_dt - timedelta(days=1)).strftime("%Y-%m-%d")
                others = [x for x in lst if x is not prev and x is not cur and lo <= x[0]["d"] <= hi]
                other_titles = set()
                for _m, im in others:
                    other_titles |= set(im.keys())
                for r0 in repeated:
                    r0["rep30"] = r0["t"] in other_titles
            delta = cu - pu
            verdict = "差了" if delta > 0 else ("好了" if delta < 0 else "持平")
            cg_compare.append({
                "sn": sn, "rg": cm["rg"] or pm["rg"], "ps": cm["ps"] or pm["ps"],
                "pd": pm["d"], "cd": cm["d"], "pu": pu, "cu": cu,
                "delta": delta, "verdict": verdict,
                "repeated": repeated, "regressed": regressed, "improved": improved,
            })
    # fix207：按本次日期倒序（最新巡检的对比排最前），同日按店名升序
    cg_compare.sort(key=lambda x: x["sn"])
    cg_compare.sort(key=lambda x: x["cd"], reverse=True)

    # fix269：已关店全链路剔除——entries / rectify / cgCompare 里凡是关店门店的行一律不输出
    def _not_closed(row):
        return not any(c in str(row.get("sn") or "") for c in CLOSED_STORES)
    for _typ in types:
        types[_typ]["entries"] = [e for e in types[_typ]["entries"] if _not_closed(e)]
    rectify = [r for r in rectify if _not_closed(r)]
    cg_compare = [c for c in cg_compare if _not_closed(c)]

    out = {
        "success": True,
        "generatedAt": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "note": "问题高发v2：按报告类型分组的逐条不合格项；时间区间由前端过滤",
        "skippedAiTest": skipped_ai_test,
        "types": types,
        "cgCompare": cg_compare,
        "rectify": rectify,
    }
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)

    # ---- 校验输出 ----
    print(f"生成 {os.path.relpath(OUT_PATH, BASE)}  generatedAt={out['generatedAt']}")
    for typ in ("CG", "ZJ", "SP", "AI"):
        ents = types[typ]["entries"]
        ds = [e["d"] for e in ents if e["d"]]
        sep_cg = sum(1 for e in ents if e["d"] >= "2026-09-01") if typ == "CG" else None
        extra = f"  9月条目={sep_cg}" if sep_cg is not None else ""
        print(f"  {typ}: {len(ents)} 条  {min(ds) if ds else '-'} ~ {max(ds) if ds else '-'}{extra}")
    print(f"  rectify: {len(rectify)} 行（其中 9 月 {sum(1 for r in rectify if r['d']>='2026-09-01')} 行；无整改单剔除 {n_st3 if order_ok else 0} 条/{'已' if order_ok else '未'}判定）")
    print(f"  [fix249] 平台整改单生成 {n_from_order} 行（其中本地无明细文件补齐 {n_order_only} 行）；"
          f"平台有单报告 {len(orders) if order_ok else 0} 份；本地明细回退 {len(rectify) - n_from_order} 行")
    print(f"  cgCompare: {len(cg_compare)} 行（fix207 每店仅最新一次配对；本次巡检在 9 月的 {sum(1 for r in cg_compare if r['cd']>='2026-09-01')} 行）")


if __name__ == "__main__":
    main()
