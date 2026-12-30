/* ============================================================================
   按任意日期区间实时聚合
   ----------------------------------------------------------------------------
   数据来源：data/raw/YYYY-MM.json（由 scripts/collect_raw.py 按月采集）
   产出    ：与 data/data.json 完全同构的对象，可直接喂给现有 render 函数

   【精度说明 —— 重要，页面会如实标注】
   · 报告级指标（分数 / 报告份数 / 合格状态 / 完成次数 / 日期）
        → 来自逐条报告明细，按天精确，任意区间都准
   · 区间聚合指标（不合格项数 / 问题类别统计 / 整改进度）
        → 慧运营接口只能按区间返回汇总值、无法再按天拆分，因此按「月」采集。
          所选区间若未完整覆盖某个月，该月这部分会整体计入，结果略偏高。
   ============================================================================ */

// 数据相对路径：自动适配两种部署结构。
//  1) GitHub Pages 部署（v2/ 子目录 + 仓库根 data/）：页面在 .../v2/ → 需要 ../data/raw
//  2) 国内镜像/扁平部署（index.html 在根 + data/ 在根子目录）：需要 data/raw
// 用 script 自身 URL 推断：v2 部署时 aggregate.js 在 .../v2/aggregate.js，其父级是 v2/；
// 因此以 `aggregate.js` 的 URL 路径作为基准来拼 RAW_BASE。
const AGG_SELF = (document.currentScript && document.currentScript.src) || '';
// 取 .../<dir>/aggregate.js 的 <dir>，若不在 v2/ 子目录则视为扁平部署
const IS_V2_DEPLOY = /\/v2\/aggregate\.js(\?|$)/.test(AGG_SELF) || /\/v2\/?$/.test(location.pathname);
const RAW_BASE = IS_V2_DEPLOY ? '../data/raw' : 'data/raw';
const DATA_JSON_FOR_BASELINE = IS_V2_DEPLOY ? '../data/data.json' : 'data/data.json';
// fix109p：AI 报告列表（带 reportDate），用于把 AI baseline 的报告按真实日期归入所选区间
const AI_REPORTS_JSON = IS_V2_DEPLOY ? '../data/aiReports.json' : 'data/aiReports.json';

let __aiReportsIdxCache = null;
async function loadAiReportsIndex() {
  if (__aiReportsIdxCache) return __aiReportsIdxCache;
  try {
    const r = await fetch(AI_REPORTS_JSON + '?v=' + Date.now(), { cache: 'no-store' });
    const j = r.ok ? await r.json() : {};
    const byId = {}; const byStore = {};
    (j.reports || []).forEach(x => {
      if (!x || !x.reportId) return;
      byId[String(x.reportId)] = x;
      const sc = String(x.storeCode || '');
      if (sc) (byStore[sc] || (byStore[sc] = [])).push(x);
    });
    __aiReportsIdxCache = { byId, byStore };
  } catch (e) { __aiReportsIdxCache = { byId: {}, byStore: {} }; }
  return __aiReportsIdxCache;
}

/* ============================================================================
   fix195：常规巡检（QSC）「自检」标记 —— 门店日常自检行为的报告不计入 QSC 计分统计
   ----------------------------------------------------------------------------
   · 标记真源 = data/selfCheckMarks.json（key=888 页面勾选后由维护侧合入上线）
   · 标记键：有报告编号用 `rid:<reportId>`；无编号回退 `k:<门店>|<日期>|<分数>`
   · 只影响常规巡检 QSC（CG）计分口径：分数 / 报告数 / 合格数 / 检查项数 / 最新代表报告；
     报告明细弹窗仍完整展示（带「自检」标记）；ZJ/SP/AI 板块不受影响
   ============================================================================ */
function scMarkKey(rep, sn) {
  if (rep && rep.rid) return 'rid:' + rep.rid;
  return 'k:' + (sn || (rep && rep.sn) || '') + '|' + ((rep && rep.d) || '') + '|' + ((rep && rep.s != null) ? rep.s : '');
}
/* fix203：平台模板自动判定——「QSC常规巡检（直营自检表）」= 门店日常自检行为，
   与 888 手动勾选同效：剔除 QSC 计分统计（分数/报告数/合格数/检查项数/最新代表报告）。
   判定键 = 报告 templateId（月度 raw 的 rep.tid；月度列表接口不带模板名，只有 tid）。
   2026-09-23 实抓核对：广州佳润/广州海珠同创/中山康华 3 份报告 tid=10000001677588，
   详情接口 templateName=「QSC常规巡检（直营自检表）」；直营组正式表 tid=10000000079361、
   标准 QSC 表 tid=10000000080226 不受影响。平台以后新建自检表模板时在此追加 tid。 */
const SC_AUTO_TPL_IDS = ['10000001677588'];
function isSelfCheckTplAuto(rep) {
  return !!(rep && rep.tid != null && SC_AUTO_TPL_IDS.indexOf(String(rep.tid)) >= 0);
}
function isSelfCheckMarked(rep, sn) {
  try {
    // fix203：模板自动判定优先——不受手动标记影响（888 勾选框对该类报告禁用）
    if (isSelfCheckTplAuto(rep)) return true;
    // fix250：直营店 CG 报告非稽核三人组提交 = 门店自检（selfCheckAuto.json，管线扫明细生成）
    try {
      if (rep && rep.rid && window.__SELF_CHECK_AUTO_RIDS__ && window.__SELF_CHECK_AUTO_RIDS__.has(String(rep.rid))) return true;
    } catch (e2) {}
    const m = (typeof window !== 'undefined' && window.__SELF_CHECK_MARKS__) || {};
    return !!m[scMarkKey(rep, sn)];
  } catch (e) { return false; }
}

// 与 scripts/hhy_config.py 的 POSITION_LABELS 保持一致
const RAW_POSITION_LABELS = {
  '培训组': '培训组（直营组）',
  '新店运营组': '新店运营组',
  '加盟营运组': '加盟营运组',
  '新店筹建组': '新店筹建组',  // fix21+：慧运营 REAL 组织名（user 截图里就是这个）
  '新店筹备组': '新店筹建组',  // 兼容历史键名（fix18 早期搜过这个名）
  '苍井食堂': '苍井食堂',      // 2026-12-30：第 5 组（总经办/加盟服务部/苍井食堂），用户要求全板块接入
};

let rawIndexCache = null;
const rawMonthCache = {};   // 'YYYY-MM' -> payload

/* ---------------- 基础工具 ---------------- */
function rawSafeInt(v, d = 0) {
  if (v === null || v === undefined || v === '') return d;
  const n = Number(v);
  return isNaN(n) ? d : Math.round(n);
}
function rawSafeFloat(v, d = null) {
  if (v === null || v === undefined || v === '') return d;
  const n = Number(v);
  return isNaN(n) ? d : n;
}
function rawRate(num, den) {
  if (!den) return 0;
  return Math.round((num / den) * 1000) / 10;
}
// fix235+fix262：合格率门店级口径 = 合格店数 ÷ 已巡检店数（达标线：加盟营运 85 分，其余 90 分，与后端一致）
function storePassRate(stores, posLabel) {
  const line = (posLabel || '').indexOf('加盟') >= 0 ? 80 : 90;
  const list = stores || [];
  if (!list.length) return 0;
  const ok = list.filter(s => rawSafeFloat(s.score, 0) >= line).length;
  return Math.round((ok / list.length) * 1000) / 10;
}
// fix265：已关店名单——不参与任何统计（正佳广场店已关店，用户 12/11 确认）
const CLOSED_STORES = ['广州天河正佳广场店'];
function rawIsTestStore(name) {
  if (!name) return false;
  const s = String(name);
  if (CLOSED_STORES.indexOf(s.trim()) >= 0) return true;
  return s.indexOf('测试') >= 0 || s.indexOf('删除') >= 0;
}
// 镜像 server.py 的 match_region：从右往左找组织树里真实存在的区域名
/* fix108：慧运营 report/list 账号级全组织可见，培训组桶(8/9月)混入全部 403 家门店。
   按 nl 组织路径判断是否属于本组；orgName 即 nl 中的组织段（培训组/新店运营组/加盟营运组/新店筹建组） */
function rawInOrgNl(nl, orgName){
  return !nl || String(nl).indexOf(orgName) >= 0;
}
function rawMatchRegion(nameLink, regionNames) {
  if (!nameLink) return '未分配区域';
  const parts = String(nameLink).split('/').map(p => p.trim()).filter(Boolean);
  if (!parts.length) return '未分配区域';
  if (regionNames && regionNames.size) {
    for (let i = parts.length - 1; i >= 0; i--) {
      if (regionNames.has(parts[i])) return parts[i];
    }
  }
  return parts[parts.length - 1];
}
function monthKey(dateStr) { return String(dateStr || '').slice(0, 7); }

/* fix97：leaves 为空的月份（如 2026-07 培训组/加盟营运组）区域聚合会整体跳过 →
   区域汇总「无数据」。兜底：从该岗位区间内门店的组织路径末段反推区域叶子
   （门店数未知记 0，之后由 tryAggregateRange 用 data.json 基线还原）。 */
function synthLeavesIfEmpty(posLabel, leaves, storeBuckets) {
  if ((leaves || []).length) return leaves;
  const seen = new Set();
  const synth = [];
  for (const [key, b] of Object.entries(storeBuckets || {})) {
    if (posLabel && key.split('||')[0] !== posLabel) continue;
    const rname = rawMatchRegion((b && b.orgPath) || '', new Set());
    if (rname && rname !== '未分配区域' && !seen.has(rname)) {
      seen.add(rname);
      synth.push({ organizeName: rname, currentStoreCount: 0 });
    }
  }
  return synth.length ? synth : leaves;
}

/* fix74：跨 raw 月份构建 storeCode → {position, region, orgPath} 反查表
   给 AI 慧检聚合用：每条 AI store 拿到（岗位、区域），无对应则丢弃。
   区域：用 raw 月份的 leaves 的 organizeName 反查 orgPath 末段；
        若没有叶子（极端情况）退到 orgPath 末段。 */
function buildRawStoreMap(loaded, baselineStoreMap) {
  const map = {};
  for (const month of loaded) {
    const payload = rawMonthCache[month];
    if (!payload) continue;
    for (const [orgName, pdata] of Object.entries(payload.positions || {})) {
      const posLabel = RAW_POSITION_LABELS[orgName] || orgName;
      const leaves = pdata.leaves || [];
      const regionNames = new Set(leaves.map(l => l.organizeName));
      const seen = new Set();
      for (const arr of [pdata.cg || [], pdata.zj || [], pdata.sp || []]) {
        for (const r of arr) {
          if (!rawInOrgNl(r.nl, orgName)) continue; // fix108
          const sc = String(r.sc || '');
          if (!sc || seen.has(sc)) continue;
          seen.add(sc);
          if (map[sc] && map[sc].orgPath) continue;   // 已存在且有完整 orgPath
          map[sc] = {
            position: posLabel,
            region: rawMatchRegion(r.nl, regionNames),
            orgPath: r.nl || '',
          };
        }
      }
    }
  }
  return map;
}
/* fix37：根据"报表刷新于"时间计算区间内每天的应完成份数。
   业务规则（用户 2026-09-02 截图确认）：
   · 一家门店每天应完成 2 份：开店自检（14:00 前完成）+ 打烊自检（20:00 开始）
   ·"报表刷新于"是数据采集的最远时间点（由 raw/index.json.generatedAt 给出）
   · 对区间内每一天：
     ‒ 该天 < 报表刷新日 → 当天 2 份（完整天）
     ‒ 该天 == 报表刷新日 → 按报表刷新小时分档：14:00 前 0 份 / 14~20 点 1 份 / ≥ 20 点 2 份
     ‒ 该天 > 报表刷新日 → 0 份（数据尚未采集，计入应完成会高估分母）
   返回值：单店在 [startDateStr, endDateStr] 区间内的应完成总份数 */
function dailyExpected(generatedAtUtc, startDateStr, endDateStr) {
  if (!startDateStr || !endDateStr) return 0;
  if (!generatedAtUtc) {
    // 没拿到刷新时间，回退旧口径（区间总天 × 2）
    const days = Math.max(1, Math.round((new Date(endDateStr) - new Date(startDateStr)) / 86400000) + 1);
    return days * 2;
  }
  // raw/index.json 的 generatedAt 是 UTC 字符串（如 "2026-09-02 07:43:23"），对应北京时间
  const utc = new Date(generatedAtUtc.replace(' ', 'T') + 'Z');
  if (isNaN(utc.getTime())) {
    const days = Math.max(1, Math.round((new Date(endDateStr) - new Date(startDateStr)) / 86400000) + 1);
    return days * 2;
  }
  const bj = new Date(utc.getTime() + 8 * 3600 * 1000);
  const dataDate = bj.toISOString().slice(0, 10);
  const dataHour = bj.getUTCHours(); // 整体 +8 后 bj 的 UTC 字段就是北京时间
  // 遍历区间每一天
  let total = 0;
  const start = new Date(startDateStr + 'T00:00:00Z').getTime();
  const end = new Date(endDateStr + 'T00:00:00Z').getTime();
  for (let t = start; t <= end; t += 86400000) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (d < dataDate) {
      total += 2;             // 报表刷新之前的天 = 完整天
    } else if (d === dataDate) {
      if (dataHour < 14) total += 0;
      else if (dataHour < 20) total += 1;
      else total += 2;
    } else {
      // d > dataDate：报表还没采到，不计入应完成（否则完成率会被低估）
      // 这里 continue = 0 份
    }
  }
  return total;
}

/* fix237：开店/打烊拆分版应完成——每天各 1 份（开店 14:00 前、打烊 20:00 起）。
   报表刷新日分档：<14 点两类都没采到 0/0；14~20 点开店份可采到 1/0；≥20 点 1/1。
   返回 {kd, dy}：单店区间内开店/打烊各自应完成份数 */
function dailyExpectedSplit(generatedAtUtc, startDateStr, endDateStr) {
  const res = { kd: 0, dy: 0 };
  if (!startDateStr || !endDateStr) return res;
  const days = Math.max(1, Math.round((new Date(endDateStr) - new Date(startDateStr)) / 86400000) + 1);
  if (!generatedAtUtc) { res.kd = days; res.dy = days; return res; }
  const utc = new Date(generatedAtUtc.replace(' ', 'T') + 'Z');
  if (isNaN(utc.getTime())) { res.kd = days; res.dy = days; return res; }
  const bj = new Date(utc.getTime() + 8 * 3600 * 1000);
  const dataDate = bj.toISOString().slice(0, 10);
  const dataHour = bj.getUTCHours();
  const start = new Date(startDateStr + 'T00:00:00Z').getTime();
  const end = new Date(endDateStr + 'T00:00:00Z').getTime();
  for (let t = start; t <= end; t += 86400000) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (d < dataDate) { res.kd++; res.dy++; }
    else if (d === dataDate) {
      if (dataHour >= 14) res.kd++;
      if (dataHour >= 20) res.dy++;
    }
  }
  return res;
}

/* fix263：周检应完成周数——周检每周 1 份（"一周内完成"），区间内经过的周数（不足一周按 1 周算）。
   例：区间 12/01~12/11 = 11 天 → 2 周；整月 31 天 → 5 周。无需按刷新小时分档（周内任意时间完成均算） */
function weeklyExpectedCount(startDateStr, endDateStr) {
  if (!startDateStr || !endDateStr) return 1;
  const days = Math.max(1, Math.round((new Date(endDateStr) - new Date(startDateStr)) / 86400000) + 1);
  return Math.max(1, Math.ceil(days / 7));
}

/* ---------------- 月份文件加载 ---------------- */
async function loadRawIndex() {
  if (rawIndexCache) return rawIndexCache;
  try {
    const resp = await fetch(`${RAW_BASE}/index.json`, { cache: 'no-store' });
    if (!resp.ok) { rawIndexCache = {}; return rawIndexCache; }
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('json')) { rawIndexCache = {}; return rawIndexCache; }
    rawIndexCache = await resp.json();
    return rawIndexCache;
  } catch (e) {
    rawIndexCache = {};
    return rawIndexCache;
  }
}

/* fix10：从 data.json 拿组织树门店基线（7/46/341），与 raw.positions.leaves 是否齐全无关。
   raw 月份文件里很多岗位的 leaves 是空的（按报告范围裁剪），用它会算出 0；
   只有 data.json 是组织树实时全量。失败退到 leaves 累加（二级兜底）。 */
let baselineCache = null;
async function loadBaselineStoreCounts() {
  if (baselineCache) return baselineCache;
  try {
    const resp = await fetch(DATA_JSON_FOR_BASELINE, { cache: 'no-store' });
    if (resp.ok) {
      const j = await resp.json();
      const map = {};
      for (const p of (j.data && j.data.positions) || []) {
        if (p && p.position != null) map[p.position] = p.storeCount;
      }
      baselineCache = map;
      return map;
    }
  } catch (e) { /* 网络失败走下面兜底 */ }
  baselineCache = {};
  return baselineCache;
}

/* fix54：自定义区间视图下，AI 慧检为企业级报告（ent=cjss），不属于分岗位 raw 采集模型，
   无法按所选日期精确拆分。这里直接复用 baseline data.json 里的最新全量 aiInspection 兜底，
   并打 _rangeNote 标记，让页面如实提示「该板块显示最新全量、未做区间拆分」。
   若云端尚未跑出 aiInspection，则回落为空结构（AI 板块显示「无数据」，不崩）。 */
let baselineAiCache = null;
async function loadBaselineAiInspection() {
  if (baselineAiCache !== null) return baselineAiCache;
  try {
    const resp = await fetch(DATA_JSON_FOR_BASELINE, { cache: 'no-store' });
    if (resp.ok) {
      const j = await resp.json();
      const ai = (j.data && j.data.aiInspection) || null;
      baselineAiCache = ai && Array.isArray(ai.regions) ? ai : null;
      return baselineAiCache;
    }
  } catch (e) { /* 网络失败走回落 */ }
  baselineAiCache = null;
  return null;
}

async function loadRawMonth(month) {
  if (rawMonthCache[month]) return rawMonthCache[month];
  try {
    const resp = await fetch(`${RAW_BASE}/${month}.json`, { cache: 'no-store' });
    if (!resp.ok) return null;
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('json')) return null;
    rawMonthCache[month] = await resp.json();
    // fix177：应用特殊报告人工修正分（同创店 7/23 报告 61→87，定义见 app.js REPORT_SCORE_OVERRIDES），
    // 使区间聚合（门店均分/latestScore/b.reports 报告行）与详情页口径一致。
    if (typeof _applyReportScoreOverrides === 'function') _applyReportScoreOverrides(rawMonthCache[month]);
    // fix202：平台 9/21 撤销「新店运营组」后，原新店报告散落在加盟营运组/培训组数组里
    // （开业督导组报告 nl 不含任何岗位名，任何桶都进不去）。加载层重建虚拟桶：
    // 按 nl 区域段把报告搬回「新店运营组」（rid 去重），下游三个聚合函数零改动自动生效。
    if (typeof xyReshufflePayload === 'function') xyReshufflePayload(rawMonthCache[month]);
    return rawMonthCache[month];
  } catch (e) {
    return null;
  }
}

function monthsInRange(start, end) {
  const out = [];
  if (!start || !end) return out;
  let [y, m] = start.slice(0, 7).split('-').map(Number);
  const [ey, em] = end.slice(0, 7).split('-').map(Number);
  while (y < ey || (y === ey && m <= em)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return out;
}

async function ensureRawMonths(months) {
  await loadRawIndex();
  await Promise.all(months.map(m => loadRawMonth(m).catch(() => null)));
  return months.filter(m => rawMonthCache[m]);
}

/* ---------------- 筛选 ---------------- */
function filterByDate(rows, start, end) {
  return (rows || []).filter(r => r.d && r.d >= start && r.d <= end);
}

/* ============================================================================
   常规巡检（QSC）
   ============================================================================ */
function aggregateRegular(months, start, end, baselineStoreMap) {
  // —— 跨月共享的累加器（必须在月份循环之外，否则同一家店会在各月各建一条）——
  // key 统一用  "岗位||门店名"，避免不同岗位的同名门店互相覆盖
  const storeBuckets = {};   // 报告级明细（按天精确）
  const siMap = {};          // 月度聚合：门店不合格项数（跨月累加）
  const rectMap = {};        // 月度聚合：门店整改进度（跨月累加）
  const leafMap = {};        // 岗位 -> 组织树叶子（后出现的月份覆盖前面的，即取最新）
  const categoryAgg = {};    // 问题类别（跨月累加）
  const tplItemCount = {};
  const monthScope = [];

  // 先把已知岗位全部占位，避免某些月份 API 没返回 leaves 时岗位被悄悄丢掉
  for (const posLabel of Object.values(RAW_POSITION_LABELS)) {
    leafMap[posLabel] = [];
  }

  for (const month of months) {
    const payload = rawMonthCache[month];
    if (!payload) continue;
    Object.assign(tplItemCount, payload.tplItemCount || {});
    const fully = start <= payload.start && end >= payload.end;
    monthScope.push({ month, fully, start: payload.start, end: payload.end });

    for (const [orgName, pdata] of Object.entries(payload.positions || {})) {
      const posLabel = RAW_POSITION_LABELS[orgName] || orgName;
      if (!leafMap[posLabel]) leafMap[posLabel] = [];
      if ((pdata.leaves || []).length) leafMap[posLabel] = pdata.leaves;

      // fix108：按 nl 组织路径过滤（培训组桶 8/9 月混入全部 403 家），rectification 无 nl 用本组门店名匹配
      const orgStoreNames = new Set();
      for (const r of (pdata.storeInspection || [])) {
        if (!rawInOrgNl(r.nl, orgName)) continue;
        if (r.sn) orgStoreNames.add(r.sn);
      }

      for (const r of (pdata.storeInspection || [])) {
        if (!rawInOrgNl(r.nl, orgName)) continue;
        const key = posLabel + '||' + r.sn;
        if (!r.sn) continue;
        const b = siMap[key] || (siMap[key] = { sum: 0, s: null, st: '', pass: null });
        b.sum += rawSafeInt(r.sum);
        if (r.s != null) b.s = r.s;
        if (r.st) b.st = r.st;
        if (r.pass != null) b.pass = r.pass;
      }
      for (const r of (pdata.rectification || [])) {
        const key = posLabel + '||' + r.sn;
        if (!r.sn) continue;
        if (orgStoreNames.size && !orgStoreNames.has(r.sn)) continue; // fix108
        const b = rectMap[key] || (rectMap[key] = { sum: 0, yzg: 0, dzg: 0, dsh: 0, yqzs: 0 });
        b.sum += rawSafeInt(r.sum);
        b.yzg += rawSafeInt(r.yzg);
        b.dzg += rawSafeInt(r.dzg);
        b.dsh += rawSafeInt(r.dsh);
        b.yqzs += rawSafeInt(r.yqzs);
      }
      for (const c of (pdata.categoryUnq || [])) {
        if (!c.cat) continue;
        const b = categoryAgg[c.cat] || (categoryAgg[c.cat] = { bj: 0, bh: 0 });
        b.bj += rawSafeInt(c.bj);
        b.bh += rawSafeInt(c.bh);
      }

      // 报告明细：按日期精确筛选
      const cg = filterByDate(pdata.cg || [], start, end);
      for (const rep of cg) {
        const sname = (rep.sn || '').trim();
        if (!sname || rawIsTestStore(sname)) continue;
        if (!rawInOrgNl(rep.nl, orgName)) continue; // fix108
        // fix195：被标记「自检」的报告 = 门店日常自检行为，不计入 QSC 计分统计
        // （分数/报告数/合格数/检查项数/最新代表报告全部剔除），明细弹窗仍展示并带「自检」标记
        const scMarked = isSelfCheckMarked(rep, sname);
        const key = posLabel + '||' + sname;
        const b = storeBuckets[key] || (storeBuckets[key] = {
          position: posLabel, storeName: sname, storeCode: rep.sc, orgPath: rep.nl,
          latestScore: null, latestDate: '', scoreSum: 0, scoreCount: 0,
          reportCount: 0, tplCounts: {}, reportId: '', signId: '',
          isPass: null, storeStatus: '', reports: [], passCount: 0,
        });
        const sc = rawSafeFloat(rep.s, null);
        if (!scMarked) {
          b.reportCount++;
          if (rep.tid) b.tplCounts[rep.tid] = (b.tplCounts[rep.tid] || 0) + 1;
          if (sc != null) { b.scoreSum += sc; b.scoreCount++; if (sc >= 90) b.passCount++; }
        }
        // fix203：mkAuto=模板自动判定（直营自检表），弹窗勾选框禁用；mk=1 含手动+自动两类
        b.reports.push({ rid: rep.rid || '', sid: rep.sid || '', d: rep.d || '', s: sc, pass: rep.pass, tn: rep.tn || '', mk: scMarked ? 1 : 0, mkAuto: scMarked && isSelfCheckTplAuto(rep) ? 1 : 0, mkKey: scMarkKey(rep, sname) });
        if (!scMarked && rep.d >= b.latestDate) {
          b.latestDate = rep.d;
          b.latestScore = sc;
          b.reportId = rep.rid; b.signId = rep.sid;
          b.isPass = rep.pass; b.storeStatus = rep.st;
        }
      }
    }
  }

  // —— 汇总阶段：按岗位逐个组装，跨月数据此时已全部累加完毕 ——
  const allStores = [];
  const regionMap = {};
  const positionSummaries = [];
  let totalStoreCount = 0;

  for (const [posLabel, rawLeaves] of Object.entries(leafMap)) {
    // fix97：leaves 空的月份兜底反推区域叶子（见 synthLeavesIfEmpty 注释）
    const leaves = synthLeavesIfEmpty(posLabel, rawLeaves, storeBuckets);
    const regionNames = new Set(leaves.map(l => l.organizeName));
    const regionStores = {};

    for (const [key, b] of Object.entries(storeBuckets)) {
      if (key.split('||')[0] !== posLabel) continue;
      // fix251：区间内全部报告都是自检 → 该店不算 QSC（已巡检/分数/合格率/区域清单全剔除）。
      // 否则分数会回退到平台汇总接口 sup.s（含自检分），把自检泄漏进首页卡片与排名。
      if (b.reportCount === 0 && (b.reports || []).length > 0) continue;
      const sname = b.storeName;
      const region = rawMatchRegion(b.orgPath, regionNames);
      const sup = siMap[key] || {};
      const rect = rectMap[key];
      // 分数口径与后端一致：优先最新一份报告分数，回退区间平均，再回退汇总接口
      // fix109i：得分 = 区间内全部报告的平均分（5 份就是 5 份平均）；无明细时回退汇总接口/最新一份
      let score = (b.scoreCount > 0) ? Math.round((b.scoreSum / b.scoreCount) * 100) / 100
                : (sup.s != null) ? rawSafeFloat(sup.s, 0)
                : (rawSafeFloat(b.latestScore, 0) || 0);

      let inspectedItems = 0;
      for (const [tid, n] of Object.entries(b.tplCounts)) {
        inspectedItems += n * rawSafeInt(tplItemCount[tid]);
      }
      if (inspectedItems === 0) inspectedItems = b.reportCount;
      const unqItems = rawSafeInt(sup.sum);
      const normalItems = Math.max(0, inspectedItems - unqItems);

      // fix192：严格归属——unq2 就绪后 QSC 板块只认 CG 数据（该店无记录=0，不回退混合口径，
      //   否则自检/视频的整改单会漏进来）；unq2 未就绪（bucket=null）时回退混合口径
      const rtCgBucket = rectTypBucket('CG');
      const rtCg = rtCgBucket ? (rtCgBucket[b.storeName] || { total: 0, done: 0, open: 0, rev: 0 }) : null;
      const rec = {
        position: posLabel,
        region,
        storeCode: b.storeCode,
        storeName: sname,
        orgPath: b.orgPath,
        score,
        reportCount: b.reportCount,
        sumCount: inspectedItems,
        normalCount: normalItems,
        unqualifiedItems: unqItems,
        // fix60/fix62：「应整改单数」= 累计口径（已整改 yzg + 待整改 dzg + 待审核 dsh）
        //   不会因为已整改完成而归零；与慧运营「层级检核-整改单-门店整改汇总」一致。
        //   口径统一：needRectify = 未完成（dzg + dsh）；rectifyTotal = 累计（yzg + dzg + dsh）
        //   app.js 里 rectTotal = needRectify + rectified = 累计，故 needRectify 保持"未完成"语义。
        //   fix192：unq2 按类型可用时 —— rectified=done、needRectify=total-done、
        //   rectifyTotal=total、pendingAudit=rev（整改项维度，与门店清单弹窗 fix191 同口径）；
        //   expired(逾期) 接口无类型维度，维持混合口径原值。
        needRectify: rtCg ? Math.max(0, rtCg.total - rtCg.done) : (rect ? (rawSafeInt(rect.dzg) + rawSafeInt(rect.dsh)) : 0),
        rectified: rtCg ? rtCg.done : (rect ? rawSafeInt(rect.yzg) : 0),
        expired: rect ? rawSafeInt(rect.yqzs) : 0,
        pendingAudit: rtCg ? rtCg.rev : (rect ? rawSafeInt(rect.dsh) : 0),
        rectifyTotal: rtCg ? rtCg.total : (rect ? (rawSafeInt(rect.yzg) + rawSafeInt(rect.dzg) + rawSafeInt(rect.dsh)) : 0),
        reportId: b.reportId,
        signId: b.signId,
        isPass: sup.pass != null ? sup.pass : b.isPass,
        storeStatus: sup.st || b.storeStatus,
        franchiseeName: '',
        planType: 'CG',
        reportDate: b.latestDate,
        passCount: b.passCount,
        reports: b.reports,
      };
      allStores.push(rec);
      (regionStores[region] = regionStores[region] || []).push(rec);
    }

    // 区域聚合
    // fix236：与后端 fix233 同口径——0 店且名字不以「区域」结尾的叶子是部门（工程/空间设计等），不是区域，跳过
    for (const leaf of leaves) {
      const rname = leaf.organizeName;
      if (!rname) continue;
      const stores = regionStores[rname] || [];
      if (stores.length === 0 && rname.indexOf('区域', rname.length - 2) === -1) continue;
      const scored = stores.filter(s => s.score > 0);
      const avg = scored.length
        ? Math.round((scored.reduce((a, s) => a + s.score, 0) / scored.length) * 100) / 100
        : 0;
      const t = stores.reduce((a, s) => a + rawSafeInt(s.sumCount), 0);
      const n = stores.reduce((a, s) => a + rawSafeInt(s.normalCount), 0);
      const rec = {
        region: rname,
        position: posLabel,
        storeCount: rawSafeInt(leaf.currentStoreCount),
        inspectedCount: stores.length,
        avgScore: avg,
        totalItems: t,
        normalItems: n,
        unqualifiedItems: stores.reduce((a, s) => a + rawSafeInt(s.unqualifiedItems), 0),
        needRectify: stores.reduce((a, s) => a + rawSafeInt(s.needRectify), 0),
        rectified: stores.reduce((a, s) => a + rawSafeInt(s.rectified), 0),
        pendingAudit: stores.reduce((a, s) => a + rawSafeInt(s.pendingAudit), 0),
        expired: stores.reduce((a, s) => a + rawSafeInt(s.expired), 0),
        submitRate: rawRate(stores.length, rawSafeInt(leaf.currentStoreCount)),
        qualifiedRate: storePassRate(stores, posLabel),
        stores,
      };
      if (!regionMap[rname]) regionMap[rname] = { ...rec, stores: [] };
      regionMap[rname].stores.push(...rec.stores);
      // 同区域可能跨岗位出现，重新汇总一次
      const merged = regionMap[rname].stores;
      const mScored = merged.filter(s => s.score > 0);
      const mt = merged.reduce((a, s) => a + rawSafeInt(s.sumCount), 0);
      const mn = merged.reduce((a, s) => a + rawSafeInt(s.normalCount), 0);
      regionMap[rname].inspectedCount = merged.length;
      regionMap[rname].avgScore = mScored.length
        ? Math.round((mScored.reduce((a, s) => a + s.score, 0) / mScored.length) * 100) / 100 : 0;
      regionMap[rname].totalItems = mt;
      regionMap[rname].normalItems = mn;
      regionMap[rname].unqualifiedItems = merged.reduce((a, s) => a + rawSafeInt(s.unqualifiedItems), 0);
      regionMap[rname].needRectify = merged.reduce((a, s) => a + rawSafeInt(s.needRectify), 0);
      regionMap[rname].rectified = merged.reduce((a, s) => a + rawSafeInt(s.rectified), 0);
      regionMap[rname].pendingAudit = merged.reduce((a, s) => a + rawSafeInt(s.pendingAudit), 0);
      regionMap[rname].expired = merged.reduce((a, s) => a + rawSafeInt(s.expired), 0);
      regionMap[rname].qualifiedRate = storePassRate(merged, regionMap[rname].position || posLabel);
    }

    // 岗位汇总
    // fix10：「门店数」=组织树全部门店数（已剔测试门店），与所选区间无关，
    //   永远恒定（7 / 46 / 341 等）。
    // 「已巡检 / 平均分 / 不合格率」= 所选区间内动态聚合。
    // 这样切月份时门店数不会乱跳成"区间内报告门店数"，穿透 boot / 定时刷新 / 手动切区
    // 全路径生效，**不再依赖 app.js 里的 baseline 兜底**（根源已修）。
    const posStores = allStores.filter(s => s.position === posLabel);
    const posScored = posStores.filter(s => s.score > 0);
    // fix10：优先取 raw 月份里真实门店基线（fresh、全组织树），再退到 data.json baseline（兜底）。
    // 历史：2026-09-05 用户截图"直营组只有 8 家店"——data.json baseline 里培训组=8 是历史错误值，
    //   实际 raw 2026-09 培训组 leaves（直营组）=9（中山又开了一店）。直接用 leaves 反推更准。
    // fix106: 门店数口径=在营且非测试（data.json 基线已是该口径），raw leaves 是全量口径（含停业/测试）仅作兜底
    const baselineCount = (baselineStoreMap && baselineStoreMap[posLabel]) || 0;
    const leavesCount = leaves.reduce((a, l) => a + rawSafeInt(l.currentStoreCount), 0);
    // fix265：已关店扣减（组织树 leaves 若仍含关店门店，从门店数中扣除；平台已剔除则自动为 0）
    const closedPosCount = leaves.reduce((a, l) => {
      const arr = Array.isArray(l.leaves) ? l.leaves : [];
      return a + arr.filter(n => CLOSED_STORES.indexOf(String(typeof n === 'string' ? n : (n && n.name) || '').trim()) >= 0).length;
    }, 0);
    let storeCount = baselineCount > 0 ? baselineCount : (leavesCount > 0 ? leavesCount : 0);
    storeCount = Math.max(0, storeCount - closedPosCount);
    totalStoreCount += storeCount;
    const posItems = posStores.reduce((a, s) => a + rawSafeInt(s.sumCount), 0);
    const posNormal = posStores.reduce((a, s) => a + rawSafeInt(s.normalCount), 0);
    positionSummaries.push({
      position: posLabel,
      organizeName: posLabel,
      storeCount,                                                       // 组织树门店数（恒定）
      inspectedCount: posStores.length,                                // 区间内已巡检（随区间变）
      avgScore: posScored.length
        ? Math.round((posScored.reduce((a, s) => a + s.score, 0) / posScored.length) * 100) / 100
        : 0,
      totalItems: posItems,
      normalItems: posNormal,
      unqualifiedItems: posStores.reduce((a, s) => a + rawSafeInt(s.unqualifiedItems), 0),
      qualifiedRate: storePassRate(posStores, posLabel),
      submitRate: rawRate(posStores.length, storeCount),                // 分子=已巡检，分母=组织树
      // fix236：区域标签同样过滤——0 店且不以「区域」结尾的部门叶子不显示
      regions: leaves.map(l => l.organizeName).filter(nm => nm && ((regionStores[nm] || []).length > 0 || nm.slice(-2) === '区域')),
    });
  }

  // 高发问题（按不合格次数倒序）
  const topCategories = Object.entries(categoryAgg)
    .map(([category, v]) => ({ category, count: v.bh }))
    .filter(x => x.count > 0)
    .sort((a, b) => b.count - a.count);

  return {
    stores: allStores,
    regions: Object.values(regionMap),
    positions: positionSummaries,
    topCategories,
    categoryDetails: [],
    totalStores: totalStoreCount,
    totalInspected: allStores.length,
    _monthScope: monthScope,
  };
}

/* ============================================================================
   门店自检（ZJ）
   ============================================================================ */
function aggregateSelf(months, start, end, baselineStoreMap, generatedAt) {
  // fix139：完成率分母的「报表刷新时间」不再用 raw/index.json 的 generatedAt——
  //   该文件常滞后（如停在 9/3），会把 9/3 之后已采集的天全当「未采集」，
  //   分母被低估 → 完成率虚高（实测 235%）。改为取已加载月文件里最新的 fetchedAt
  //   （collect_raw 每天都会更新月文件的 fetchedAt），无则回退 index.generatedAt。
  const latestFetchAt = (months || [])
    .map(m => (rawMonthCache[m] && rawMonthCache[m].fetchedAt) || '')
    .filter(Boolean)
    .sort()
    .pop();
  const effGeneratedAt = latestFetchAt || generatedAt;
  // fix37：每店应完成份数按「区间逐天 × 报表刷新日」逐天求和：
  //   · 报表刷新日之前的天 = 2 份
  //   · 报表刷新日当天 = 按刷新时刻分档（14前 0 / 14~20 1 / ≥20 2）
  //   · 报表刷新日之后的天 = 0 份（数据未到，计入分母会拉低完成率）
  // 例：报表刷新 9/2 15:43（1 份），区间 9/1~9/3
  //     → 9/1=2 + 9/2=1 + 9/3=0 = 3 份/店；7 店 × 3 = **21 份**（与用户期望一致）
  const perStoreExpected = dailyExpected(effGeneratedAt, start, end);
  // fix237：开店/打烊拆分应完成（每店每天各 1 份，刷新日按小时分档）
  const perSplit = dailyExpectedSplit(effGeneratedAt, start, end);
  const perStoreKd = perSplit.kd;
  const perStoreDy = perSplit.dy;
  // fix263：周检应完成 = 门店数 × 区间内周数（每店每周 1 份）
  const perStoreWeek = weeklyExpectedCount(start, end);
  const storeBuckets = {};
  const zjCategoryAgg = {};
  // fix39：整改单聚合（第二阶段见下方 —— rectifyMap 在 storeBuckets 完成后再按"门店名"反查 region）
  let totalCompleted = 0;

  // fix10：跨月共享 leafMap（后出现的月份覆盖前面，取最新）
  // 区域级 baseline 来自 raw 月份文件的 leaves.currentStoreCount
  const leafMap = {};
  for (const posLabel of Object.values(RAW_POSITION_LABELS)) {
    leafMap[posLabel] = [];
  }

  for (const month of months) {
    const payload = rawMonthCache[month];
    if (!payload) continue;
    for (const [orgName, pdata] of Object.entries(payload.positions || {})) {
      const posLabel = RAW_POSITION_LABELS[orgName] || orgName;
      if (!leafMap[posLabel]) leafMap[posLabel] = [];
      if ((pdata.leaves || []).length) leafMap[posLabel] = pdata.leaves;
      const regionNames = new Set(leafMap[posLabel].map(l => l.organizeName));

      for (const c of (pdata.zjItems || [])) {
        if (!c.cat) continue;
        const b = zjCategoryAgg[c.cat] || (zjCategoryAgg[c.cat] = { bh: 0 });
        b.bh += rawSafeInt(c.bh);
      }

      const zj = filterByDate(pdata.zj || [], start, end);
      for (const rep of zj) {
        const sname = (rep.sn || '').trim();
        if (!sname || rawIsTestStore(sname)) continue;
        if (!rawInOrgNl(rep.nl, orgName)) continue; // fix108
        const region = rawMatchRegion(rep.nl, regionNames);
        const key = posLabel + '||' + sname;
        const b = storeBuckets[key] || (storeBuckets[key] = {
          position: posLabel, region, storeCode: rep.sc, storeName: sname,
          completed: 0, kaidian: 0, dayan: 0, qualified: 0, unqualified: 0,
          // fix263：周检单独计数（不计入开店/打烊基数，避免完成率虚高）
          week: 0, wkTotal: 0, wkCnt: 0, wkPass: 0, wkUnq: 0,
          // fix238：开店/打烊各自得分与合格统计
          kdTotal: 0, kdCnt: 0, dyTotal: 0, dyCnt: 0, kdPass: 0, kdUnq: 0, dyPass: 0, dyUnq: 0,
          totalScore: 0, scoreCount: 0, latestDate: '', reportId: '', signId: '',
          reports: [],  // fix46：存该店所有自检报告，弹窗"查看报告(N)"用
        });
        // fix263：周检（门店周检）单独归档——不计入 completed/qualified/totalScore 基数
        //（完成率分母只含每天开店+打烊；周检每周 1 份单独统计，避免基数混淆导致完成率虚高）
        if (String(rep.tn || '').indexOf('周检') >= 0) {
          b.week++;
          const wsc = rep.s;
          const wscNum = (wsc != null && wsc !== '' && wsc !== '未点评' && wsc !== '未评') ? Number(wsc) : null;
          const wscValid = wscNum != null && !isNaN(wscNum);
          if (wscValid) { b.wkTotal += wscNum; b.wkCnt++; }
          if (rep.pass) b.wkPass++; else if (String(rep.ps || '') === '不合格') b.wkUnq++;
          if (rep.d >= (b.latestWeekDate || '')) b.latestWeekDate = rep.d;
          if (rep.d >= b.latestDate) { b.latestDate = rep.d; b.reportId = rep.rid || ''; b.signId = rep.sid || ''; }
          b.reports.push({ d: rep.d, tn: rep.tn || '', pass: !!rep.pass, ps: rep.ps || '', s: wscValid ? wscNum : null, rid: rep.rid || '', sid: rep.sid || '' });
          continue;
        }
        b.completed++;
        totalCompleted++;
        // fix31/fix34：先解析分数（排除"未点评"），0 分也计入
        const sc = rep.s;
        const scNum = (sc != null && sc !== '' && sc !== '未点评' && sc !== '未评') ? Number(sc) : null;
        const scValid = scNum != null && !isNaN(scNum);
        if (scValid) {
          b.totalScore += scNum;
          b.scoreCount++;
        }
        const isKdRep = String(rep.tn || '').indexOf('开店') >= 0;
        const isDyRep = !isKdRep && String(rep.tn || '').indexOf('打烊') >= 0;
        if (isKdRep) b.kaidian++;
        else if (isDyRep) b.dayan++;
        // fix238：按开店/打烊分档累计得分与合格
        if (isKdRep) {
          if (scValid) { b.kdTotal += scNum; b.kdCnt++; }
          if (rep.pass) b.kdPass++; else if (String(rep.ps || '') === '不合格') b.kdUnq++;
        } else if (isDyRep) {
          if (scValid) { b.dyTotal += scNum; b.dyCnt++; }
          if (rep.pass) b.dyPass++; else if (String(rep.ps || '') === '不合格') b.dyUnq++;
        }
        if (rep.pass) b.qualified++;
        if (String(rep.ps || '') === '不合格') b.unqualified++;
        if (rep.d >= b.latestDate) {
          b.latestDate = rep.d;
          b.reportId = rep.rid || '';
          b.signId = rep.sid || '';
        }
        // fix46：累计该店所有自检报告（弹窗列表用）
        b.reports.push({
          d: rep.d, tn: rep.tn || '',
          pass: !!rep.pass, ps: rep.ps || '',
          s: (rep.s != null && rep.s !== '' && rep.s !== '未点评' && rep.s !== '未评') ? Number(rep.s) : null,
          rid: rep.rid || '', sid: rep.sid || '',
        });
      }
    }
  }

  // fix39：先把 sn → region 全局映射建好（storeBuckets 里 region 已经匹配过；
  //   仍空白的，再用 门店名 去 leaves 全集找 region；其次再回落到 posLabel）
  const snRegionMap = {};
  for (const k of Object.keys(storeBuckets)) {
    const b = storeBuckets[k];
    if (!b.storeName) continue;
    if (b.region) snRegionMap[b.storeName] = b.region;
  }
  // 用 leaves 全集补一次（raw 没有 zj 报告但出现过门店名也兜底）
  for (const [posLabel, leaves] of Object.entries(leafMap)) {
    for (const lf of leaves) {
      const regionName = lf.organizeName;
      const leafNames = (lf.leaves || []).map(x => typeof x === 'string' ? x : (x && x.name) || '').filter(Boolean);
      for (const ln of leafNames) {
        if (!snRegionMap[ln]) snRegionMap[ln] = regionName;
      }
    }
  }
  // fix39/fix60：把 rectify 按 sn → region 唯一归属；区域聚合时把 r.stores 各自的 yzg/dzg/dsh 累加
  // 应整改单数 = 累计口径：已整改(yzg) + 待整改(dzg) + 待审核(dsh)，不会因整改完成而归零
  const rectifyBySn = {};   // sn -> {yzg, dzg, dsh}
  const rectifyRegionMap = {};   // region -> {yzg, dzg, dsh}（区域汇总额外指标）
  for (const month of months) {
    const payload = rawMonthCache[month];
    if (!payload) continue;
    for (const [orgName, pdata] of Object.entries(payload.positions || {})) {
      const posLabel = RAW_POSITION_LABELS[orgName] || orgName;
      // fix108：本组门店名集合（rectification 无 nl）
      const rectOrgSn = new Set();
      for (const r of (pdata.storeInspection || [])) {
        if (rawInOrgNl(r.nl, orgName) && r.sn) rectOrgSn.add(r.sn);
      }
      for (const r of (pdata.rectification || [])) {
        const sname = (r.sn || '').trim();
        if (!sname || rawIsTestStore(sname)) continue;
        if (rectOrgSn.size && !rectOrgSn.has(sname)) continue; // fix108
        const yzg = rawSafeInt(r.yzg);
        const dzg = rawSafeInt(r.dzg);
        const dsh = rawSafeInt(r.dsh);
        const sn = rectifyBySn[sname] || (rectifyBySn[sname] = { yzg: 0, dzg: 0, dsh: 0 });
        sn.yzg += yzg; sn.dzg += dzg; sn.dsh += dsh;
        const region = snRegionMap[sname] || posLabel;
        const rb = rectifyRegionMap[region] || (rectifyRegionMap[region] = { yzg: 0, dzg: 0, dsh: 0 });
        rb.yzg += yzg; rb.dzg += dzg; rb.dsh += dsh;
      }
    }
  }

  const stores = Object.values(storeBuckets).map(b => ({
    position: b.position,
    region: b.region,
    storeCode: b.storeCode,
    storeName: b.storeName,
    completed: b.completed,
    kaidian: b.kaidian,
    dayan: b.dayan,
    // fix263：周检门店级统计
    week: b.week,
    weekScore: b.wkCnt ? Math.round((b.wkTotal / b.wkCnt) * 100) / 100 : 0,
    weekScoreCount: b.wkCnt,
    weekPass: b.wkPass, weekUnq: b.wkUnq,
    latestWeekDate: b.latestWeekDate || '',
    // fix238：门店级开店/打烊分数与合格
    kaidianScore: b.kdCnt ? Math.round((b.kdTotal / b.kdCnt) * 100) / 100 : 0,
    kaidianScoreCount: b.kdCnt,
    dayanScore: b.dyCnt ? Math.round((b.dyTotal / b.dyCnt) * 100) / 100 : 0,
    dayanScoreCount: b.dyCnt,
    kaidianPass: b.kdPass, kaidianUnq: b.kdUnq,
    dayanPass: b.dyPass, dayanUnq: b.dyUnq,
    qualified: b.qualified,
    unqualified: b.unqualified,
    totalScore: Math.round(b.totalScore * 10) / 10,
    scoreCount: b.scoreCount,
    avgScore: b.scoreCount ? Math.round((b.totalScore / b.scoreCount) * 100) / 100 : 0,
    reportId: b.reportId,
    signId: b.signId,
    planType: 'ZJ',
    reportDate: b.latestDate,
    reviewedReports: b.scoreCount,
    submittedReports: b.completed,
    // fix46：该店所有自检报告明细（弹窗用，按日期降序）
    reports: (b.reports || []).slice().sort((a, b2) => (b2.d || '').localeCompare(a.d || '')),
  }));

  // 区域聚合
  const regionMap = {};
  for (const s of stores) {
    const r = regionMap[s.position + '||' + s.region] || (regionMap[s.position + '||' + s.region] = {
      region: s.region, position: s.position, stores: [],
    });
    r.stores.push(s);
  }
  const regions = Object.values(regionMap).map(r => {
    const completed = r.stores.reduce((a, s) => a + s.completed, 0);
    const scored = r.stores.filter(s => s.scoreCount > 0);
    // fix10：区域门店数按 baseline(岗位) × raw leaves 比例缩放
    // 例：9月 raw 培训组 leaves 直营组=8，但 baseline=7 → 缩放到 7
    // 8月新店运营组 baseline=46, leaves 累加=46 → 区域 19/8/19/0 直接保留
    // leaves 为空时回退到区间内已巡检门店数（兜底）
    const posLeaves = leafMap[r.position] || [];
    const leaf = posLeaves.find(l => l.organizeName === r.region);
    const posBaseline = baselineStoreMap && baselineStoreMap[r.position];
    const posLeavesSum0 = posLeaves.reduce((a, l) => a + rawSafeInt(l.currentStoreCount), 0);
    // fix265：已关店同步从岗位 leaves 总数中扣减（保证比例缩放口径一致）
    const posLeavesClosed = posLeaves.reduce((a, l) => {
      const arr = Array.isArray(l.leaves) ? l.leaves : [];
      return a + arr.filter(n => CLOSED_STORES.indexOf(String(typeof n === 'string' ? n : (n && n.name) || '').trim()) >= 0).length;
    }, 0);
    const posLeavesSum = Math.max(0, posLeavesSum0 - posLeavesClosed);
    const leafVal0 = leaf ? rawSafeInt(leaf.currentStoreCount) : null;
    // fix265：已关店从区域门店数中扣减（组织树 leaves 仍会包含关店门店）
    let closedInLeaf = 0;
    if (leaf && Array.isArray(leaf.leaves)) {
      closedInLeaf = leaf.leaves.filter(n => CLOSED_STORES.indexOf(String(typeof n === 'string' ? n : (n && n.name) || '').trim()) >= 0).length;
    }
    const leafVal = leafVal0 != null ? Math.max(0, leafVal0 - closedInLeaf) : null;
    let storeCount;
    if (leafVal != null && posBaseline != null && posBaseline > 0 && posLeavesSum > 0) {
      storeCount = Math.round(leafVal * posBaseline / posLeavesSum);
    } else if (leafVal != null) {
      storeCount = leafVal;
    } else {
      storeCount = r.stores.length;
    }
    // fix37：应完成 = 门店数 × 每店应完成份数（按区间逐天 + 报表刷新时分档求和）
    // 例：报表刷新 9/2 15:43，区间 9/1~9/3 → 每店 (9/1=2)+(9/2=1)+(9/3=0) = 3 份
    //     → 7店 × 3 = **21 份**（与用户期望一致）
    const expected = storeCount * perStoreExpected;
    // fix39/fix60：区域整改进度（累计口径）
    //   应整改单数 = yzg(已整改) + dzg(待整改) + dsh(待审核)，与门店整改汇总 sumNum 一致
    //   已整改 = yzg；未完成 needRectify = dzg + dsh
      let yzgSum = 0, pendSum = 0, revSum = 0;
      for (const s of r.stores) {
        const sn = rectifyBySn[s.storeName || ''];
        // fix192：严格归属——unq2 就绪后自检板块只认 ZJ 数据（该店无记录=0，不回退混合口径）；
        //   unq2 未就绪（bucket=null）时回退混合口径
        const rtZjBucket = rectTypBucket('ZJ');
        const rtZj = rtZjBucket ? (rtZjBucket[s.storeName || ''] || { total: 0, done: 0, open: 0, rev: 0 }) : null;
        if (rtZj) {
          // fix192：自检板块只算 ZJ（门店自检报告）的整改项——unq2 逐报告明细，
          //   与门店清单弹窗 fix191 同口径（rectified=done / needRectify=total-done）
          s.rectified = rtZj.done;
          s.needRectify = Math.max(0, rtZj.total - rtZj.done);
          s.rectifyTotal = rtZj.total;
          s.pendingAudit = rtZj.rev;
          yzgSum += rtZj.done;
          pendSum += Math.max(0, rtZj.total - rtZj.done);
          revSum += rtZj.rev;
        } else if (sn && (sn.yzg + sn.dzg + sn.dsh) > 0) {
          s.rectified = sn.yzg;
          s.needRectify = sn.dzg + sn.dsh;
          s.rectifyTotal = sn.yzg + sn.dzg + sn.dsh;
          s.pendingAudit = sn.dsh;
          yzgSum += sn.yzg;
          pendSum += sn.dzg + sn.dsh;
          revSum += sn.dsh;
        } else {
          s.rectified = 0;
          s.needRectify = 0;
          s.rectifyTotal = 0;
        }
        // fix41：兜底——yzg=0 且 rectification 没记录但店里有不合格报告时
        //   按不合格份数补"待整改"（慧运营 rectification 表存在漏统计）
        //   例：广州天河正佳广场店 9/1 有 1 份不合格，但 rectification 没进，dzg 应补 1
        if ((s.rectified + s.needRectify) === 0 && (s.unqualified || 0) > 0) {
          s.needRectify = s.unqualified;
          s.rectifyTotal = s.unqualified;
          pendSum += s.needRectify;
        }
      }
      return {
      region: r.region,
      position: r.position,
      storeCount,
      completed,
      expected,
      // fix237：开店/打烊拆分统计（应完成=门店数×每店分档应完成；已完成=区间内该类报告数）
      kaidianExpected: storeCount * perStoreKd,
      kaidianCompleted: r.stores.reduce((a, s) => a + rawSafeInt(s.kaidian), 0),
      dayanExpected: storeCount * perStoreDy,
      dayanCompleted: r.stores.reduce((a, s) => a + rawSafeInt(s.dayan), 0),
      // fix263：周检区域汇总（应完成=门店数×区间周数；进度=每店已完成/应完成周数）
      weekExpected: storeCount * perStoreWeek,
      weekCompleted: r.stores.reduce((a, s) => a + rawSafeInt(s.week), 0),
      weekAvgScore: (() => {
        const ss = r.stores.filter(s => s.weekScoreCount > 0);
        return ss.length ? Math.round((ss.reduce((a, s) => a + s.weekScore, 0) / ss.length) * 100) / 100 : 0;
      })(),
      weekQualified: r.stores.reduce((a, s) => a + (s.weekPass || 0), 0),
      weekUnqualified: r.stores.reduce((a, s) => a + (s.weekUnq || 0), 0),
      // fix238：开店/打烊区域平均分（按有分数的门店平均，与 avgScore 同口径）与合格份数
      kaidianAvgScore: (() => {
        const ss = r.stores.filter(s => s.kaidianScoreCount > 0);
        return ss.length ? Math.round((ss.reduce((a, s) => a + s.kaidianScore, 0) / ss.length) * 100) / 100 : 0;
      })(),
      dayanAvgScore: (() => {
        const ss = r.stores.filter(s => s.dayanScoreCount > 0);
        return ss.length ? Math.round((ss.reduce((a, s) => a + s.dayanScore, 0) / ss.length) * 100) / 100 : 0;
      })(),
      kaidianQualified: r.stores.reduce((a, s) => a + (s.kaidianPass || 0), 0),
      kaidianUnqualified: r.stores.reduce((a, s) => a + (s.kaidianUnq || 0), 0),
      dayanQualified: r.stores.reduce((a, s) => a + (s.dayanPass || 0), 0),
      dayanUnqualified: r.stores.reduce((a, s) => a + (s.dayanUnq || 0), 0),
      unfinished: Math.max(0, expected - completed),
      completionRate: expected > 0 ? Math.round((completed / expected) * 1000) / 10 : 0,
      qualified: r.stores.reduce((a, s) => a + s.qualified, 0),
      unqualified: r.stores.reduce((a, s) => a + s.unqualified, 0),
      reviewedReports: r.stores.reduce((a, s) => a + s.scoreCount, 0),
      submittedReports: completed,
      // fix30：补 reviewRate（区域汇总大表"点评率"列用到）
      reviewRate: completed > 0 ? Math.round((r.stores.reduce((a, s) => a + s.scoreCount, 0) / completed) * 1000) / 10 : 0,
      avgScore: scored.length
        ? Math.round((scored.reduce((a, s) => a + s.avgScore, 0) / scored.length) * 100) / 100
        : 0,
      // fix39/fix60/fix62：整改进度（区域汇总"整改率"列用到）
      //   口径统一：
      //     needRectify（未完成）= dzg + dsh
      //     rectifyTotal（累计应整改）= yzg + dzg + dsh  ← 「应整改单数」用这个
      //     rectified（已整改）= yzg
      //   app.js 里 rectTotal = needRectify + rectified 正好等于累计，故这里 needRectify
      //   必须保持"未完成"语义，不能写成累计，否则会重复计算已整改。
      //   fix62：原写法引用未定义变量 dzgSum，导致整个聚合抛异常、回退预生成快照
      //          （应整改单数累计口径修复一直没生效的根因）
      rectified: yzgSum,
      needRectify: pendSum,
      rectifyTotal: yzgSum + pendSum,
      pendingRectify: pendSum,
      pendingAudit: revSum,
      rectifyRate: (yzgSum + pendSum) > 0 ? Math.round((yzgSum / (yzgSum + pendSum)) * 1000) / 10 : 0,
      stores: r.stores,
    };
  });

  // fix30：回填每个门店的 expected/unfinished（按区域应完成份数平均分摊）
  for (const region of regions) {
    const perStore = region.storeCount > 0
      ? Math.round(region.expected / region.storeCount)
      : 0;
    for (const s of region.stores) {
      s.expected = Math.max(s.completed || 0, perStore);
      s.unfinished = Math.max(0, s.expected - (s.completed || 0));
    }
  }

  // 岗位聚合
  const posMap = {};
  for (const s of stores) {
    const p = posMap[s.position] || (posMap[s.position] = { position: s.position, stores: [] });
    p.stores.push(s);
  }
  const positions = Object.values(posMap).map(p => {
    // fix10：岗位门店数优先取 data.json baseline（恒定 7/46/341），raw leaves 不全时用它
    const baselineCount = baselineStoreMap && baselineStoreMap[p.position];
    const leavesCount = (leafMap[p.position] || []).reduce((a, l) => a + rawSafeInt(l.currentStoreCount), 0);
    const storeCount = (baselineCount != null && baselineCount > 0) ? baselineCount : leavesCount;
    // fix37：应完成 = 门店数 × 每店应完成份数（按区间逐天 + 报表刷新时分档求和）
    const expected = storeCount * perStoreExpected;
    const completed = p.stores.reduce((a, s) => a + s.completed, 0);
    const qualified = p.stores.reduce((a, s) => a + s.qualified, 0);
    const unqualified = p.stores.reduce((a, s) => a + s.unqualified, 0);
    const scoreCount = p.stores.reduce((a, s) => a + s.scoreCount, 0);
    // fix39：岗位整改进度（汇总下属区域的 yzg/dzg）
    const yzgSum = p.stores.reduce((a, s) => a + (s.rectified || 0), 0);
    const dzgSum = p.stores.reduce((a, s) => a + (s.needRectify || 0), 0);
    return {
      position: p.position,
      storeCount,
      expected,
      completed,
      // fix237：开店/打烊拆分（岗位汇总）
      kaidianExpected: storeCount * perStoreKd,
      kaidianCompleted: p.stores.reduce((a, s) => a + rawSafeInt(s.kaidian), 0),
      dayanExpected: storeCount * perStoreDy,
      dayanCompleted: p.stores.reduce((a, s) => a + rawSafeInt(s.dayan), 0),
      // fix263：周检组别汇总
      weekExpected: storeCount * perStoreWeek,
      weekCompleted: p.stores.reduce((a, s) => a + rawSafeInt(s.week), 0),
      qualified,
      unqualified,
      scoreCount,
      // fix42：组别汇总·大卡需要的 4 个率（与区域汇总同一算法）
      completionRate: expected > 0 ? Math.round((completed / expected) * 1000) / 10 : 0,
      reviewRate: completed > 0 ? Math.round((scoreCount / completed) * 1000) / 10 : 0,
      qualifiedRate: (qualified + unqualified) > 0
        ? Math.round((qualified / (qualified + unqualified)) * 1000) / 10
        : 0,
      avgScore: (() => {
        const scored = p.stores.filter(s => s.scoreCount > 0);
        return scored.length
          ? Math.round((scored.reduce((a, s) => a + s.avgScore, 0) / scored.length) * 100) / 100
          : 0;
      })(),
      // fix39
      rectified: yzgSum,
      needRectify: dzgSum,
      pendingAudit: p.stores.reduce((a, s) => a + rawSafeInt(s.pendingAudit), 0),
      rectifyRate: (yzgSum + dzgSum) > 0 ? Math.round((yzgSum / (yzgSum + dzgSum)) * 1000) / 10 : 0,
      // fix42：组别大卡底部区域标签
      regions: Array.from(new Set(p.stores.map(s => s.region || '').filter(Boolean))),
    };
  });

  // fix286：零报告组别也占位出卡（例：苍井食堂暂无自检报告，也要显示门店数卡片，
  //   其余字段 0/'-'，等平台出报告后自动有数）
  for (const posLabel of Object.values(RAW_POSITION_LABELS)) {
    if (posMap[posLabel]) continue;
    const baselineCount = baselineStoreMap && baselineStoreMap[posLabel];
    const leavesCount = (leafMap[posLabel] || []).reduce((a, l) => a + rawSafeInt(l.currentStoreCount), 0);
    const storeCount = (baselineCount != null && baselineCount > 0) ? baselineCount : leavesCount;
    const regionNames = Array.from(new Set((leafMap[posLabel] || []).map(l => l.organizeName).filter(Boolean)));
    posMap[posLabel] = { position: posLabel, stores: [] };
    positions.push({
      position: posLabel,
      storeCount,
      expected: storeCount * perStoreExpected,
      completed: 0,
      kaidianExpected: storeCount * perStoreKd,
      kaidianCompleted: 0,
      dayanExpected: storeCount * perStoreDy,
      dayanCompleted: 0,
      weekExpected: storeCount * perStoreWeek,
      weekCompleted: 0,
      qualified: 0, unqualified: 0, scoreCount: 0,
      completionRate: 0, reviewRate: 0, qualifiedRate: 0, avgScore: 0,
      rectified: 0, needRectify: 0, pendingAudit: 0, rectifyRate: 0,
      regions: regionNames,
    });
  }

  const topCategories = Object.entries(zjCategoryAgg)
    .map(([category, v]) => ({ category, count: v.bh }))
    .filter(x => x.count > 0)
    .sort((a, b) => b.count - a.count);

  const totalScoreSum = stores.reduce((a, s) => a + s.totalScore, 0);
  const totalScoreCount = stores.reduce((a, s) => a + s.scoreCount, 0);

  // fix37：总部应完成 = Σ区域应完成（已按区间逐天 + 报表刷新分档求和）
  const totalExpected = regions.reduce((a, r) => a + (r.expected || 0), 0);
  const totalUnfinished = regions.reduce((a, r) => a + (r.unfinished || 0), 0);
  return {
    positions, regions, stores,
    rankStores: stores.slice().sort((a, b) => b.avgScore - a.avgScore),
    topCategories,
    totalStores: stores.length,
    totalCompleted,
    totalExpected,
    totalUnfinished,
    realExpected: false,
    monthLabel: start.slice(0, 7),
    // 兼容旧调用方：保留 days 字段（按"完整天 × 2 / 2 = 完整天"估算，仅作为 fallback）
    days: perStoreExpected || 1,
    // fix263：区间起止 + 周检每店应完成周数（前端门店清单进度条用）
    rangeStart: start,
    rangeEnd: end,
    weekPerStore: perStoreWeek,
    totalAvgScore: totalScoreCount ? Math.round((totalScoreSum / totalScoreCount) * 100) / 100 : 0,
    totalReviewRate: rawRate(totalScoreCount, totalCompleted),
    totalSubmitRate: 0,
  };
}

/* ============================================================================
   视频巡检（SP）
   ============================================================================ */
function aggregateVideo(months, start, end, baselineStoreMap) {
  // —— 跨月共享的累加器（与 aggregateRegular 同样处理）——
  const storeBuckets = {};   // key = 岗位||门店名
  const rectMap = {};
  const leafMap = {};        // 岗位 -> 组织树叶子（取最新月份）
  const categoryAgg = {};

  // 先把已知岗位全部占位
  for (const posLabel of Object.values(RAW_POSITION_LABELS)) {
    leafMap[posLabel] = [];
  }

  for (const month of months) {
    const payload = rawMonthCache[month];
    if (!payload) continue;
    for (const [orgName, pdata] of Object.entries(payload.positions || {})) {
      const posLabel = RAW_POSITION_LABELS[orgName] || orgName;
      if (!leafMap[posLabel]) leafMap[posLabel] = [];
      if ((pdata.leaves || []).length) leafMap[posLabel] = pdata.leaves;

      // fix108：本组门店名集合（rectification 无 nl，按门店名匹配）
      const orgSnSet = new Set();
      for (const r of (pdata.storeInspection || [])) {
        if (rawInOrgNl(r.nl, orgName) && r.sn) orgSnSet.add(r.sn);
      }
      for (const r of (pdata.rectification || [])) {
        const key = posLabel + '||' + r.sn;
        if (!r.sn) continue;
        if (orgSnSet.size && !orgSnSet.has(r.sn)) continue; // fix108
        const b = rectMap[key] || (rectMap[key] = { sum: 0, yzg: 0, dzg: 0, dsh: 0, yqzs: 0 });
        b.yzg += rawSafeInt(r.yzg);
        b.dzg += rawSafeInt(r.dzg);
        b.dsh += rawSafeInt(r.dsh);
        b.yqzs += rawSafeInt(r.yqzs);
      }

      const sp = filterByDate(pdata.sp || [], start, end);
      for (const rep of sp) {
        const sname = (rep.sn || '').trim();
        if (!sname || rawIsTestStore(sname)) continue;
        if (!rawInOrgNl(rep.nl, orgName)) continue; // fix108
        const key = posLabel + '||' + sname;
        const b = storeBuckets[key] || (storeBuckets[key] = {
          position: posLabel, storeName: sname, storeCode: rep.sc, orgPath: rep.nl,
          latestScore: null, latestDate: '', scoreSum: 0, scoreCount: 0,
          reportCount: 0, reportId: '', isPass: null, passCount: 0,
          reports: [],
        });
        b.reportCount++;
        const sc = rawSafeFloat(rep.s, null);
        if (sc != null) { b.scoreSum += sc; b.scoreCount++; if (sc >= 90) b.passCount++; }
        b.reports.push({ rid: rep.rid || '', sid: rep.sid || '', d: rep.d || '', s: sc, pass: rep.pass, tn: rep.tn || '' });
        if (rep.d >= b.latestDate) {
          b.latestDate = rep.d;
          b.latestScore = sc;
          b.reportId = rep.rid;
          b.isPass = rep.pass;
        }
      }
    }
  }

  // —— 汇总阶段 ——
  const allStores = [];
  const regionMap = {};
  const positionSummaries = [];
  let totalStoreCount = 0;

  for (const [posLabel, rawLeaves] of Object.entries(leafMap)) {
    // fix97：leaves 空的月份兜底（与 aggregateRegular 同源）
    const leaves = synthLeavesIfEmpty(posLabel, rawLeaves, storeBuckets);
    const regionNames = new Set(leaves.map(l => l.organizeName));
    totalStoreCount += leaves.reduce((a, l) => a + rawSafeInt(l.currentStoreCount), 0);
    const regionStores = {};

    for (const [key, b] of Object.entries(storeBuckets)) {
      if (key.split('||')[0] !== posLabel) continue;
      const rect = rectMap[key];
      // fix109i：得分 = 区间内全部报告的平均分（5 份就是 5 份平均），不再用最新一份代表
      let score = (b.scoreCount > 0) ? Math.round((b.scoreSum / b.scoreCount) * 100) / 100
                : (rawSafeFloat(b.latestScore, 0) || 0);
      // fix192：严格归属——unq2 就绪后视频板块只认 SP 数据（该店无记录=0，不回退混合口径）；
      //   unq2 未就绪（bucket=null）时回退混合口径
      const rtSpBucket = rectTypBucket('SP');
      const rtSp = rtSpBucket ? (rtSpBucket[b.storeName] || { total: 0, done: 0, open: 0, rev: 0 }) : null;
      const rec = {
        position: posLabel,
        region: rawMatchRegion(b.orgPath, regionNames),
        storeCode: b.storeCode,
        storeName: b.storeName,
        orgPath: b.orgPath,
        score,
        sumCount: b.reportCount,
        normalCount: 0,
        reportCount: b.reportCount,
        unqualifiedItems: 0,
        // fix62：口径统一 —— needRectify = 未完成(dzg+dsh)；rectifyTotal = 累计(yzg+dzg+dsh)
        // fix192：unq2 按类型可用时走 SP 逐报告明细（done / total-done / total / rev）
        needRectify: rtSp ? Math.max(0, rtSp.total - rtSp.done) : (rect ? (rawSafeInt(rect.dzg) + rawSafeInt(rect.dsh)) : 0),
        rectified: rtSp ? rtSp.done : (rect ? rawSafeInt(rect.yzg) : 0),
        expired: rect ? rawSafeInt(rect.yqzs) : 0,
        pendingAudit: rtSp ? rtSp.rev : (rect ? rawSafeInt(rect.dsh) : 0),
        rectifyTotal: rtSp ? rtSp.total : (rect ? (rawSafeInt(rect.yzg) + rawSafeInt(rect.dzg) + rawSafeInt(rect.dsh)) : 0),
        reportId: b.reportId, signId: '',
        passCount: b.passCount,
        isPass: b.isPass, planType: 'VIDEO', reportDate: b.latestDate,
        reports: b.reports,
      };
      allStores.push(rec);
      (regionStores[rec.region] = regionStores[rec.region] || []).push(rec);
    }

    for (const leaf of leaves) {
      const rname = leaf.organizeName;
      if (!rname) continue;
      const stores = regionStores[rname] || [];
      // fix109t：门店数与常规巡检同口径——按「岗位在营基线 × 本区域占比」缩放，
      //   剔除组织树里的测试/关店/停业门店（直营组 9×8/9=8，不再显示全量 9）
      const _lv = rawSafeInt(leaf.currentStoreCount);
      const _posBaseline = baselineStoreMap && baselineStoreMap[posLabel];
      const _posLeavesSum = leaves.reduce((a, l) => a + rawSafeInt(l.currentStoreCount), 0);
      const _storeCount = (_lv != null && _posBaseline > 0 && _posLeavesSum > 0)
        ? Math.round(_lv * _posBaseline / _posLeavesSum) : _lv;
      const r = regionMap[rname] || (regionMap[rname] = {
        region: rname, position: posLabel,
        storeCount: _storeCount,
        inspectedCount: 0, avgScore: 0, totalItems: 0, normalItems: 0,
        unqualifiedItems: 0, needRectify: 0, rectified: 0, pendingAudit: 0, expired: 0,
        submitRate: 0, qualifiedRate: 0, stores: [],
      });
      r.stores.push(...stores);
      const scored = r.stores.filter(s => s.score > 0);
      r.inspectedCount = r.stores.length;
      r.avgScore = scored.length
        ? Math.round((scored.reduce((a, s) => a + s.score, 0) / scored.length) * 100) / 100 : 0;
      r.needRectify = r.stores.reduce((a, s) => a + rawSafeInt(s.needRectify), 0);
      r.rectified = r.stores.reduce((a, s) => a + rawSafeInt(s.rectified), 0);
      r.pendingAudit = r.stores.reduce((a, s) => a + rawSafeInt(s.pendingAudit), 0);
      r.expired = r.stores.reduce((a, s) => a + rawSafeInt(s.expired), 0);
      r.submitRate = rawRate(r.stores.length, r.storeCount);
    }

    const posStores = allStores.filter(s => s.position === posLabel);
    const posScored = posStores.filter(s => s.score > 0);
    const baselineCount = baselineStoreMap && baselineStoreMap[posLabel];
    const leavesCount = leaves.reduce((a, l) => a + rawSafeInt(l.currentStoreCount), 0);
    const storeCount = (baselineCount != null && baselineCount > 0) ? baselineCount : leavesCount;
    positionSummaries.push({
      position: posLabel,
      storeCount,
      inspectedCount: posStores.length,
      avgScore: posScored.length
        ? Math.round((posScored.reduce((a, s) => a + s.score, 0) / posScored.length) * 100) / 100 : 0,
      regions: [...new Set(posStores.map(s => s.region))],
    });
  }

  return {
    positions: positionSummaries,
    regions: Object.values(regionMap),
    stores: allStores,
    rankStores: allStores.slice().sort((a, b) => b.score - a.score),
    topCategories: Object.entries(categoryAgg)
      .map(([category, v]) => ({ category, count: v.bh }))
      .filter(x => x.count > 0)
      .sort((a, b) => b.count - a.count),
    categoryDetails: [],
    totalStores: totalStoreCount,
    totalInspected: allStores.length,
  };
}

/* ============================================================================
   主入口：按区间聚合出与 data.json 同构的对象
   ============================================================================ */

/* ============================================================================
   AI 慧检（企业级报告，每店一条最新 AI 评分，无日期字段）
   fix74：之前误从 raw 月份文件读 positions.*.storeInspection[]，
     但 raw.storeInspection 与 cg 字段（sn/sc/nl/s/sum/pass）和字段定义完全一致，
     实际是「常规巡检按门店聚合的最新分」而非 AI 慧检——这是用户原话：「你拉了常规巡检的了」。
   正确数据源：data.json.aiInspection.stores[]（包含 AI 评分 reportId、score=10/0）。
   区域：用 raw 月份文件构建 storeCode→(position, region, orgPath) 反查表，给每条 AI store 标岗位/区域。
     反查失败则丢弃（没在组织树里的店不入看板）。
   ============================================================================ */
async function aggregateAi(aiBaseline, rawStoreMap, baselineStoreMap, rawBaselineForRegion, start, end) {
  const baselineStores = (aiBaseline && Array.isArray(aiBaseline.stores)) ? aiBaseline.stores : [];
  if (!baselineStores.length) {
    return {
      positions: [], regions: [], stores: [], rankStores: [],
      totalStores: 0, totalInspected: 0,
      _rangeNote: 'AI 慧检暂无数据（baseline 未抓到 AI 报告列表）',
    };
  }

  // fix109p：把 AI baseline 的报告按真实报告日期归入所选区间。
  //   baseline 是「每店最新一份」的旧快照，reportId 可能指向区间外的旧报告
  //   （如 9 月页面里出现 8 月的报告）。处理规则：
  //   · 该报告日期已知且在区间内 → 沿用，并补 _date
  //   · 日期已知但在区间外 → 找同店在区间内的另一份报告替换；找不到则该店本月不计
  //   · 日期未知 → 保持原样（不做误杀）
  const aiIdx = await loadAiReportsIndex();
  const inRangeDate = d => /^\d{4}-\d{2}-\d{2}/.test(String(d || ''))
    && String(d).slice(0, 10) >= start && String(d).slice(0, 10) <= end;
  let aiDroppedOutOfRange = 0;
  let aiTestTaskCount = 0;
  let aiDroppedNoIdx = 0;
  const isTestTask = r => /测试/.test(String((r && r.taskName) || ''));
  const scopedStores = [];
  for (const s of baselineStores) {
    const rid = String(s.reportId || '');
    const rec = aiIdx.byId[rid];
    // fix252（用户定稿）：测试任务报告也进看板（打 testTask 标记、前端可筛），不再剔除；
    //   aiReports.json 现已全量重生成（带 reportDate/score/taskName）。
    //   仅「baseline 引用了列表外的报告」＝脏数据仍剔除。
    if (!rec) {
      aiDroppedNoIdx++;
      continue;
    }
    // fix258：testTask/taskName 必须基于「最终采用的报告」计算。
    //   原来在循环开头用 rec 判断，但下面 else-if 分支可能换成区间内的另一份报告 nx，
    //   且 rec 是上个循环的局部变量——第二个循环再引用它会抛 ReferenceError，把整个 AI 聚合干掉。
    let use = s;
    let finalRec = rec;
    if (rec && rec.reportDate && inRangeDate(rec.reportDate)) {
      use = { ...s, _date: String(rec.reportDate).slice(0, 10) };
    } else if (rec && rec.reportDate) {
      const cands = (aiIdx.byStore[String(s.storeCode || '')] || [])
        .filter(x => x.reportDate && inRangeDate(x.reportDate))
        .sort((a, b) => String(b.reportDate).localeCompare(String(a.reportDate)));
      if (cands.length) {
        const nx = cands[0];
        finalRec = nx;
        use = { ...s, reportId: nx.reportId, _date: String(nx.reportDate).slice(0, 10),
          score: (nx.score != null && !isNaN(Number(nx.score))) ? Number(nx.score) : rawSafeFloat(s.score, 0),
          isPass: (nx.isPass != null) ? !!nx.isPass : !!s.isPass };
      } else {
        aiDroppedOutOfRange++;
        continue;   // 该店区间内没有 AI 报告 → 不计入本月
      }
    }
    const testTask = isTestTask(finalRec);
    if (testTask) aiTestTaskCount++;
    scopedStores.push({ ...use, testTask, taskName: (finalRec && finalRec.taskName) || '' });
  }

  // 按 (position, region) 分桶
  const buckets = {};
  const seen = new Set();     // fix74：data.json baseline.stores[] 同一 storeCode 重复多次（实测 7 店各×4），按 storeCode 去重
  const dropped = [];
  for (const s of scopedStores) {
    const sc = String(s.storeCode || '');
    const sname = String(s.storeName || '').trim();
    if (!sc || rawIsTestStore(sname)) continue;
    if (seen.has(sc)) continue;
    seen.add(sc);
    const meta = rawStoreMap[sc];
    if (!meta || !meta.position || !meta.region) {
      dropped.push({ sc, sn: sname, reason: '未在 raw 组织树反查到岗位/区域' });
      continue;
    }
    const key = meta.position + '||' + meta.region;
    if (!buckets[key]) buckets[key] = {
      position: meta.position,
      region: meta.region,
      stores: [],
    };
    buckets[key].stores.push({
      storeCode: sc,
      storeName: sname,
      orgPath: meta.orgPath || '',
      score: rawSafeFloat(s.score, 0),
      isPass: !!s.isPass,
      unRectifyNum: rawSafeInt(s.unRectifyNum, 0),
      reportId: s.reportId || '',
      _date: s._date || '',
      testTask: !!s.testTask,      // fix258：从 scopedStores 带上（原 isTestTask(rec) 越界引用 → ReferenceError）
      taskName: s.taskName || '',
    });
  }
  if (Object.keys(buckets).length === 0) {
    return {
      positions: [], regions: [], stores: [], rankStores: [],
      totalStores: 0, totalInspected: 0,
      _rangeNote: 'AI 慧检数据存在但与组织树对不上，无法归属到区域。dropped=' + dropped.length,
    };
  }

  // 组装 regions
  const regions = Object.values(buckets).map(b => {
    // fix252（用户定稿）：测试任务报告可查看、可筛选，但不统计成绩——
    //   平均分/合格率/不合格数/组别汇总全部只算正式任务（!testTask）门店。
    const formal = b.stores.filter(s => !s.testTask);
    const scored = formal.filter(s => s.score > 0);
    const passed = formal.filter(s => s.score >= 10).length;   // 10 = 通过
    const avg = formal.length
      ? Math.round((formal.reduce((a, s) => a + s.score, 0) / formal.length) * 100) / 100
      : 0;
    const scoredAvg = scored.length
      ? Math.round((scored.reduce((a, s) => a + s.score, 0) / scored.length) * 100) / 100
      : 0;
    // fix74：口径与自检/常规对齐——storeCount = 该区域组织树门店基数（baseline），
    //   inspectedCount = AI 实际已巡检门店数。这样「完成率 = 已检 / 基数」才有意义。
    //   基线来源：通过 rawBaselineForRegion callback 取（多数已是 7/46/341）。
    const auditCount = b.stores.length;
    const storeCount = rawBaselineForRegion
      ? rawBaselineForRegion(b.position, b.region) ?? auditCount
      : auditCount;
    const submitRate = storeCount ? rawRate(auditCount, storeCount) : 0;
    // fix268：AI 区域「待审核」= unq2 rectify 表 typ=AI（AA 整改单）rev 按店累计；unq2 未就绪 = 0
    const rtAiBucket = rectTypBucket('AI');
    const pendingAudit = rtAiBucket
      ? b.stores.reduce((a, s) => a + rawSafeInt((rtAiBucket[s.storeName] || {}).rev), 0)
      : 0;
    return {
      region: b.region,
      position: b.position,
      storeCount,
      inspectedCount: auditCount,
      avgScore: avg,
      scoredAvg,
      hasData: true,
      qualifiedRate: rawRate(passed, formal.length),
      submitRate,
      unqualifiedItems: formal.reduce((a, s) => a + (s.isPass ? 0 : 1), 0),
      pendingAudit,
      stores: b.stores,
    };
  }).sort((a, b) => (b.avgScore - a.avgScore) || (b.stores.length - a.stores.length));

  // 组装 positions（用 baseline 真实门店基线，含尚未慧检的岗位也占位——前端会按 storeCount>0 过滤）
  const positionAgg = {};
  for (const r of regions) {
    const p = positionAgg[r.position] || (positionAgg[r.position] = {
      position: r.position,
      storeCount: 0,
      inspectedCount: 0,
      avgScore: 0,
      _sum: 0,
      _count: 0,
    });
    const formalR = r.stores.filter(s => !s.testTask);
    p._sum += formalR.reduce((a, s) => a + s.score, 0);
    p._count += formalR.length;
    p.inspectedCount += r.stores.length;
  }
  for (const p of Object.values(positionAgg)) {
    p.avgScore = p._count ? Math.round((p._sum / p._count) * 100) / 100 : 0;
    delete p._sum; delete p._count;
    // 门店基数用 data.json 的 positions[].storeCount（与 baselineStoreMap 同源）
    p.storeCount = baselineStoreMap && baselineStoreMap[p.position]
      ? baselineStoreMap[p.position]
      : 0;
    p.regions = regions.filter(r => r.position === p.position).map(r => r.region);
  }
  const positions = Object.values(positionAgg).sort((a, b) => b.storeCount - a.storeCount);

  const allStores = regions.flatMap(r => r.stores.map(s => ({
    ...s,
    position: r.position,
    region: r.region,
    planType: 'AI',
  })));
  const rankStores = allStores.slice().sort((a, b) => (b.score - a.score) || (a.storeCode - b.storeCode));

  return {
    positions,
    regions,
    stores: allStores,
    rankStores,
    totalStores: positions.reduce((a, p) => a + p.storeCount, 0),
    totalInspected: allStores.length,
  };
}

// fix192：整改数据按报告类型归属（用户要求「整改按报告类型拆分，归到各自板块」）——
//   此前 aggregateRegular/aggregateSelf/aggregateVideo 三处整改数都来自 raw 月文件的
//   positions.*.rectification（后端 storeRectificationSummary「门店整改汇总」接口），
//   该接口是门店维度全类型混合，导致每个板块都显示同一份混合数（例：黄圃唯一未整改
//   是 9/17 视频巡检，自检/QSC 板块也跟着显示未完成）。
//   改用 unqualified_v2.json 的 rectify 逐报告明细（typ：CG=常规QSC / ZJ=门店自检 /
//   SP=视频巡检；total=应整改项，done=已整改，open=待整改项，rev=待审核项），
//   由 app.js 在 unq2 数据到达后挂到 window.__UNQ2_RECT_ROWS，aggregateRange 开头
//   按当前区间构建 __RECT_TYP；各聚合函数优先按自己的 typ 取数，unq2 未就绪回退混合口径。
let __RECT_TYP = null;
function buildRectTypMap(start, end){
  __RECT_TYP = null;
  let rows = null;
  try { rows = (typeof window !== 'undefined' && window.__UNQ2_RECT_ROWS) || null; } catch(_){ rows = null; }
  if (!rows || !Array.isArray(rows) || !rows.length) return;
  const s = (start||'').slice(0,10), e = (end||'').slice(0,10);
  const map = {};
  for (const r of rows){
    const d = (r.d||'').slice(0,10);
    if (s && d && d < s) continue;
    if (e && d && d > e) continue;
    const sn = (r.sn||'').trim(); if(!sn) continue;
    const typ = r.typ || 'CG';
    const b = map[typ] || (map[typ] = {});
    const o = b[sn] || (b[sn] = { total:0, done:0, open:0, rev:0 });
    o.total += Number(r.total)||0;
    o.done  += Number(r.done)||0;
    o.open  += Number(r.open)||0;
    o.rev   += Number(r.rev)||0;
  }
  __RECT_TYP = map;
}
// 取某报告类型的「门店→整改数」桶（unq2 未就绪返回 null → 调用方回退混合口径）。
// fix192 严格归属：桶存在时，门店无记录 = 该类型区间内无整改数据 = 如实显示 0，
// 绝不回退混合口径（否则 ZJ 的整改单会漏进 QSC 板块，正是本次要消灭的错位）。
function rectTypBucket(typ){
  if (!__RECT_TYP || !__RECT_TYP[typ]) return null;
  return __RECT_TYP[typ];
}

async function aggregateRange(start, end) {
  const index = await loadRawIndex();
  const all = monthsInRange(start, end);
  const available = (index.months || []);
  const months = all.filter(m => available.indexOf(m) >= 0);
  if (!months.length) throw new Error('该区间暂无原始数据');

  const loaded = await ensureRawMonths(months);
  if (!loaded.length) throw new Error('原始数据加载失败');

  // fix10：拿一份 data.json 里的门店基线，传给聚合函数
  const baselineStoreMap = await loadBaselineStoreCounts();

  // fix192：每次聚合先按当前区间重建「按报告类型」的整改映射（unq2 未就绪时为 null → 全部回退混合口径）
  buildRectTypMap(start, end);

  const regular = aggregateRegular(loaded, start, end, baselineStoreMap);
  const self = aggregateSelf(loaded, start, end, baselineStoreMap, index.generatedAt);
  const video = aggregateVideo(loaded, start, end, baselineStoreMap);

  // fix74：AI 慧检从 data.json.aiInspection.stores 读（之前误读 raw.storeInspection 实为 CG）。
  //   需要 rawStoreMap（storeCode→岗位/区域）和 baselineStoreMap（岗位→门店数）。
  let ai;
  try {
    const aiBaseline = await loadBaselineAiInspection();
    if (!aiBaseline || !Array.isArray(aiBaseline.stores) || !aiBaseline.stores.length) {
      throw new Error('AI baseline 无 stores 数据');
    }
    const rawStoreMap = buildRawStoreMap(loaded, baselineStoreMap);
    // fix74：AI 区域 storeCount 用 raw 该岗位 leaves 的 currentStoreCount（与其它板块同源）
    // fix109t：与常规巡检同口径——按「岗位在营基线 × 本区域占比」缩放，剔除测试/关店/停业
    const regionBaselineLookup = (pos, reg) => {
      for (const month of loaded) {
        const p = rawMonthCache[month];
        if (!p) continue;
        for (const [orgName, pdata] of Object.entries(p.positions || {})) {
          const posLabel = RAW_POSITION_LABELS[orgName] || orgName;
          if (posLabel !== pos) continue;
          const lvLeaves = pdata.leaves || [];
          for (const l of lvLeaves) {
            if (l.organizeName !== reg) continue;
            const lv = rawSafeInt(l.currentStoreCount);
            const posBaseline = baselineStoreMap && baselineStoreMap[pos];
            const posLeavesSum = lvLeaves.reduce((a, x) => a + rawSafeInt(x.currentStoreCount), 0);
            if (lv != null && posBaseline > 0 && posLeavesSum > 0) {
              return Math.round(lv * posBaseline / posLeavesSum);
            }
            return lv;
          }
        }
      }
      return null;
    };
    ai = await aggregateAi(aiBaseline, rawStoreMap, baselineStoreMap, regionBaselineLookup, start, end);
    if (!ai.regions || !ai.regions.length) throw new Error('aggregateAi produced no regions（baseline 与 raw 组织树全部对不上）');
    ai._rangeNote = 'AI 慧检已按所选区间过滤（报告日期在区间外的旧报告不计入）';
  } catch (e) {
    console.warn('[aggregateRange] aggregateAi failed:', e);
    ai = { positions: [], regions: [], stores: [], rankStores: [], totalStores: 0, totalInspected: 0,
      _rangeNote: 'AI 慧检暂无法生成：' + (e && e.message ? e.message : e) };
  }

  // 精度标注：哪些月是部分覆盖（不合格项/整改进度会略偏高）
  const partial = (regular._monthScope || []).filter(m => !m.fully).map(m => m.month);

  return {
    webBase: (window.appData && window.appData.webBase) || 'https://zhyy.ruipos.com',
    startDate: start,
    endDate: end,
    generatedAt: index.generatedAt,
    positions: regular.positions,
    regions: regular.regions,
    stores: regular.stores,
    topCategories: regular.topCategories,
    categoryDetails: regular.categoryDetails,
    totalStores: regular.totalStores,
    totalInspected: regular.totalInspected,
    selfInspection: self,
    videoInspection: video,
    aiInspection: ai,
    overview: {
      selfTopCategories: (self.topCategories || []).slice(0, 10),
      regularTopCategories: (regular.topCategories || []).slice(0, 10),
      videoTopCategories: (video.topCategories || []).slice(0, 10),
    },
    // 前端自己算的标记：用于页面提示「哪些月是部分覆盖」
    _partialMonths: partial,
    _rawMonths: loaded,
  };
}
