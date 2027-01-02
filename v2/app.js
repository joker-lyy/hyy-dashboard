// GitHub Pages 静态版：所有数据都是构建期预生成的 JSON，无后端、无跨域
// v2 子目录：从上级 data 取数
const DATA_BASE = "../data";
// reportDetails.json 全量版 236MB 超 GitHub 100MB 单文件限制，切成 3 片存放，加载时按字节拼接还原
const REPORT_DETAILS_PARTS = 4;

// fix177：特殊报告人工修正分（全站统一口径：详情页 + aggregate.js 榜单现算 + 报告行）。
// 背景：广州海珠同创店 2026-07-23 CG 报告（rid 10000000423779）因当时模板设置失误，
// 7 个合格项未记录得分，平台总分仅 61 分；按检查项逐项真实加总为 87 分。
// 2026-09-14 与门店确认属设置错误特例，人工修正显示分。key=报告 rid（字符串），value=修正后百分制分。
const REPORT_SCORE_OVERRIDES = {
  '10000000423779': 87, // 广州海珠同创店 2026-07-23 CG 常规巡检（61→87）
};
function _scoreOverride(rid){
  if(rid == null) return null;
  const v = REPORT_SCORE_OVERRIDES[String(rid)];
  return (v == null) ? null : v;
}
// 供 aggregate.js loadRawMonth 调用：月文件 positions[*].cg 行 {rid, s, ...} 应用修正分，
// 使自定义区间聚合（门店均分/latestScore/报告行）与详情页口径一致。
function _applyReportScoreOverrides(payload){
  if(!payload || typeof payload !== 'object') return payload;
  const positions = payload.positions || {};
  for(const pk of Object.keys(positions)){
    const cg = (positions[pk] && positions[pk].cg) || [];
    for(const rep of cg){
      const ov = _scoreOverride(rep && rep.rid);
      if(ov != null && rep.s !== ov) rep.s = ov;
    }
  }
  return payload;
}

let appData = null;
// fix53：报告明细（免登录查看），键为 planType:reportId，值来自 data/reportDetails.json
let reportDetails = {};
// fix70：报告明细本身的"最近刷新时间"（双击 .bat 后更新），用于右上角
let reportDetailsGeneratedAt = null;
let unqData = null;
let aiTaskFilter = 'all';   // fix252：AI 慧检任务筛选（all/formal/test）
let unqLoadedAt = null;
let unqStoreRankType = 'all'; // all | cg | self | video
let unqStoreType = 'cg'; // cg | self | video | all
let unqItemCategory = '__all__';
let unqRegionFilter = '__all__';
let unqCategoryTopPosition = '__all__';
let unqPhotoCache = {};
let activePosFilter = '__all__';
// fix48：门店分数排名内的"区域二级筛选"（点了组别后再筛区域）
let selfRankRegionFilter = '__all__';
// fix238：区域汇总·门店自检 的报告类型筛选（全部/门店开店自检/打烊检查）
let selfRegionTypeFilter = '__all__';
let regularRankRegionFilter = '__all__';
let videoRankRegionFilter = '__all__';
let activeMainTab = 'overview';
// v2 精简：去掉 regionRanking / unqualifiedDetail 顶层 tab，三类巡检 tab 各 5 subtab
let activeSubTab = {overview:'', selfInspection:'selfRegions', regularInspection:'regularRegions', videoInspection:'videoRegions', aiInspection:'aiRegions'};
let selfTrendPeriod = '7';
let selfTrendGroupBy = 'region';  // 默认按区域看趋势（用户要求看各区域如直营组、刘浩区域）
let videoTrendPeriod = '7';
let videoTrendGroupBy = 'region';  // 视频巡检趋势默认按区域
let currentStart = '';
let currentEnd = '';
let videoProblemPos = '__all__';
let regionRankPeriod = {all:'thisWeek', regular:'thisWeek', self:'thisWeek', video:'thisWeek'};
let regionRankData = {all:{}, regular:{}, self:{}, video:{}};
const PERIOD_LABELS = {thisWeek:'本周', lastWeek:'上周', thisMonth:'本月', lastMonth:'上月'};

function $(id){ return document.getElementById(id); }
function html(s){ return (s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
function fmt(n){ return n===undefined||n===null?'-':n; }
function round(n, d=2){ const p=Math.pow(10,d); return Math.round((n||0)*p)/p; }
function scoreClass(s){ if(s>=90)return 'score-good'; if(s>=70)return 'score-mid'; return 'score-bad'; }
function rateClass(r){ if(r>=90)return 'rate-good'; if(r>=70)return 'rate-mid'; return 'rate-bad'; }

// v2 手动刷新报表：cache-busting 戳 + URL 拼接辅助（确保刷新时拿到最新 JSON，不读浏览器缓存）
let _refreshTs = 0;
// fix87：页面只展示本轮数据真正完成生成的时间，不再拿 reportDetails 的旧生成时间冒充。
let reportRefreshCompletedAt = null;
function cb(url){
  const t = _refreshTs || Date.now();
  return url + (url.includes('?') ? '&' : '?') + '_=' + t;
}

function setStatus(msg, type){
  const el = $('statusPill');
  el.textContent = msg;
  el.className = 'status-pill ' + (type||'');
}

/**
 * 构造慧运营报告详情页跳转 URL。
 * 真实格式（用户提供）：
 *   https://hyygray.ruipos.com/pollingReport?beFrom=常规报告详情&reportId=xxx&planType=CG&signId=yyy
 * planType: CG=常规巡检（QSC）, ZJ=门店自检
 *
 * 2026-08-28 通过与慧运营前端 JS 逆向比对确认的真实路由（app~5a11b65b.js 路由表
 * + cloudPolling~344e7fba 组件里的 $router.push 调用）：
 *   CG 常规巡检（QSC） → /pollingReport           ?beFrom=常规报告详情&reportId=&planType=CG&signId=
 *   ZX 专项巡检 → /specialpollingReport    ?beFrom=专项报告详情&reportId=&planType=ZX
 *   ZJ 门店自检 → /selfTestReport-details  ?beFrom=自检报告&planType=ZJ&reportId=   （无 signId）
 *   SP 视频巡检 → /videoReportDetails      ?beFrom=视频报告详情&reportId=
 * 其中 ZJ 详情页内部调用 /web/ri/report/info?reportId=&planType=ZJ，已实测返回 200。
 */
// 每种报告详情页真正依赖的主键参数：
//   CG → 必须同时传 reportId + signId（逆向 cloudPolling~4c591fb7.js 确认，
//         慧运营内部路由 this.$router.push({name:'pollingReport', query:{reportId, planType:'CG', signId}})）
//   ZJ → 只传 reportId（已实测 report/info?planType=ZJ&reportId= 可用）
const REPORT_ROUTES = {
  // 慧运营前端使用 history 模式（真实路径，非 /#/ 哈希路由）。
  // 之前误判为 hash 路由，导致链接变成 /#/pollingReport?... 而打不开；
  // 真实可用格式为用户实测： https://hyygray.ruipos.com/pollingReport?beFrom=常规报告详情&reportId=xxx&planType=CG&signId=yyy
  CG: {path:'/pollingReport',          beFrom:'常规报告详情', planType:'CG', idParam:'signId',  needsReportId:true },
  ZX: {path:'/specialpollingReport',   beFrom:'专项报告详情', planType:'ZX', idParam:'reportId', needsReportId:false},
  ZJ: {path:'/selfTestReport-details', beFrom:'自检报告',     planType:'ZJ', idParam:'reportId', needsReportId:false},
  SP: {path:'/videoReportDetails',     beFrom:'视频报告详情', planType:null, idParam:'reportId', needsReportId:false},
};

// 报告详情页域名必须和取数域名同源。
// 慧运营的灰度环境 hyygray.ruipos.com 与正式环境 zhyy.ruipos.com 数据不互通，
// 之前用了灰度域名，导致点开常规巡检（QSC）报告一律提示「报告不存在」。
// 默认生产环境前端域名；loadData 成功后会根据后端返回的 isGrey 覆盖为灰度/生产
let HYY_WEB_BASE = 'https://zhyy.ruipos.com';

function reportUrl(reportId, signId, planType){
  const pt = String(planType || 'CG').toUpperCase();
  const rt = REPORT_ROUTES[pt] || REPORT_ROUTES.CG;
  const id = rt.idParam === 'signId' ? (signId || reportId) : reportId;
  if(!id) return '';
  // 慧运营是哈希路由，直接访问 history 路径会返回 404；必须保留 /#/。
  let url = `${HYY_WEB_BASE}/#${rt.path}`
          + `?beFrom=${encodeURIComponent(rt.beFrom)}`;
  if(rt.idParam === 'signId' && rt.needsReportId && reportId){
    url += `&reportId=${encodeURIComponent(reportId)}`
         + `&${rt.idParam}=${encodeURIComponent(id)}`;
  } else {
    url += `&${rt.idParam}=${encodeURIComponent(id)}`;
  }
  if(rt.planType) url += `&planType=${encodeURIComponent(rt.planType)}`;
  return url;
}

function reportLink(item, label, planType){
  if(!item || !item.reportId) return '<span style="color:#999">无报告</span>';
  const pt = String(planType || item.planType || 'CG').toUpperCase();
  const rid = encodeURIComponent(String(item.reportId));
  const sid = encodeURIComponent(String(item.signId || ''));
  const sn = encodeURIComponent(item.storeName || item.store || '');
  const rg = encodeURIComponent(item.region || '');
  const rd = encodeURIComponent(item.reportDate || item.lastDate || item._date || '');
  const sc = (item.score != null) ? item.score : (item.avgScore != null ? item.avgScore : '');
  const ip = item.isPass === true ? 1 : (item.isPass === false ? 0 : -1);
  // fix75：调试日志（用户点视频巡检报告无反应时方便定位）
  //  上线后可去掉，但保留方便后续排查
  // fix53：改为仪表盘内弹窗查看，免登录；不再跳慧运营网页
  // fix62：把 signId 传给弹窗，便于「暂无明细」时给出「在慧运营后台打开」原报告链接
  // fix75：SP 报告点击后弹窗会显示"视频巡检无明细"提示 + 慧运营后台跳转按钮
  return `<a class="report-link" href="javascript:void(0)" onclick="event.stopPropagation();try{console.log('[reportLink]',{pt:'${pt}',rid:'${rid}',sn:'${sn}'});showReportDetail('${rid}','${sid}','${pt}','${sn}','${rg}','${rd}',${JSON.stringify(sc)},${ip})}catch(e){console.error('[reportLink] error',e);alert('打开报告失败：'+e.message)}">${html(label||'查看报告')}</a>`;
}

// fix53：报告明细弹窗（免登录查看）
function closeReportDetailModal(){
  $('reportDetailModal').classList.remove('active');
  // fix109m3：打开详情时会关掉外层清单弹窗(fix76)；返回时若之前有清单上下文则恢复显示
  const rm = $('regionModal');
  if(rm && window.__regionModalStack && window.__regionModalStack.length && ($('regionModalTable').innerHTML || '').trim()){
    rm.classList.add('active');
  }
}

// fix57：原始报告 UI 全面升级 —— 突出「问题点 + 现场照片 + 整改状态」
// 用户原始诉求：一眼看出问题在哪里、整改到哪一步；不只列名+分数。
function _pick(o, keys){ for(const k of keys){ if(o[k] != null && o[k] !== '') return o[k]; } return ''; }
function _pickResult(it){
  if(it.pass != null) return it.pass ? {ok:true, label:'合格'} : {ok:false, label:'不合格'};
  if(it.isPass != null) return it.isPass ? {ok:true, label:'合格'} : {ok:false, label:'不合格'};
  if(it.qualified != null) return it.qualified ? {ok:true, label:'合格'} : {ok:false, label:'不合格'};
  if(it.isQualified != null) return it.isQualified ? {ok:true, label:'合格'} : {ok:false, label:'不合格'};
  if(it.result != null){
    const r = String(it.result);
    return {ok: r.includes('合格')||r.includes('通过'), label: r};
  }
  if(it.status != null){
    const r = String(it.status);
    return {ok: r.includes('合格')||r.includes('通过'), label: r};
  }
  if(it.resultStatus != null) return {ok:null, label: String(it.resultStatus)};
  return {ok:null, label:''};
}
// 提取照片 URL 列表（兼容多种字段命名）
function _pickPhotos(it){
  const cands = [
    it.pictures, it.pictureList, it.photos, it.photoList, it.images,
    it.imageList, it.imgs, it.attachments, it.attachList, it.files,
    it.checkPics, it.problemPics, it.itemPics, it.picList, it.pics,
  ];
  for(const c of cands){
    if(Array.isArray(c) && c.length){
      return c.map(p => (typeof p === 'string') ? p : (p.url || p.src || p.path || p.fileUrl || p.imageUrl || ''))
              .filter(Boolean);
    }
  }
  if(typeof it === 'object'){
    // 单图情况
    const single = it.picUrl || it.imageUrl || it.photo || it.picture;
    if (single) return [typeof single === 'string' ? single : (single.url || single.src || '')];
  }
  return [];
}
// 图片域名兜底（HYY 图片域名前缀）
const _HYY_IMG_BASE = 'https://testhyy.ruipos.com/';
function _absImgUrl(u){
  if(!u) return '';
  const s = String(u);
  if(/^https?:\/\//i.test(s)) return s;
  // 去掉开头的 /
  return _HYY_IMG_BASE + s.replace(/^\/+/, '');
}

function _reportScoreScale(raw){
  // 慧运营接口把模板分值放大返回：QSC 模板 1 分会返回 100，2 分会返回 200。
  // 模板设置里的「报告得分=换算成百分制」，所以展示时统一还原为模板分值。
  const templateScore = Number(raw && raw.templateScore);
  if(templateScore >= 1000) return 100;
  if(templateScore >= 100) return 100;
  return 1;
}
function _numScore(v){
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function _isTrueFlag(v){
  return v === true || v === 1 || v === '1' || v === 'true' || v === 'True';
}
function _fmtScore(v){
  if(v == null || !Number.isFinite(Number(v))) return '-';
  const n = Number(v);
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}
function _renderReportItemTable(name, arr, opts){
  opts = opts || {};
  // fix73：如果 arr 元素有 itemList 子数组（ZJ 自检报告 categoryList[].itemList[] 结构），
  // 按 cat 分组渲染（cat 头部 + 内部 itemList 表格）
  if(Array.isArray(arr) && arr.length && arr[0] && Array.isArray(arr[0].itemList)){
    let out = `<div class="rd-sec"><div class="rd-sec-h">${html(name)}（共 ${arr.length} 类目）</div>`;
    for(const cat of arr.slice(0, 30)){
      const cname = cat.categoryName || cat.name || '未命名';
      const items = cat.itemList || [];
      const catScore = _numScore(cat.categoryScore);
      const catScoreText = opts.normalizeScore && catScore != null && Number(opts.scoreDivisor) > 1
        ? ` · 得分 ${_fmtScore(catScore / Number(opts.scoreDivisor))}` : '';
      out += `<div style="margin:8px 0 4px;font-weight:600">📂 ${html(cname)}（${items.length} 项${catScoreText}）</div>`;
      out += _renderReportItemTable(cname, items, opts);
    }
    return out + '</div>';
  }
  let out = `<div class="rd-sec"><div class="rd-sec-h">${html(name)}（共 ${arr.length} 项）</div>`;
  // fix288：自检报告在「问题点」后面加一列「自检人」（报告级字段，整份报告同值）
  const checker = opts.selfChecker || '';
  out += `<table class="rank rd-detail"><thead><tr><th style="width:24%">检查项</th><th style="width:10%">类别</th><th style="width:8%">${opts.weighted100 ? '得分 / 满分' : '得分'}</th><th style="width:10%">结果</th><th>问题点 / 说明 / 现场照片</th>${checker ? '<th style="width:12%">自检人</th>' : ''}</tr></thead><tbody>`;
  for(const it of arr.slice(0,300)){
    if(!it || typeof it !== 'object') continue;
    const nm = _pick(it, ['title','name','itemName','checkName','contentName','checkItem','checkItemName','itemTitle','pointName','subject','item','checkPointName','pointContent']);
    const cat = _pick(it, ['category','categoryName','itemCategory','type','bigCategory','bigCategoryName','smallCategory','smallCategoryName','sortName','checkPointCategory','checkTypeName']);
    const rawSc = _pick(it, ['score','itemScore','scoreValue','pointScore','realScore','actualScore','point','itemPoint','deductScore']);
    // fix174：老批次 CG 报告的 realScore 字段存在漏填（合格项 realScore=0 而 score=满分），
    // 实测全量组合中 score 字段 100% 正确（合格=满分、不合格=0/部分分），
    // 因此「实际得分」统一改为 score 优先、realScore 兜底，避免合格项被显示成 0 分。
    const actualSc = _numScore(_pick(it, ['score','realScore','actualScore','itemScore']));
    const maxSc = _numScore(_pick(it, ['passedScore','maxScore','fullScore','score','itemScore']));
    const divisor = Number(opts.scoreDivisor) > 0 ? Number(opts.scoreDivisor) : 1;
    // 自检明细接口把项目分值放大 100 倍（1000=10分、2000=20分），
    // 与常规巡检的权重还原共用 scoreDivisor，但自检只展示实际“得分”这一列，
    // 不把原始放大值漏到普通明细渲染里。
    const normalizeScore = opts.normalizeScore === true && divisor > 1;
    const displayRawSc = _numScore(rawSc);
    const displaySc = normalizeScore && displayRawSc != null ? displayRawSc / divisor : displayRawSc;
    const scv = (opts.unreviewed && _numScore(_pick(it, ['realScore','actualScore','score','itemScore'])) == null)
      ? '未点评'
      : (opts.weighted100 && (actualSc != null || maxSc != null)
      ? `${_fmtScore(actualSc == null ? null : actualSc / divisor)} / ${_fmtScore(maxSc == null ? null : maxSc / divisor)}`
      : _fmtScore(displaySc));
    const res = _pickResult(it);
    if(opts.unreviewed && !res.label) res.label = '未点评';
    // 慧运营常规巡检报告的“问题描述”实际字段通常是 disQualifiedDesc；
    // 直营组等批次不会写入 description/problemDesc，漏掉该字段就会出现“不合格但问题点为空”。
    const note = _pick(it, ['disQualifiedDesc','disqualifyDesc','unqualifiedDesc','issueDescription','problemDescription','remark','note','desc','description','comment','reason','problemDesc','problem','remarkInfo','content','checkContent']);
    const rect = _pick(it, ['rectifyStatus','rectStatus','rectificationStatus','rectifyState','handleStatus','processingStatus','isRectified']);
    const photos = _pickPhotos(it);
    // 不合格项高亮
    const rowCls = (res.ok === false) ? ' class="rd-fail"' : '';
    const resultHtml = res.label
      ? (res.ok === false
          ? `<span class="badge-no">${html(res.label)}</span>`
          : (res.ok === true ? `<span class="badge-ok">${html(res.label)}</span>` : `<span class="badge-mid">${html(res.label)}</span>`))
      : '-';
    // 整改状态徽章
    let rectHtml = '';
    if(rect){
      const r = String(rect);
      const isDone = r.includes('已') && (r.includes('整改') || r.includes('完成'));
      const isWait = r.includes('待') || r.includes('未整改');
      const cls = isDone ? 'badge-ok' : (isWait ? 'badge-no' : 'badge-mid');
      rectHtml = ` <span class="${cls}">${html(r)}</span>`;
    }
    // 照片缩略图墙
    let photosHtml = '';
    if(photos.length){
      const absPhotos = photos.slice(0,6).map(p => _absImgUrl(p)).filter(Boolean);
      photosHtml = '<div class="rd-photos">' + absPhotos.map(u =>
        `<a href="${html(String(u).split('?')[0])}" target="_blank" rel="noopener" onclick="event.stopPropagation()"><img src="${html(u)}" loading="lazy" onerror="this.parentNode.style.display=\\'none\\'" alt="现场照片"/></a>`
      ).join('') + (photos.length > 6 ? `<span class="rd-photo-more">+${photos.length-6}</span>` : '') + '</div>';
    }
    // 不合格项问题点说明（标红）
    const noteHtml = (res.ok === false && note)
      ? `<div class="rd-problem">⚠ ${html(String(note))}</div>`
      : (note ? `<div class="rd-note">${html(String(note))}</div>` : '');
    out += `<tr${rowCls}><td>${html(String(nm||'-'))}</td><td>${html(String(cat||'-'))}</td><td>${html(String(scv===''?'':scv))}</td><td>${resultHtml}${rectHtml}</td><td>${noteHtml}${photosHtml}</td>${checker ? `<td style="font-size:12px;color:#555">${html(checker)}</td>` : ''}</tr>`;
  }
  out += `</tbody></table></div>`;
  return out;
}
function _renderReportKv(raw){
  const skip = new Set(['success','error','cachedAt','meta','details','raw','endpoint','planType','reportId','signId','rectifications','token','_renderForm','_cgNormalized','userOrganizeId','storeId','userId','isExpiredCorrected','isStoreEmployee','shouldBeRectified','shouldCorrected','realCorrected','isCorrected','highlightDesc','levelName','storeType','transTo100pts','roleNmae','fullName','orgName']);
  // fix101：SP/VIDEO 报告字段中文映射，让弹窗更直观
  const CN = {
    template:'巡检模板', score:'巡检得分', templateScore:'模板满分', passScore:'合格分',
    isPass:'合格判定', employeeName:'巡检人员', inspectionTime:'巡检时长',
    reportDate:'报告日期', created:'创建时间', submitted:'提交时间',
    createdTZ:'创建时区', submittedTZ:'提交时区', remarks:'备注', summary:'总结',
    rectificationCompleted:'整改完成', orgName:'组织路径'
  };
  const rows = [];
  for(const [k,v] of Object.entries(raw)){
    if(skip.has(k)) continue;
    if(v && typeof v === 'object') continue;
    if(v === '' || v == null) continue;
    rows.push([k, v]);
  }
  if(!rows.length){
    return `<details class="rd-raw"><summary>原始明细数据（调试用）</summary><pre>${html(JSON.stringify(raw, null, 2))}</pre></details>`;
  }
  let out = `<div class="rd-sec"><div class="rd-sec-h">报告信息</div><table class="rank rd-detail"><tbody>`;
  for(const [k,v] of rows){
    const label = CN[k] || k;
    let displayVal = v;
    if(k === 'isPass') displayVal = (Number(v) === 1 || v === true) ? '合格' : (Number(v) === 0 ? '不合格' : v);
    if(k === 'rectificationCompleted') displayVal = (Number(v) === 1) ? '已完成' : (Number(v) === 0 ? '未完成' : v);
    out += `<tr><td class="rd-k">${html(String(label))}</td><td>${html(String(displayVal==null?'':displayVal))}</td></tr>`;
  }
  out += `</tbody></table></div>`;
  return out;
}
function _looksLikeCgRaw(raw){
  if(!raw || !Array.isArray(raw.categoryList)) return false;
  // 常规巡检 QSC 的接口字段在不同组织/报告批次并不完全一致：
  // 直营组有一批报告返回 templateScore=100、transTo100pts=true，
  // 但检查项分值仍是 100/200/300 的放大值。不能只靠 templateScore 判断，
  // 否则会退回普通表格，把每个项目误显示成 100 分。
  if(raw._cgNormalized || Number(raw.templateScore) >= 1000 || raw.transTo100pts === false) return true;
  const itemCount = raw.categoryList.reduce((n, c) => n + (Array.isArray(c && c.itemList) ? c.itemList.length : 0), 0);
  const hasScaledWeight = raw.categoryList.some(c => (c.itemList || []).some(it => {
    const v = Number(it && (it.passedScore != null ? it.passedScore : it.score));
    return Number.isFinite(v) && v > 10;
  }));
  return Number(raw.itemSum) >= 30 || (itemCount >= 30 && hasScaledWeight);
}
function renderReportRaw(raw){
  if(!raw || typeof raw !== 'object') return '';
  // fix109n：门店自检等报告存在"未点评"状态（门店已提交、负责人未点评），
  // 接口返回 evaluated=null / score='未点评'，检查项 itemScore/result 全空 →
  // 前端曾显示成误导性的 0 分和 "-"，这里识别后统一展示"未点评"。
  // fix113：evaluated 字段只有门店自检(ZJ)接口才返回；CG/SP 报告没有该字段，
  // 若参与判断会把所有常规/视频巡检报告误判成"未点评"（如佳润 9-04 CG 93 分被遮挡）。
  // 判法：raw 里确实存在 evaluated 属性（ZJ 特征）才参与判断；其余类型必须看到明确"未点评"字样。
  const hasEvaluatedField = raw && Object.prototype.hasOwnProperty.call(raw, 'evaluated');
  const explicitUnreviewed = raw.score === '未点评' || raw.isPassString === '未点评';
  const unreviewed = explicitUnreviewed || (hasEvaluatedField && raw.evaluated == null);
  // 苍井 CG 常规巡检 QSC：不同批次可能返回不同 templateScore，
  // 统一由结构识别后进入按真实权重渲染。
  if(_looksLikeCgRaw(raw)) return renderReportRawCG(raw);
  // 门店自检（ZJ）：报告总分已经是百分制，但分类/检查项分值仍按 100 倍返回，
  // 例如 1000=10 分、2000=20 分。进入普通表格前统一除以 100。
  if(Array.isArray(raw.categoryList)){
    const itemCount = raw.categoryList.reduce((n, c) => n + ((c && c.itemList) || []).length, 0);
    const hasScaledItems = raw.categoryList.some(c => (c.itemList || []).some(it => {
      const v = Number(it && (it.realScore != null ? it.realScore : (it.score != null ? it.score : it.passedScore)));
      return Number.isFinite(v) && v > 100;
    }));
    // ZJ 明细通常只有 3~7 项，且部分批次没有返回 transTo100pts；
    // 用“小项目数 + 100 倍分值”识别，避免再把 1000/2000 原样显示。
    const looksLikeSelf = itemCount > 0 && itemCount <= 20 && hasScaledItems
      && (Number(raw.templateScore) === 100 || raw.itemSum == null || Number(raw.itemSum) <= 20);
    if(looksLikeSelf){
      // fix288：自检人 = 提交人 + 组织路径末段（如「刘泽维-苍井食堂-厨房」）
      let selfChecker = String(raw.creatorName || '').trim();
      const linkParts = String(raw.creatorNameLink || '').split('/').map(s=>s.trim()).filter(s => s && s !== '总经办' && s !== '加盟服务部');
      if(linkParts.length) selfChecker = (selfChecker ? selfChecker + '-' : '') + linkParts.join('-');
      let out2 = unreviewed ? `<div class="placeholder-box" style="color:#8a6d3b">该报告门店已提交、但负责人<b>未点评</b>，所以各项暂无得分/结果（非数据缺失）。</div>` : '';
      return out2 + _renderReportItemTable('报告明细', raw.categoryList, {normalizeScore:true, scoreDivisor:100, unreviewed, selfChecker});
    }
  }
  // 单列数组：直接当明细行
  if(Array.isArray(raw)) return _renderReportItemTable('报告明细', raw);
  // 对象：优先找已知明细列表字段
  const LIST_KEYS = ['categoryList','items','details','itemList','checkItems','reportItems',
                     'list','categorys','problems','evaluateItems','checkList','itemDetails',
                     'checkPoints','questionList','contentList','subItems','reportDetailList',
                     'checkPointList','checkItemList','inspectItems','inspectItemList',
                     'itemDetailList','problemList','reportDetailVoList','detailList',
                     'checkResultList','resultItemList','checkContentList','problemItems',
                     'problemItemList','evaluationList','evaluateList','checkVoList'];
  let foundSections = [];
  const seenSigs = new Set();
  for(const k of LIST_KEYS){
    if(Array.isArray(raw[k]) && raw[k].length){
      // 同一份明细可能存了多个字段名（如 itemList/checkItems/evaluateItems），按内容签名去重，只渲染一次
      let sig = null;
      try{ sig = JSON.stringify(raw[k]); }catch(e){ sig = null; }
      if(sig && seenSigs.has(sig)) continue;
      if(sig) seenSigs.add(sig);
      foundSections.push([k, raw[k]]);
    }
  }
  if(foundSections.length){
    return foundSections.map(([k,arr]) => _renderReportItemTable(k, arr)).join('');
  }
  // 没有已知列表字段 -> 渲染成「报告信息」键值表（不再丢成裸 JSON）
  return _renderReportKv(raw);
}

// CG 报告明细（苍井常规巡检 QSC）：分类 → 检查项，带得分 / 合格判定 / 不合格说明 / 现场照片
function _cgQualified(it){
  const v = it.isQualified;
  return v === true || v === 'true' || v === 1 || v === '1' || v === 'True';
}

// fix78：AI 慧检报告明细（端点 /statRi/web/ai/audit/report/detail；itemList 含 description+attachmentList[]）
// 视觉对照慧运营 SPA 详情页：巡检项 + 项目分值 + 巡检结果 + 合格分值 + 不合格说明 + 现场照片
function _absCjssImg(rel){
  if(!rel) return '';
  const s = String(rel);
  if(/^https?:/i.test(s)) return s;  // 已是绝对地址
  // AI 视频巡检报告的图片走 testhyy bucket（实测可裸访问，200 OK）
  const OSS = 'https://testhyy.oss-cn-shanghai.aliyuncs.com/';
  return OSS + s.replace(/^\/+/, '');
}
function _aiQualified(it){
  // AI 报告 result: 1=合格 0=不合格；resultName 中文（兜底判定）
  if(it.result != null) return Number(it.result) === 1;
  const rn = String(it.resultName || '');
  return rn.includes('合格') && !rn.includes('不合');
}
// fix260：把 AI 检查项 standard 里的「评分标准/合格标准/不合格情况」三段说明渲染出来
// 慧运营原始报告 standard 形如：图片内容和检测对象：…\n\n合格标准：…\n\n不合格情况：…
function _aiStandardHtml(standard){
  const s = String(standard || '').trim();
  if(!s) return '';
  const defs = [
    {re:/^图片内容和检测对象[：:]?/, tag:'评分标准', cls:'std-score'},
    {re:/^合格标准[：:]?/,           tag:'合格标准', cls:'std-pass'},
    {re:/^不合格情况[：:]?/,         tag:'不合格情况', cls:'std-fail'},
  ];
  const parts = s.split(/\n{2,}/).map(x=>x.trim()).filter(Boolean);
  let out = `<div class="rd-ai-standard" style="margin:6px 0 8px;padding:8px 10px;background:#f7f8fa;border-radius:6px;font-size:12px;line-height:1.7;color:#4a5366">`;
  for(const p of parts){
    let hit = null;
    for(const d of defs){ const m = p.match(d.re); if(m){ hit = {d, body: p.slice(m[0].length).trim()}; break; } }
    if(hit){
      const color = hit.d.cls==='std-pass' ? '#1a9e5c' : (hit.d.cls==='std-fail' ? '#e0342f' : '#186BEB');
      out += `<div style="margin:2px 0"><span style="display:inline-block;color:${color};font-weight:600;margin-right:6px">${hit.d.tag}：</span><span>${html(hit.body)}</span></div>`;
    }else{
      out += `<div style="margin:2px 0">${html(p)}</div>`;
    }
  }
  out += `</div>`;
  return out;
}
function renderReportRawAI(raw){
  const items = Array.isArray(raw.itemList) ? raw.itemList : [];
  let out = '';
  // 报告头
  const totalScore = (typeof raw.totalScore === 'number') ? raw.totalScore : null;
  const totalN = items.length;
  const qualifiedN = items.filter(_aiQualified).length;
  if(totalScore != null || totalN || raw.taskName || raw.reportTime){
    const allPass = totalN > 0 && qualifiedN === totalN;
    out += `<div class="rd-basic" style="margin-bottom:10px">`;
    if(raw.storeName) out += `<div class="rd-row" style="font-size:15px"><span>门店</span><b>${html(String(raw.storeName))}</b></div>`;
    if(totalScore != null) out += `<div class="rd-row"><span>报告总分</span><b style="color:${allPass?'#1a9e5c':'#e0342f'};font-size:18px">${totalScore}</b>${totalN?`<span style="color:#888;font-size:12px;margin-left:6px">检查项 ${qualifiedN}/${totalN} 合格</span>`:''}</div>`;
    if(raw.taskName) out += `<div class="rd-row"><span>所属任务</span><b>${html(String(raw.taskName))}</b></div>`;
    if(raw.reportTime) out += `<div class="rd-row"><span>报告时间</span><b>${html(String(raw.reportTime))}</b></div>`;
    out += `</div>`;
  }
  if(!items.length){
    out += `<div class="placeholder-box">该 AI 慧检报告未返回明细项。</div>`;
    return out;
  }
  // 项级别：合格徽章 / 不合格徽章 / 项目分值 / 巡检结果 / 问题描述 / 现场照片
  for(const it of items){
    const name = it.itemName || `项目 ${it.itemId}`;
    const score = (it.itemScore != null) ? Number(it.itemScore) : 0;
    const pass = _aiQualified(it);
    const headCls = pass ? 'rd-cat-h' : 'rd-cat-h rd-cat-fail';
    out += `<div class="rd-cat">`;
    out += `<div class="${headCls}">📌 ${html(name)} <span class="rd-cat-sub">（满分 ${score}）</span>`;
    out += pass ? ` <span class="badge-ok">合格</span>` : ` <span class="badge-no">${html(String(it.resultName||'不合格'))}</span>`;
    out += `</div>`;
    // fix260：评分标准 / 合格标准 / 不合格情况（来自 standard）
    const stdHtml = _aiStandardHtml(it.standard);
    if(stdHtml) out += stdHtml;
    // 不合格描述
    const desc = String(it.descText || '').trim();
    if(desc){
      out += `<div class="rd-note" style="margin:6px 0"><b>问题描述：</b>${html(desc)}</div>`;
    }
    // 现场照片
    const atts = Array.isArray(it.attachmentList) ? it.attachmentList : [];
    if(atts.length){
      out += `<div class="rd-photos" style="display:flex;gap:8px;flex-wrap:wrap;margin:6px 0">`;
      for(const a of atts.slice(0,8)){
        const url = _absCjssImg(a.imageUrl || '');
        if(!url) continue;
        const t = a.captureTime || '';
        out += `<a href="${html(url)}" target="_blank" rel="noopener noreferrer" title="${html(t)}">
          <img src="${html(url)}" referrerpolicy="no-referrer" loading="lazy" style="width:120px;height:120px;object-fit:cover;border-radius:6px;border:1px solid #e0e0e0;background:#f5f6f8">
        </a>`;
      }
      if(atts.length > 8) out += `<span style="color:#888;font-size:12px;align-self:center">+${atts.length-8} 张</span>`;
      out += `</div>`;
    } else {
      out += `<div class="rd-note" style="margin:6px 0;color:#888;font-size:12px">（无现场照片）</div>`;
    }
    out += `</div>`;
  }
  return out;
}

function _cgScoreSummary(raw){
  if(!raw || typeof raw !== 'object') return {max: null, actual: null, divisor: 1, cats: []};
  // notcategoryList 是「不合格项索引」，其中的项目已经包含在 categoryList，
  // 不能与 categoryList 相加，否则直营组会被重复计算成满分 117 分。
  const cats = Array.isArray(raw.categoryList) && raw.categoryList.length
    ? raw.categoryList : (raw.notcategoryList || []);
  const divisor = _reportScoreScale(raw);
  let max = 0, actual = 0;
  for(const c of cats){
    for(const it of (c.itemList || [])){
      const itemMax = _numScore(it.passedScore != null ? it.passedScore : it.score);
      // fix174：score 优先（老批次 realScore 漏填为 0），与逐项展示口径一致
      const itemActual = _numScore(it.score != null ? it.score : it.realScore);
      if(itemMax != null) max += itemMax / divisor;
      if(itemActual != null) actual += itemActual / divisor;
    }
  }
  return {max, actual, divisor, cats};
}
function renderReportRawCG(raw){
  let out = '';
  // QSC 模板设置明确为「换算成百分制」，项目分值合计 100；接口把分值放大 100 倍。
  const summary = _cgScoreSummary(raw);
  const divisor = summary.divisor;
  const catsAll = summary.cats;
  const totalAll = summary.max;
  const totalActual = summary.actual;
  const pass = raw.isPassString;
  // fix176：报告总分以平台官方分（raw.score，已是百分制显示值，实测 7/23 报告=61 与 App/榜单一致）为准，
  // 与榜单完全同口径；totalActual（逐项按 score 加总）仅作明细口径，两者有差异时加注说明。
  const officialRaw = _numScore(raw.score);
  const officialActual = officialRaw != null ? officialRaw : null;
  // fix177：特殊报告人工修正分优先（设置错误特例，全站统一口径）
  const scoreOv = _scoreOverride(raw.reportId);
  const shownActual = scoreOv != null ? scoreOv : (officialActual != null ? officialActual : totalActual);
  if(totalAll || pass || raw.templateName){
    out += `<div class="rd-basic" style="margin-bottom:10px">`;
    out += `<div class="rd-row"><span>报告总分</span><b>（满分 ${_fmtScore(totalAll)} / 实际得分 ${_fmtScore(shownActual)}）</b></div>`;
    if(scoreOv != null){
      out += `<div class="rd-note" style="color:#999">注：平台原始总分为 ${_fmtScore(officialActual)} 分（当时模板设置失误，部分合格项未记录得分），经确认按检查项逐项加总修正显示为 ${_fmtScore(scoreOv)} 分。</div>`;
    } else if(officialActual != null && totalActual != null && Math.abs(officialActual - totalActual) > 0.5){
      out += `<div class="rd-note" style="color:#999">注：按检查项逐项加总为 ${_fmtScore(totalActual)} 分，与平台总分不同——老批次报告平台未记录部分合格项得分，以平台总分为准。</div>`;
    }
    if(pass) out += `<div class="rd-row"><span>巡检判定</span><b>${html(String(pass))}</b></div>`;
    if(raw.templateName) out += `<div class="rd-row"><span>巡检模板</span><b>${html(String(raw.templateName))}</b></div>`;
    out += `</div>`;
  }
  // 总结分析
  if(Array.isArray(raw.summaryList) && raw.summaryList.length){
    out += `<div class="rd-sec"><div class="rd-sec-h">总结分析</div>`;
    for(const s of raw.summaryList){
      const t = s.title || ''; const c = s.content || '';
      if(t || c) out += `<div class="rd-note">${t?`<b>${html(t)}：</b>`:''}${html(c)||'（未填写）'}</div>`;
    }
    out += `</div>`;
  }
  // 分类 → 检查项
  if(!catsAll.length){
    out += `<div class="placeholder-box">该报告未返回分类明细。</div>`;
    return out;
  }
  for(const cat of catsAll){
    const name = cat.categoryName || '未命名分类';
    const items = cat.itemList || [];
    // 按 QSC 项目权重汇总，不再把每个检查项当成 1 分。
    let catMax = 0, catActual = 0;
    for(const it of items){
      const max = _numScore(it.passedScore != null ? it.passedScore : it.score);
      // fix174：score 优先（老批次 realScore 漏填为 0）
      const actual = _numScore(it.score != null ? it.score : it.realScore);
      if(max != null) catMax += max / divisor;
      if(actual != null) catActual += actual / divisor;
    }
    const failN = items.filter(it => !_cgQualified(it)).length;
    const headCls = failN ? 'rd-cat-h rd-cat-fail' : 'rd-cat-h';
    out += `<div class="rd-cat">`;
    out += `<div class="${headCls}">📂 ${html(name)} <span class="rd-cat-sub">（满分 ${_fmtScore(catMax)} / 实际得分 ${_fmtScore(catActual)}）</span>`;
    if(failN) out += ` <span class="badge-no">${failN} 项不合格</span>`;
    out += `</div>`;
    if(items.length) out += _renderReportItemTable(name, items, {weighted100:true, scoreDivisor:divisor});
    out += `</div>`;
  }
  return out;
}

// fix57：整改单表格加上「问题照片」「整改前后对比」缩略图列
function renderRectifications(rects){
  if(!Array.isArray(rects) || !rects.length) return '';
  let rows = '';
  for(const r of rects.slice(0, 100)){
    if(!r || typeof r !== 'object') continue;
    const desc = _pick(r, ['description','desc','problemDesc','problem','content','rectifyContent','requireContent']);
    const point = _pick(r, ['checkPoint','checkPointName','checkpoint','pointName']);
    const rel = _pick(r, ['relInspectItem','inspectItem','relItem','itemName','checkItem']);
    const status = _pick(r, ['status','rectifyStatus','rectStatus','rectificationStatus','state','handleStatus','processingStatus']);
    const source = _pick(r, ['source','sourceName','rectifySource']);
    const related = _pick(r, ['relatedReport','reportName','reportTitle','reportId']);
    const owner = _pick(r, ['owner','rectifyUser','responsibleUser','dutyUser','responsible','rectifyPerson']);
    const deadline = _pick(r, ['deadline','rectifyDeadline','requireDeadline','limitDate','finishDate']);
    const photos = _pickPhotos(r);
    let statusHtml = '-';
    if(status){
      const s = String(status);
      const isDone = s.includes('已') && (s.includes('整改') || s.includes('完成'));
      const isWait = s.includes('待') || s.includes('未');
      const cls = isDone ? 'badge-ok' : (isWait ? 'badge-no' : 'badge-mid');
      statusHtml = `<span class="${cls}">${html(s)}</span>`;
    }
    let photosHtml = '';
    if(photos.length){
      const abs = photos.slice(0,4).map(p => _absImgUrl(p)).filter(Boolean);
      photosHtml = '<div class="rd-photos rd-photos-sm">' + abs.map(u =>
        `<a href="${html(String(u).split('?')[0])}" target="_blank" rel="noopener" onclick="event.stopPropagation()"><img src="${html(u)}" loading="lazy" onerror="this.parentNode.style.display=\\'none\\'" alt="整改照片"/></a>`
      ).join('') + '</div>';
    }
    rows += `<tr>
      <td>${html(String(desc||'-'))}</td>
      <td>${html(String(point||'-'))}</td>
      <td>${html(String(rel||'-'))}</td>
      <td>${statusHtml}</td>
      <td>${html(String(owner||'-'))}</td>
      <td>${html(String(deadline||'-'))}</td>
      <td>${html(String(source||'-'))}</td>
      <td>${photosHtml || html(String(related||'-'))}</td>
    </tr>`;
  }
  if(!rows) return '';
  return `<h4 class="rd-h">关联整改单（共 ${rects.length} 条）</h4>
    <table class="rank rd-detail"><thead><tr>
      <th>问题描述</th><th>检查要点</th><th>关联巡检项</th><th>整改状态</th><th>责任人</th><th>整改期限</th><th>来源</th><th>现场照片 / 相关报告</th>
    </tr></thead><tbody>${rows}</tbody></table>`;
}

// fix109s：统一收尾——写内容、设标题、关外层弹窗、激活报告详情弹窗。
//   之前「未点评」分支直接 return 字符串，跳过了写 DOM 的收尾代码，
//   导致懒加载递归后弹窗永远停留在「正在读取…」。
function _finishReportDetail(body, sn){
  $('reportDetailBody').innerHTML = body;
  $('reportDetailTitle').textContent = `${html(sn || '门店')} · 报告详情`;
  ['regionModal','unqItemModal'].forEach(id=>{ const m = $(id); if(m && m.classList.contains('active')) m.classList.remove('active'); if(m && m.style && m.style.display === 'flex') m.style.display = 'none'; });
  $('reportDetailModal').classList.add('active');
}

function showReportDetail(ridEnc, sidEnc, pt, snEnc, rgEnc, rdEnc, sc, ip){
  // fix137：记录当前弹窗状态，供「分享本视图」把弹窗内容编码进链接
  try{
    $('reportDetailModal').dataset.share = JSON.stringify({m:'report', a:[ridEnc, sidEnc, pt||'', snEnc, rgEnc, rdEnc, (sc==null?'':sc), (ip==null?'':ip)]});
  }catch(e){}
  const rid = decodeURIComponent(ridEnc || '');
  const sid = decodeURIComponent(sidEnc || '');
  const sn = decodeURIComponent(snEnc || '');
  const rg = decodeURIComponent(rgEnc || '');
  const rd = decodeURIComponent(rdEnc || '');
  // fix78：AI 报告新 planType=AI，先按调用方传的 pt 找，缺失时按 AI:/SP:回退
  const candidates = [(pt || 'CG') + ':' + rid, 'AI:' + rid, 'SP:' + rid];
  let det = null, foundKey = '';
  // fix79：reportDetails 实际是 {success, generatedAt, source, details:{...}} 嵌套结构，
  //   顶层没有明细键；同时要兼容旧版（直接是字典）以防以后又改回
  const rdMap = (reportDetails && reportDetails.details) ? reportDetails.details : reportDetails;
  // fix98：只有带真实 raw 的条目才算命中——旧管线残留的 VIDEO: 键往往 raw=null 且只有
  //   error（如 "no_data_or_endpoint"），直接命中会让弹窗停在「云端暂未抓取到」或
  //   渲染扁平元数据，永远不会触发按需加载的 SP_ 单文件。跳过它们走懒加载兜底。
  for(const k of candidates){
    const e = rdMap && rdMap[k];
    if(e && (e.raw || (!e.error && e.reportId != null))){ det = e; foundKey = k; break; }
  }
  const effectivePt = det ? (foundKey.split(':')[0] || pt) : (pt || 'CG');
  const planLabel = {CG:'常规巡检（QSC）', ZJ:'门店自检', SP:'视频巡检', AI:'AI 慧检（视频巡检）'}[effectivePt] || effectivePt;
  let body = '';
  body += `<div class="rd-basic">`;
  body += `<div class="rd-row"><span>门店</span><b>${html(sn || '-')}</b></div>`;
  body += `<div class="rd-row"><span>区域</span><b>${html(rg || '-')}</b></div>`;
  body += `<div class="rd-row"><span>计划类型</span><b>${html(planLabel)}</b></div>`;
  // fix115：列表没带日期时，从明细 raw 里补（AI 接口真实字段是 reportTime；其它类型试 reportDate/date）
  const detDate = det && det.raw ? (det.raw.reportTime || det.raw.reportDate || det.raw.date || '') : '';
  body += `<div class="rd-row"><span>报告日期</span><b>${html(rd || String(detDate).slice(0, 10) || '-')}</b></div>`;
  // fix176：CG 报告顶部与榜单/App 同口径——优先用平台官方总分（raw.score，已是百分制，
  // 实测不随检查项 ×100 放大），官方分缺失时才退回逐项重算值；
  // 不再无条件用重算值顶掉列表分（避免榜单 61 vs 详情 87 两套口径打架）。
  let headerScore = sc;
  // fix177：特殊报告人工修正分优先（设置错误特例，与详情报告总分/列表口径统一）
  const scoreOvHdr = _scoreOverride(rid);
  if(scoreOvHdr != null){
    headerScore = scoreOvHdr;
  } else if(det && det.raw && _looksLikeCgRaw(det.raw)){
    const cgSummary = _cgScoreSummary(det.raw);
    const offRaw = _numScore(det.raw.score);
    if(offRaw != null) headerScore = offRaw;
    else if(cgSummary.actual != null) headerScore = cgSummary.actual;
  } else if(det && det.raw && Array.isArray(det.raw.categoryList) && det.raw.transTo100pts === true){
    // 门店自检报告头部的 score 已经是百分制；只修正文档明细中的 100 倍项目分值。
    const selfScore = _numScore(det.raw.score);
    if(selfScore != null) headerScore = selfScore;
  }
  // fix109o：门店自检两环节——门店自评提交（列表100分=自评分）→ 负责人点评复核。
  //   evaluated=null 时报告未复核，头部要标明"门店自评、待点评"，避免用户误解为已确认的100分。
  // fix113：evaluated 只有 ZJ 接口才有——raw 里存在该属性才参与判断（同 renderReportRaw 的修正）
  const zjUnreviewed = !!(det && det.raw && (
    det.raw.score === '未点评' || det.raw.isPassString === '未点评'
    || (Object.prototype.hasOwnProperty.call(det.raw, 'evaluated') && det.raw.evaluated == null)));
  if(zjUnreviewed){
    // fix109q：未点评的报告只输出一套口径——与列表一致显示「未点评」，
    // 不再展示门店自评分/合格徽章，避免"100分+待复核"与"未点评"两套标准并存引起歧义。
    // fix109s：改走统一收尾（写 DOM + 激活弹窗），不再提前 return 跳过 DOM 写入。
    body += `<div class="rd-row"><span>总得分</span><b style="color:#999">未点评</b></div>`;
    body += `<div class="rd-row"><span>判定</span><b style="color:#999">未点评</b></div>`;
    body += `</div>`;
    body += `<h4 class="rd-h">报告信息</h4><div class="placeholder-box">该报告门店已提交、但负责人未点评，各项暂无得分/结果；点评完成后数据刷新即显示真实分数。</div>`;
    _finishReportDetail(body, sn);
    return;
  }
  if(headerScore !== '' && headerScore != null){
    const headerNum = Number(headerScore);
    const scCls = Number.isFinite(headerNum) && headerNum > 0 ? scoreClass(headerNum) : '';
    body += `<div class="rd-row"><span>总得分</span><b class="${scCls}">${html(_fmtScore(headerScore))}</b></div>`;
  }
  if(ip === 1 || ip === 0){
    body += `<div class="rd-row"><span>判定</span><b>${ip ? '<span class="badge-ok">合格</span>' : '<span class="badge-no">不合格</span>'}</b></div>`;
  }
  body += `</div>`;
  // fix62：本地明细不可用时，给出「在慧运营后台打开」原报告链接
  // fix63：原写法只有 noopener，浏览器跳转时仍带 referrer=仪表盘域名，被阿里云 OSS
  //   防盗链拒访（错误 "You are denied by bucket referer policy"）。
  //   加 noreferrer 去掉 referrer 头才能让慧运营的 OSS 静态页正常加载。
  // fix64：直接跳单份报告详情页无效——慧运营 selfTestReport-details 不是按
  //   reportId 简单定位，需要 organizeId / 签名 token 等拿不到的字段，否则会
  //   打开空模板页（用户截图：点了中山康华店，跳过去显示「加茂南店」空模板）。
  //   改为跳报告列表页让用户自己按日期/门店筛选。保留「复制 reportId」方便粘贴查。
  //   URL 路由表（用户实测可访问）：
  //     CG 常规巡检（QSC）→ /pollingReport               （带 reportId+signId 才准）
  //     ZJ 门店自检      → /selfTestReport               （按日期/区域列表）
  //     SP 视频巡检      → /videoReport                  （按日期/区域列表）
  //     AI 慧检         → /statRi/web/aiAuditReport      （按日期/区域列表）
  // fix88：删除「在慧运营后台查看报告」「复制报告信息」按钮（用户要求）
  if(det && det.raw){
    // fix78：AI 慧检报告（端点 /statRi/web/ai/audit/report/detail）返 raw.itemList[] 含 description+photo，
    //   用专门的 AI 表格渲染——巡检项、项目分值、合格/不合格、问题描述、现场照片
    const isAiReport = Array.isArray(det.raw.itemList);
    if(isAiReport){
      body += `<h4 class="rd-h">AI 慧检项目明细</h4>` + renderReportRawAI(det.raw);
    } else {
      // 旧逻辑：CG / ZJ / 老 SP（只有 metadata）
      // fix75：视频巡检（SP）报告的 API 本身只返回元数据（template/score/summary/employeeName 等），
      //   不返回明细检查项列表——这是慧运营 API 设计，不是我们没抓到。
      //   所以 SP 报告弹窗里没有明细项是正常的，给出明确提示并突出"打开慧运营视频报告"按钮。
      // fix101：视频巡检（SP）报告 API 只返回元数据字段（template/score/employeeName/
      //   passScore/isPass/inspectionTime/created/submitted 等），没有 categoryList/itemList
      //   这类逐项明细——但 26 个字段本身都是有价值的报告信息。
      //   旧逻辑在这里塞了一段写死的"不包含逐项明细"文案，让用户以为弹窗坏了；
      //   现在统一走 renderReportRaw，没有列表字段时会自动 fallback 到 _renderReportKv
      //   渲染出清晰的「报告信息」键值表（巡检人、得分、合格判定、时长、提交时间等）。
      body += `<h4 class="rd-h">报告信息</h4>` + renderReportRaw(det.raw);
    }
  }else if(det && det.error){
    body += `<div class="placeholder-box">该报告明细云端暂未抓取到（数据刷新后将自动补齐）。可查看上方基础信息。</div>`;
  }else{
    // fix109r：列表已显示「未点评」的报告（无分数）不再懒加载明细——
    // 直接按共识显示「未点评」，避免先弹「正在读取」再卡住
    const scRaw = (sc == null || String(sc).trim() === '' || String(sc) === '未点评') ? null : Number(sc);
    const isZjUnreviewedClick = String(pt || '') === 'ZJ' && (scRaw == null || isNaN(scRaw));
    if(isZjUnreviewedClick){
      body += `<div class="rd-row"><span>总得分</span><b style="color:#999">未点评</b></div>`;
      body += `<div class="rd-row"><span>判定</span><b style="color:#999">未点评</b></div>`;
      body += `</div>`;
      body += `<h4 class="rd-h">报告信息</h4><div class="placeholder-box">该报告门店已提交、但负责人未点评，各项暂无得分/结果；点评完成后数据刷新即显示真实分数。</div>`;
      $('reportDetailBody').innerHTML = body;
      $('reportDetailTitle').textContent = `${html(sn || '门店')} · 报告详情`;
      ['regionModal','unqItemModal'].forEach(id=>{ const m = $(id); if(m && m.classList.contains('active')) m.classList.remove('active'); if(m && m.style && m.style.display === 'flex') m.style.display = 'none'; });
      $('reportDetailModal').classList.add('active');
      return;
    }
    // fix89：优先按 reportId 直接拉仓库里的单报告小文件（几百 KB，秒开），
    //   不再让用户苦等 170MB 大分片在浏览器里下载完。
    const reArgs = [`'${ridEnc}'`, `'${sidEnc}'`, `'${pt || ''}'`, `'${snEnc}'`, `'${rgEnc}'`, `'${rdEnc}'`, `'${sc}'`, ip];
    body += `<div class="placeholder-box" id="rdLazyBox">正在读取该报告的明细…</div>`;
    (async () => {
      // fix89b：fetch 先行，结束后再找 rdLazyBox（占位框此刻才被 innerHTML 插入页面）
      const cand = [(pt || 'CG') + '_' + rid, 'AI_' + rid, 'SP_' + rid, 'ZJ_' + rid];
      let found = null, foundName = '';
      for(const name of cand){
        try{
          const resp = await fetch(cb(`${DATA_BASE}/details/${encodeURIComponent(name)}.json`));
          if(!resp.ok) continue;
          const j = await resp.json();
          const det = j && j.detail;
          if(det && det.reportId){ found = det; foundName = name; break; }
        }catch(e){ /* 404 或网络失败，试下一个候选 */ }
      }
      if(found && found.raw){
        if(!reportDetails.details) reportDetails.details = {};
        reportDetails.details[foundName.replace('_', ':')] = found;
        showReportDetail(ridEnc, sidEnc, pt, snEnc, rgEnc, rdEnc, sc, ip);
        return;
      }
      const box = $('rdLazyBox');
      if(!box) return; // 弹窗已被关闭或重开
      // fix109j：单文件存在但 raw 为空（抓取失败占位）或确实没有 → 不再递归死循环，给出明确提示
      box.innerHTML = found
        ? `该报告明细此前抓取失败（云端返回异常），将在下一轮数据刷新时自动补齐。<br>`
        : `暂无该报告的本地明细（云端本轮未抓到）。<br>`;
    })();
  }
  // fix53：关联整改单（层级检核-整改单，所有报告类型共用接口）
  const rects = det && det.rectifications;
  if(Array.isArray(rects) && rects.length){
    body += renderRectifications(rects);
  } else if(det && det.rectificationsNote){
    body += `<div class="placeholder-box">该报告的整改单云端暂未抓取到（接口返回量异常或暂无关联整改单）。</div>`;
  }
  $('reportDetailBody').innerHTML = body;
  $('reportDetailTitle').textContent = `${html(sn || '门店')} · 报告详情`;
  // fix76：从区域清单弹窗点「查看报告」时，关掉外层 regionModal 与 unqItemModal
  //   避免两个 modal 同时 active、相互遮挡让用户以为「点了没反应」
  ['regionModal','unqItemModal'].forEach(id=>{ const m = $(id); if(m && m.classList.contains('active')) m.classList.remove('active'); if(m && m.style && m.style.display === 'flex') m.style.display = 'none'; });
  $('reportDetailModal').classList.add('active');
}

function fmtDate(d){
  const y = d.getFullYear();
  const m = String(d.getMonth()+1).padStart(2,'0');
  const day = String(d.getDate()).padStart(2,'0');
  return `${y}-${m}-${day}`;
}

// 后端 cachedAt 是 UTC 时间，统一转换为北京时间(UTC+8)显示，避免 8 小时误差
function toBeijing(str){
  if(!str || str === '-') return str;
  let s = String(str).trim().replace(' ', 'T');
  let d = new Date(s.includes('Z') || s.includes('+') ? s : s + 'Z');
  if(isNaN(d.getTime())) return str;
  const bj = new Date(d.getTime() + 8*3600*1000);
  const p = n => String(n).padStart(2,'0');
  return `${bj.getUTCFullYear()}-${p(bj.getUTCMonth()+1)}-${p(bj.getUTCDate())} ${p(bj.getUTCHours())}:${p(bj.getUTCMinutes())}:${p(bj.getUTCSeconds())}`;
}

// 慧运营系统上线日：早于此日期没有数据
const SYSTEM_START_DATE = '2026-07-01';

function initDates(){
  // 默认展示「本月 1 号 ~ 今天」
  const r = rangeOfThisMonth();
  if(r.start < SYSTEM_START_DATE) r.start = SYSTEM_START_DATE;
  $('startDate').value = r.start;
  $('startDate').min = SYSTEM_START_DATE;
  $('endDate').value = r.end;
  $('endDate').max = r.end;
  currentStart = $('startDate').value;
  currentEnd = $('endDate').value;
  // 日期输入实时联动：用户改日期时立刻把高亮切到匹配项
  // 「全部数据」只对用户主动点击生效，手动改日期时不主动点亮
  ['startDate','endDate'].forEach(id=>{
    const el = $(id);
    if(!el) return;
    el.addEventListener('change', ()=>{
      clearQuickRangeButtons();
      syncActiveRangeButton();
    });
  });
}

/* ---------------- 快捷区间 ---------------- */
// 取「本月 1 号 ~ 今天」
function rangeOfThisMonth(){
  const t = new Date();
  const first = new Date(t.getFullYear(), t.getMonth(), 1);
  return { start: fmtDate(first), end: fmtDate(t) };
}
// 取「上个月 1 号 ~ 上个月最后一天」
function rangeOfLastMonth(){
  const t = new Date();
  const y = t.getFullYear();
  const m = t.getMonth();  // 当前月 0-based
  const lastFirst = new Date(y, m - 1, 1);  // 上月 1 号
  const lastDay   = new Date(y, m, 0);      // 上月最后一天
  return { start: fmtDate(lastFirst), end: fmtDate(lastDay) };
}
// 用户点击「上月数据 / 本月数据 / 全部数据」：写回输入框 → 应用 → 高亮按钮
function applyQuickRange(which){
  let r;
  if(which === 'thisMonth') r = rangeOfThisMonth();
  else if(which === 'lastMonth') r = rangeOfLastMonth();
  else if(which === 'all'){
    // 全部数据：走 data.json（预生成快照，包含门店数 7/46/341 基线 + 区间汇总）
    ['rangeThisMonthBtn','rangeLastMonthBtn'].forEach(id=>{ const el=$(id); if(el) el.classList.remove('active'); });
    const btn = $('rangeAllBtn'); if(btn) btn.classList.add('active');
    if(typeof loadData === 'function'){
      $('loading').style.display = 'block';
      hideRangeBanner();
      loadData(false).then(()=>{ $('loading').style.display = 'none'; });
    }
    return;
  }
  else return;
  // 与 SYSTEM_START_DATE 兜底：上个月早于系统上线日时，把开始日夹到系统上线日
  if(r.start < SYSTEM_START_DATE) r.start = SYSTEM_START_DATE;
  $('startDate').value = r.start;
  $('endDate').value = r.end;
  $('rangeThisMonthBtn').classList.toggle('active', which === 'thisMonth');
  $('rangeLastMonthBtn').classList.toggle('active', which === 'lastMonth');
  const btnAll = $('rangeAllBtn'); if(btnAll) btnAll.classList.remove('active');
  // 复用手写应用流程（校验、currentStart 更新、renderAll、提示条都一套搞定）
  applyDateRange();
}
// 点「应用」或手动改日期时，先把 3 个快捷按钮全清掉，再按当前日期重新高亮匹配的那个
const QUICK_RANGE_BTNS = ['rangeThisMonthBtn','rangeLastMonthBtn','rangeAllBtn'];
function clearQuickRangeButtons(){
  QUICK_RANGE_BTNS.forEach(id=>{
    const el = $(id);
    if(el) el.classList.remove('active');
  });
}
// 按当前 start/end 反推应该高亮哪个快捷按钮：精确匹配「本月」或「上月」则点亮，其余不点
// （「全部数据」只在用户主动点击时才点亮，这里不去主动判定）
function syncActiveRangeButton(){
  const s = $('startDate').value;
  const e = $('endDate').value;
  if(!s || !e) return;
  const tm = rangeOfThisMonth();
  if(s === tm.start && e === tm.end){
    const b = $('rangeThisMonthBtn'); if(b) b.classList.add('active');
    return;
  }
  const lm = rangeOfLastMonth();
  if(s === lm.start && e === lm.end){
    const b = $('rangeLastMonthBtn'); if(b) b.classList.add('active');
    return;
  }
}

// 页面顶部区间提示条：告诉用户当前看的是哪段数据、精度如何
function ensureRangeBanner(){
  let el = $('rangeBanner');
  if(!el){
    el = document.createElement('div');
    el.id = 'rangeBanner';
    el.className = 'range-banner';
    const header = document.querySelector('header');
    if(header && header.parentNode) header.parentNode.insertBefore(el, header.nextSibling);
  }
  return el;
}

function showRangeBanner(start, end, partialMonths, rawMonths){
  const el = ensureRangeBanner();
  const months = (rawMonths||[]).length;
  let level = 'ok';
  // fix87 + fixGitSync：优先使用 publishedAt（与 Git 提交时间一致），其次 refreshCompletedAt；旧快照才回退到 cachedAt/generatedAt。
  // reportDetailsGeneratedAt 仅代表明细文件写入时间，不能代表整轮报表已完成。
  // fix146：横条不再显示「报表刷新于」——该处渲染早于 loadRefreshToken，曾回退到明细分片旧 generatedAt（停在9/3）误导；刷新时间以右上角绿色徽标为准
  let msg = `当前区间 ${start} ~ ${end} · 由原始数据实时计算（覆盖 ${months} 个月，完整对齐）`;
  if(partialMonths && partialMonths.length){
    level = 'warn';
    msg = `当前区间 ${start} ~ ${end} · 分数/完成次数按天精确；`
        + `其中 ${partialMonths.join('、')} 为部分月份，其「不合格项数 / 整改进度」按整月计入，略偏高`;
  }
  el.className = 'range-banner ' + level;
  el.innerHTML = `<span class="rb-dot"></span><span>${html(msg)}</span>`;
  el.style.display = 'flex';
}

// 原始数据不可用时：如实说明当前是预生成的固定区间快照
function showStaticBanner(start, end, at){
  const el = ensureRangeBanner();
  el.className = 'range-banner warn';
  el.innerHTML = `<span class="rb-dot"></span><span>原始数据尚未生成，暂无法按日期筛选。`
    + `当前显示的是 ${start} ~ ${end} 的预生成快照（生成于 ${at}），每日凌晨自动更新。</span>`;
  el.style.display = 'flex';
}

// 区间聚合失败时显示具体错误（方便排查"按按钮没反应"这种问题）
function showStaticBannerError(start, end, errMsg){
  const el = ensureRangeBanner();
  el.className = 'range-banner error';
  el.innerHTML = `<span class="rb-dot"></span><span>所选区间 ${start} ~ ${end} 暂无法按日期筛选（${errMsg}）。`
    + `已自动切换为预生成快照显示。`
    + `<br>提示：请按 Ctrl+Shift+R 强制刷新页面（浏览器可能缓存了旧版 aggregate.js）。</span>`;
  el.style.display = 'flex';
}

function hideRangeBanner(){
  const el = $('rangeBanner');
  if(el) el.style.display = 'none';
}

// 尝试用原始数据按所选区间实时聚合；失败返回 false 由调用方回退
async function tryAggregateRange(s, e){
  if(typeof aggregateRange !== 'function') return false;
  try{
    setStatus('按所选区间计算…', 'loading');
    // fix10：boot() 路径走的是 preloadAllRawMonths + tryAggregateRange，
    // 完全不调 loadData —— 上一次/几个月一次的"基线快照"就此永远是空对象，
    // 导致 7/46/341 的门店数全被 aggregateRange 重算成"区间内有报告的门店数"（46/18/90）。
    // 这里发现 baseline 是空，立刻 fetch 一次 data.json 把基线填回来。
    if(!window.__STATIC_BASELINE__ || !(window.__STATIC_BASELINE__.positions||[]).length){
      try{
        const r = await fetch(cb(`${DATA_BASE}/data.json`), {cache:'no-store'});
        const j = await r.json();
        if(j && j.success && j.data){
          window.__STATIC_BASELINE__ = {
            positions: (j.data.positions || []).map(p => ({ position: p.position, storeCount: p.storeCount })),
            regions:   (j.data.regions   || []).map(r => ({ region:   r.region,   storeCount: r.storeCount })),
            totalStores: j.data.totalStores,
          };
        }
      }catch(_){ /* fetch 失败就交给下面的空 baseline 兜底 */ }
    }
    // fix9：在调用 aggregateRange 之前，先抓一份 data.json 的"门店数基线"快照
    // （组织树门店数，已剔测试门店）。aggregateRange 按区间重算时会把
    // positions[].storeCount / totalStores / regions[].storeCount 都重算成
    // "区间内有报告的门店数"，这跟"门店数=组织树门店数"的口径不一致。
    // 这里在聚合完之后，把这三个字段强制还原成 data.json 基线，保证：
    //   - 门店数永远 = 组织树门店数（7 / 46 / 341，跨期恒定）
    //   - 已巡检 / 平均分 / 不合格率 按所选区间实时聚合（来自 raw）
    const baseline = window.__STATIC_BASELINE__ || { positions: [], regions: [], totalStores: null };
    const data = await aggregateRange(s, e);
    // 把聚合结果里所有"storeCount"强制还原为 data.json 口径
    if(data){
      const posMap = {}; (baseline.positions || []).forEach(b => { posMap[b.position] = b.storeCount; });
      (data.positions || []).forEach(p => {
        if(posMap[p.position] != null) p.storeCount = posMap[p.position];
      });
      const regMap = {}; (baseline.regions || []).forEach(b => { regMap[b.region] = b.storeCount; });
      (data.regions || []).forEach(r => {
        if(regMap[r.region] != null) r.storeCount = regMap[r.region];
      });
      if(baseline.totalStores != null) data.totalStores = baseline.totalStores;
    }
    appData = await applyAiReportDateRange(data, s, e);
    renderAll();
    showRangeBanner(s, e, appData._partialMonths, appData._rawMonths);
    // fix109u：右上角时间与首屏同口径——优先 refresh.json（整轮刷新真实完成时间）、
    // 其次 data.json publishedAt/generatedAt；reportDetails 分片的 generatedAt 只作最后兜底
    // （分片内容不可变，其 generatedAt 可能停留在很旧的日期，曾导致显示 09-03 旧时间）
    // fix109w：首屏 boot() 走 tryAggregateRange、根本不经过 loadData，
    // refresh.json 曾在此路径永不请求 → 每次聚合前都拉一次刷新凭证
    await loadRefreshToken();
    const at = toBeijing(reportRefreshCompletedAt)
      || toBeijing(data.publishedAt)
      || toBeijing(data.generatedAt)
      || (reportDetailsGeneratedAt ? toBeijing(reportDetailsGeneratedAt) : null);
    setStatus(at ? `报表刷新于 ${at}` : '数据已加载', '');
    return true;
  }catch(err){
    console.warn('按区间聚合不可用，回退到预生成快照：', err && err.message);
    showStaticBannerError(s, e, err && err.message || '未知错误');
    return false;
  }
}

// 启动时一次性把所有月份的原始 JSON 加载到内存（aggregate.js 的 rawMonthCache）。
// 之后任何「应用 / 切区间」都走缓存里的本地筛选，零网络等待。
async function preloadAllRawMonths(){
  if(typeof loadRawIndex !== 'function' || typeof loadRawMonth !== 'function') return false;
  try{
    const idx = await loadRawIndex();
    const months = (idx.months || []);
    if(!months.length) return false;
    setStatus(`加载 ${months.length} 个月份的原始数据…`, 'loading');
    let ok = 0;
    for(const m of months){
      try{ await loadRawMonth(m); ok++; }catch(_){ /* 单月失败不影响其他月 */ }
    }
    return ok > 0;
  }catch(e){
    console.warn('原始数据不可用：', e && e.message);
    return false;
  }
}

async function applyDateRange(){
  clearQuickRangeButtons();
  const s = $('startDate').value;
  const e = $('endDate').value;
  if(!s || !e){
    alert('请选择开始和结束日期');
    return;
  }
  if(s > e){
    alert('开始日期不能晚于结束日期');
    return;
  }
  if(s < SYSTEM_START_DATE){
    alert(`慧运营系统自 ${SYSTEM_START_DATE} 起上线，此前没有数据。`);
    $('startDate').value = SYSTEM_START_DATE;
    return;
  }
  currentStart = s;
  currentEnd = e;
  // 主数据区间变化后，周/月区域排名缓存一并失效
  regionRankData = {all:{}, regular:{}, self:{}, video:{}};

  // 优先按所选区间从已缓存的原始数据实时筛选；若用户选了缓存外月份，
  // aggregateRange 会内部去 fetch 该月文件（首次访问新月份才会再走网络）
  const ok = await tryAggregateRange(s, e);
  // 不管成功失败都同步一次快捷按钮高亮：日期若恰好等于本月/上月区间，按钮要亮
  // （失败时只更新高亮，banner 错误提示由 tryAggregateRange 内部显示）
  syncActiveRangeButton();
  // 问题汇总 v2 / 督办两个页签用实时区间过滤，日期变化后立即重渲染（若当前正显示该面板）
  const activeSub = document.querySelector('#unqSubTabs .subtab.active')?.dataset.sub;
  if (['unqSummary2','unqCompare','unqRectify'].includes(activeSub)
      && document.getElementById('unqualifiedDetail')?.classList.contains('active')) {
    renderUnqualified();
  }
  if(!ok){
    // tryAggregateRange 内部已经显示了具体错误，保留用户输入
    // 不再走 loadData fallback（否则会覆盖用户选的区间显示成全季度快照）
    return;
  }
}

// fix97：AI 报告列表（带 reportDate）由批抓端写入 data/aiReports.json，
// 让 AI 慧检板块真正按所选区间过滤（此前 fix95 只能回退全量快照）。
let __aiReportsCache = null;
async function loadAiReportsList(){
  if(__aiReportsCache) return __aiReportsCache;
  try{
    const r = await fetch(cb(`${DATA_BASE}/aiReports.json`), {cache:'no-store'});
    __aiReportsCache = r.ok ? ((await r.json()).reports || []) : [];
  }catch(e){ __aiReportsCache = []; }
  return __aiReportsCache;
}

// fix87：AI 慧检必须服从页面当前日期区间。
// AI 接口汇总快照是“最新一条/店”，不能直接拿来展示 9 月页面里的 8 月报告；
// 这里用 aiReports.json（含日期的 AI 报告列表）+ 已加载的 AI:reportId 明细
// 按 reportDate 过滤，并按门店保留区间内最新一份。
async function applyAiReportDateRange(data, start, end){
  if(!data || !data.aiInspection || !start || !end) return data;
  const rdMap = (reportDetails && reportDetails.details) ? reportDetails.details : reportDetails;
  const baseAi = data.aiInspection;
  // fix97：合并 aiReports.json（带日期的 AI 报告列表）到扫描集。
  // 它是弹窗明细之外唯一带 reportDate 的 AI 数据源，保证区间过滤有数据可用。
  const aiList = await loadAiReportsList();
  const aiRows = {};
  // fix266：AI 门店的真实报告清单（按 storeCode 分组，仅区间内）——
  //   修复 AI 门店对象经 ...meta 展开误继承 QSC 常规的 reports 数组（弹窗混入常规/自检报告）
  const aiRepsByStore = {};
  (aiList || []).forEach(r=>{
    if(r && r.reportId) aiRows['AI:' + r.reportId] = {
      reportId: r.reportId, reportDate: r.reportDate,
      storeCode: r.storeCode, storeName: r.storeName,
      raw: { reportTime: r.reportDate, storeCode: r.storeCode, storeName: r.storeName,
             score: r.score, isPass: r.isPass, taskName: r.taskName },
    };
    const scKey = String((r && r.storeCode) || '');
    const d = String((r && r.reportDate) || '').slice(0,10);
    if (scKey && /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= start && d <= end) {
      (aiRepsByStore[scKey] || (aiRepsByStore[scKey] = [])).push({
        rid: r.reportId, sid: '', d,
        s: (r.score != null && !isNaN(Number(r.score))) ? Number(r.score) : null,
        pass: r.isPass == null ? null : !!r.isPass,
        tn: r.taskName || 'AI 慧检',
      });
    }
  });
  const merged = Object.assign({}, aiRows, (rdMap && typeof rdMap === 'object') ? rdMap : {});
  const baseStores = (baseAi.stores || baseAi.rankStores || []).slice();
  const metaByCode = {};
  const metaByName = {};
  // 先使用常规巡检组织树中的真实岗位/区域。AI baseline 的旧快照曾把 storeName
  // 填进 region，不能让这个错误字段覆盖真实组织归属。
  const addMeta = s=>{
    if(!s || typeof s !== 'object') return;
    const code = String(s.storeCode || '');
    const name = String(s.storeName || '');
    const hasOrg = !!(s.position || s.region);
    if(code && hasOrg && !metaByCode[code]) metaByCode[code] = s;
    if(name && hasOrg && !metaByName[name]) metaByName[name] = s;
  };
  (data.stores || []).forEach(addMeta);
  (data.regions || []).forEach(r=>(r.stores || []).forEach(addMeta));
  baseStores.forEach(addMeta);
  // 兼容聚合后的 regions.stores，但只接收有真实组织字段的记录。
  (baseAi.regions || []).forEach(r=>(r.stores || []).forEach(s=>{
    const x = {...s, position:s.position || r.position, region:s.region || r.region};
    addMeta(x);
  }));
  const latest = {};
  Object.entries(merged).forEach(([key, entry])=>{
    if(!key.startsWith('AI:') || !entry) return;
    const raw = entry.raw || {};
    const date = String(entry.reportDate || raw.reportTime || '').slice(0,10);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < start || date > end) return;
    const code = String(entry.storeCode || raw.storeCode || '');
    const name = String(entry.storeName || raw.storeName || '');
    const meta = (code && metaByCode[code]) || (name && metaByName[name]);
    if(!meta) return;
    const old = latest[code || name];
    if(old && String(old._date || '') >= date) return;
    const r0 = entry.raw || {};
    const inRangeScore = (r0.score != null ? Number(r0.score) : (Number(entry.score) || null));
    const inRangePass = (r0.isPass != null ? r0.isPass : (entry.isPass != null ? entry.isPass : null));
    latest[code || name] = {
      ...meta,
      storeCode: code || meta.storeCode,
      storeName: name || meta.storeName,
      reportId: entry.reportId || r0.reportId || meta.reportId || '',
      _date: date,
      reportDate: date,
      // fix97：用区间内那份报告自己的得分/结论，不沿用快照里的旧分数
      score: inRangeScore != null && !isNaN(inRangeScore) ? inRangeScore : meta.score,
      isPass: inRangePass != null ? inRangePass : meta.isPass,
      // fix266：报告清单必须用 AI 自己的（aiReports.json 按店分组），剥离 ...meta 带进来的 QSC 常规 reports
      reports: aiRepsByStore[code] || [],
    };
  });
  // 没有明细日期时不悄悄混入旧快照，直接显示当前区间无 AI 报告。
  // fix95：fix89 后明细改为按需加载，details 里通常没有 AI 数据 → 筛选恒为空 → 板块「无数据」。
  // 改为：筛选为空时回退显示 baseline 快照（AI 本就是"每店最新一份"快照），并如实标注。
  const stores = Object.values(latest);
  if (!stores.length) {
    data.aiInspection = {...baseAi,
      _rangeNote:`AI 慧检显示最新快照（逐份报告日期未随明细发布，无法按 ${start} ~ ${end} 精确筛选）`};
    return data;
  }
  const regionMap = {};
  stores.forEach(s=>{
    const pos = s.position || '未分配组别';
    const reg = s.region || pos;
    const key = pos + '||' + reg;
    const r = regionMap[key] || (regionMap[key] = {region:reg, position:pos, stores:[]});
    r.stores.push(s);
  });
  const oldRegions = baseAi.regions || [];
  const oldRegionMap = {}; oldRegions.forEach(r=>{ oldRegionMap[r.position+'||'+r.region] = r; });
  // fix268：AI「待审核」按 unq2 rectify（typ=AI，AA 整改单）rev 逐店累计，区间对齐
  let aiRevBySn = null;
  try {
    const rows = window.__UNQ2_RECT_ROWS || null;
    if (rows && rows.length) {
      aiRevBySn = {};
      const _s = (start||'').slice(0,10), _e = (end||'').slice(0,10);
      rows.forEach(rr=>{
        if ((rr.typ||'') !== 'AI') return;
        const d = (rr.d||'').slice(0,10);
        if (_s && d && d < _s) return;
        if (_e && d && d > _e) return;
        const sn = (rr.sn||'').trim(); if(!sn) return;
        aiRevBySn[sn] = (aiRevBySn[sn]||0) + (Number(rr.rev)||0);
      });
    }
  } catch(_){ aiRevBySn = null; }
  const regions = Object.values(regionMap).map(r=>{
    const old = oldRegionMap[r.position+'||'+r.region] || {};
    const passed = r.stores.filter(s=>s.isPass || Number(s.score) >= 10).length;
    const avg = r.stores.length ? Math.round(r.stores.reduce((a,s)=>a+(Number(s.score)||0),0)/r.stores.length*100)/100 : 0;
    const pa = aiRevBySn ? r.stores.reduce((a,s)=>a+(aiRevBySn[String(s.storeName||'').trim()]||0),0)
      : (old.pendingAudit != null ? old.pendingAudit : 0);
    return {...old, region:r.region, position:r.position, stores:r.stores,
      inspectedCount:r.stores.length, avgScore:avg,
      qualifiedRate: Math.round(passed/r.stores.length*1000)/10,
      submitRate: old.storeCount ? Math.round(r.stores.length/old.storeCount*1000)/10 : 0,
      unqualifiedItems:r.stores.length-passed, pendingAudit: pa, hasData:true};
  }).sort((a,b)=>(b.avgScore||0)-(a.avgScore||0));
  const posMap = {};
  regions.forEach(r=>{
    const p = posMap[r.position] || (posMap[r.position] = {position:r.position, storeCount:0, inspectedCount:0, avgScore:0, _sum:0, _n:0, regions:[]});
    p.storeCount = Math.max(p.storeCount, Number(r.storeCount)||0);
    p.inspectedCount += r.inspectedCount || 0; p._sum += (r.avgScore||0)*(r.inspectedCount||0); p._n += r.inspectedCount||0;
    p.regions.push(r.region);
  });
  const positions = Object.values(posMap).map(p=>({...p, avgScore:p._n?Math.round(p._sum/p._n*100)/100:0}));
  positions.forEach(p=>{delete p._sum; delete p._n;});
  const allStores = stores.map(s=>({...s, planType:'AI'}));
  data.aiInspection = {...baseAi, positions, regions, stores:allStores, rankStores:allStores.slice().sort((a,b)=>(b.score||0)-(a.score||0)), totalInspected:allStores.length,
    _rangeNote:`AI 慧检已按所选区间 ${start} ~ ${end} 筛选`};
  return data;
}

// fix53：报告明细（免登录查看）独立加载，boot 走聚合路径或 loadData 两条路都会调用
async function loadReportDetails(){
  try{
    const bufs = [];
    for(let i = 1; i <= REPORT_DETAILS_PARTS; i++){
      // 明细分片内容不可变，走浏览器 HTTP 缓存，二次打开不再全量重下 236MB
      const pr = await fetch(cb(`${DATA_BASE}/reportDetails.part${i}.json`));
      bufs.push(await pr.arrayBuffer());
    }
    const rdJson = JSON.parse(await new Blob(bufs).text());
    reportDetails = (rdJson && rdJson.details) || {};
    // 兼容旧缓存：明细生成时间只能作为兜底，不能覆盖整轮刷新完成时间。
    if(rdJson && rdJson.generatedAt){
      reportDetailsGeneratedAt = rdJson.generatedAt;
    }
  }catch(e){ reportDetails = {}; }
  await loadRefreshToken();
  if(appData && currentStart && currentEnd){
    appData = await applyAiReportDateRange(appData, currentStart, currentEnd);
    renderAll();
  }
}

async function loadRefreshToken(){
  // fix109v：fix89 把明细分片改为按需加载后 loadReportDetails 不再被调用，
  // refresh.json（整轮刷新真实完成时间）也随之从不请求，右上角时间全部回退到旧值。
  // 拆成独立函数，loadData 每次加载都拉一次（小文件，几百字节）。
  try{
    const rfResp = await fetch(cb(`${DATA_BASE}/refresh.json`), {cache:'no-store'});
    const rfJson = await rfResp.json();
    if(rfJson && rfJson.refreshCompletedAt){
      reportRefreshCompletedAt = rfJson.refreshCompletedAt;
    }
  }catch(e){ /* 旧数据没有 refresh.json 时使用 data.json 兼容字段 */
  }
}

async function loadData(force){
  $('loading').style.display = 'block';
  $('error').style.display = 'none';
  setStatus('数据加载中…', 'loading');
  try{
    // 静态版：数据由 GitHub Actions 构建期生成，无后端、无需刷新与轮询
    const url = `${DATA_BASE}/data.json`;
    const resp = await fetch(cb(url), {cache:'no-store'});
    let json = await resp.json();
    if(!json.success || !json.data){
      throw new Error(json.error || '数据为空，请稍后刷新重试');
    }
    appData = await applyAiReportDateRange(json.data, currentStart, currentEnd);
    if(appData && appData.webBase){
      HYY_WEB_BASE = appData.webBase;
    }
    // fix53：报告明细（免登录查看），独立于主数据加载，失败不影响主看板
    // fix89：明细已拆为单报告小文件（data/details/），弹窗按需取，不再后台全量下载 170MB
    // loadReportDetails();
    // fix8：门店数等组别字段一律直接读 d.positions[i]（data.json Actions 每日生成，已排除测试门店），
    // 时点恒定、跨月份一致。不再写 window.__BASELINE_STORE_COUNT__ 兜底变量（renderPositions 已照搬 V1）。
    // fix9：存一份"门店数基线"快照给 tryAggregateRange 用，
    // 避免按区间重算后把 positions/regions/totalStores 的 storeCount 算成"区间内有报告的门店数"
    window.__STATIC_BASELINE__ = {
      positions: ((appData && appData.positions) || []).map(p => ({ position: p.position, storeCount: p.storeCount })),
      regions:   ((appData && appData.regions)   || []).map(r => ({ region: r.region, storeCount: r.storeCount })),
      totalStores: appData && appData.totalStores,
    };
    // 记录静态数据的固定区间，供 applyDateRange 提示用户
    window.__STATIC_BUILD_RANGE__ = {
      start: appData.startDate || currentStart,
      end: appData.endDate || currentEnd,
      at: toBeijing(reportRefreshCompletedAt)
        || toBeijing(json.publishedAt)
        || toBeijing(json.refreshCompletedAt)
        || toBeijing(json.cachedAt)
        || toBeijing(appData.publishedAt)
        || toBeijing(appData.generatedAt)
        || '-',
    };
    // 主数据刷新后，区域排名浏览器缓存一并失效，避免慧运营新增报告后仍显示旧数字
    regionRankData = {all:{}, regular:{}, self:{}, video:{}};
    // fix109v：先取刷新凭证再渲染时间（loadReportDetails 已不被调用，refresh.json 曾永不请求）
    await loadRefreshToken();
    renderAll();
    const refreshAt = toBeijing(reportRefreshCompletedAt)
      || toBeijing(json.publishedAt)
      || toBeijing(json.refreshCompletedAt)
      || toBeijing(json.cachedAt)
      || toBeijing(appData.publishedAt)
      || toBeijing(appData.generatedAt);
    setStatus(refreshAt ? '报表刷新于 ' + refreshAt : '数据已加载', '');
    // 如实标注：当前是预生成的固定区间快照，不是按所选日期实时算的
    const r = window.__STATIC_BUILD_RANGE__;
    if(currentStart === r.start && currentEnd === r.end){
      showRangeBanner(r.start, r.end, [], null);
    }else{
      showStaticBanner(r.start, r.end, r.at);
    }
  }catch(e){
    $('error').textContent = '加载失败：' + e.message;
    $('error').style.display = 'block';
    setStatus('加载失败', 'error');
  }finally{
    $('loading').style.display = 'none';
  }
}

// ===== 数据刷新说明 =====
// data/data.json 是 GitHub Actions 生成的静态快照，浏览器永远只能拉到"已发布"的那一份。
// 要出现新数据，必须触发云端 workflow 重新拉取慧运营 → 重新提交 data/ → Pages 重新部署。
// 所以「手动刷新报表」按钮的完整流程：触发 Actions → 轮询 data.json 快照时间 → 变了才重新载入。
const GH_REPO = 'joker-lyy/hyy-dashboard';
const GH_WF = 'update-data.yml';
const GH_TOKEN_KEY = 'hy_gh_token';

function sleep(ms){ return new Promise(r => setTimeout(r, ms)); }

function getGhToken(){
  let t = localStorage.getItem(GH_TOKEN_KEY);
  if(t) return t;
  t = (prompt(
    '要出现新数据，需要触发 GitHub Actions 云端拉取慧运营。\n' +
    '请输入 GitHub 个人访问令牌（只需输入一次，保存在你这台电脑的浏览器里）：\n\n' +
    '创建方法：github.com → Settings → Developer settings → Personal access tokens →\n' +
    'Generate new token (classic) → 勾选「workflow」权限 → 生成后复制粘贴到下面。\n\n' +
    '（留空点确定 = 只重新加载当前已发布的数据，数据时间不会变）', '') || '').trim();
  if(t.toUpperCase() === '清除'){ localStorage.removeItem(GH_TOKEN_KEY); return ''; }
  if(t) localStorage.setItem(GH_TOKEN_KEY, t);
  return t;
}

// 读取当前线上快照的数据时间（data.json 的 cachedAt）
async function fetchSnapshotTime(){
  try{
    const resp = await fetch(cb(`${DATA_BASE}/data.json`), {cache:'no-store'});
    const json = await resp.json();
    return (json && json.cachedAt) ? json.cachedAt : '';
  }catch(e){ return ''; }
}

// 轮询线上快照时间，直到与 baseline 不同（或超时）。返回新的 cachedAt，超时返回 null
async function pollSnapshotChange(baseline, timeoutMs, intervalMs){
  const deadline = Date.now() + timeoutMs;
  while(Date.now() < deadline){
    await sleep(intervalMs);
    const t = await fetchSnapshotTime();
    if(t && t !== baseline) return t;
  }
  return null;
}

// 清空内存缓存并按当前区间重新加载全部数据，返回数据快照时间
async function localReload(){
  _refreshTs = Date.now();
  unqData = null;
  unqPhotoCache = {};
  regionRankData = {all:{}, regular:{}, self:{}, video:{}};
  window.__STATIC_BUILD_RANGE__ = null;
  try{ if(typeof rawMonthCache !== 'undefined'){ for(const k in rawMonthCache) delete rawMonthCache[k]; } }catch(e){}
  try{ if(typeof rawIndexCache !== 'undefined'){ rawIndexCache = null; } }catch(e){}
  if(typeof aggregateRange === 'function'){
    const dataReady = await preloadAllRawMonths();
    if(dataReady) await tryAggregateRange(currentStart, currentEnd);
    else await loadData(true);
  } else {
    await loadData(true);
  }
  await loadUnqualified();
  const sub = activeSubTab[activeMainTab];
  if(sub && sub.endsWith('Problems')) renderTypeProblems(sub.replace('Problems',''));
  return await fetchSnapshotTime();
}

// 手动刷新报表按钮：
// - 按住 Shift 点击 = 清除已保存的 GitHub 令牌
// - 有令牌：触发云端 Actions 拉取 → 等新数据发布 → 自动载入（真·刷新）
// - 无令牌：仅重新加载当前已发布数据（如实显示数据时间，不显示本地时钟）
async function refreshReport(){
  const btn = $('refreshReportBtn');
  const evt = window.event;
  if(evt && evt.shiftKey){
    localStorage.removeItem(GH_TOKEN_KEY);
    setStatus('已清除 GitHub 令牌，下次刷新会重新询问', 'warn');
    return;
  }
  if(btn){ btn.disabled = true; btn.dataset.old = btn.textContent; btn.textContent = '刷新中…'; }
  try{
    const token = getGhToken();
    if(!token){
      // 无令牌：只重载已发布数据
      setStatus('正在重新加载已发布数据…（数据时间不会变，如需新数据请输入令牌触发云端拉取）', 'loading');
      const t = await localReload();
      setStatus(t ? ('已重新加载 · 数据生成于 ' + toBeijing(t) + '（触发云端拉取可获得更新的数据）') : '已重新加载', '');
      if(btn) btn.textContent = '✓ 已刷新';
      setTimeout(()=>{ if(btn) btn.textContent = btn.dataset.old || '手动刷新报表'; }, 1500);
      return;
    }
    // 有令牌：触发云端拉取
    setStatus('正在触发云端拉取（GitHub Actions）…', 'loading');
    const baseline = await fetchSnapshotTime();
    const resp = await fetch(`https://api.github.com/repos/${GH_REPO}/actions/workflows/${GH_WF}/dispatches`, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + token,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ref: 'main'})
    });
    if(resp.status === 204){
      setStatus('云端拉取已启动，正在等待新数据发布（通常 2~10 分钟）…', 'loading');
      if(btn) btn.textContent = '⏳ 等待云端';
      const changed = await pollSnapshotChange(baseline, 20 * 60 * 1000, 15000);
      if(changed){
        const t = await localReload();
        setStatus('✅ 数据已更新至 ' + toBeijing(changed), '');
        if(btn) btn.textContent = '✓ 已更新';
        setTimeout(()=>{ if(btn) btn.textContent = btn.dataset.old || '手动刷新报表'; }, 2500);
      }else{
        setStatus('云端拉取仍在进行（超过 20 分钟未完成），稍后再点一次「手动刷新报表」即可载入结果', 'warn');
        if(btn) btn.textContent = '⏳ 仍在拉取';
        setTimeout(()=>{ if(btn) btn.textContent = btn.dataset.old || '手动刷新报表'; }, 2500);
      }
    } else if(resp.status === 401 || resp.status === 403){
      localStorage.removeItem(GH_TOKEN_KEY);
      let msg = '';
      try{ msg = (await resp.json()).message || ''; }catch(e){}
      setStatus('令牌无效或缺少 workflow 权限（' + msg + '），已清除令牌；请重新点击按钮并输入有效令牌', 'error');
    } else {
      setStatus('触发云端拉取失败（HTTP ' + resp.status + '），可稍后重试', 'error');
    }
  }catch(e){
    setStatus('刷新失败：' + (e && e.message), 'error');
  }finally{
    if(btn){ btn.textContent = btn.dataset.old || '手动刷新报表'; btn.disabled = false; }
  }
}

function renderAll(){
  const d = appData;
  renderOverview(d);
  renderPositions(d);
  renderSelfInspection(d);
  renderRegularInspection(d);
  renderVideoInspection(d);
  renderAiInspection(d);
  // 重模块改为标签页首次激活时再加载，避免首页被 /api/unqualified (40s+) 等阻塞
}

async function loadUnqualified(){
  try{
    const url = `${DATA_BASE}/unqualified.json`;
    const resp = await fetch(cb(url), {cache:'no-store'});
    const json = await resp.json();
    if(!json.success || !json.data) return;
    unqData = json.data;
    unqLoadedAt = toBeijing(json.cachedAt) || new Date().toLocaleString();
    renderUnqualified();
  }catch(e){ console.error('loadUnqualified', e); }
}

function renderUnqualified(){
  const active = document.querySelector('#unqSubTabs .subtab.active')?.dataset.sub || 'unqSummary2';
  // fix120：v2 汇总与门店高发问题都用 v2 快照（跟随右上角日期区间），独立加载；旧快照提示条不再展示
  const bar = $('unqSnapshotBar'); if(bar){ bar.innerHTML=''; bar.className='unq-snapshot-bar'; }
  if(active === 'unqSummary2'){ renderUnqSummary(); return; }
  if(active === 'unqCompare' || active === 'unqRectify'){
    if (!unq2State.loaded){
      const tgt = active==='unqCompare' ? 'unqCmpList' : 'unqRfTable';
      $(tgt).innerHTML = '<div class="empty">正在读取督办数据…</div>';
      loadUnq2().then(()=>{ if ($(active).classList.contains('active')) renderUnqSupervision(); })
        .catch(()=>{ $(tgt).innerHTML = '<div class="empty">数据加载失败，请稍后重试</div>'; });
      return;
    }
    renderUnqSupervision();
  }
}

function fmtRate(v){ return (v*100).toFixed(1) + '%'; }

function unqExpandToggle(id){
  const el = $(id);
  if(!el) return;
  el.style.display = el.style.display === 'table-row' ? 'none' : 'table-row';
}

/* ---------- 不合格明细照片按需加载 ----------
   fix28：照片改为静态化——采集端（fetch_data.py）把每个问题项的现场照片
   下载地址写进 unqualified.json 的 itemPhotos 字段，前端直接读，不再调后端。 */
function itemPhotoUrls(contentId){
  if(!contentId || !unqData || !unqData.itemPhotos) return [];
  return unqData.itemPhotos[String(contentId)] || [];
}

async function loadItemPhoto(contentId){
  if(!contentId) return '';
  if(unqPhotoCache[contentId] === '') return '';
  if(unqPhotoCache[contentId]) return unqPhotoCache[contentId];
  const urls = itemPhotoUrls(contentId);
  const u = urls[0] || '';
  unqPhotoCache[contentId] = u;
  return u;
}

function getItemPhoto(contentId){
  const v = unqPhotoCache[contentId];
  return v && v !== '__loading__' ? v : '';
}

function refreshUnqPhotos(container){
  if(!container) return;
  container.querySelectorAll('img[data-photo-cid]').forEach(img=>{
    const cid = img.dataset.photoCid;
    const cached = getItemPhoto(cid);
    if(cached){
      img.src = cached;
      img.classList.remove('loading');
      img.classList.remove('no-photo');
      // 加载失败 fallback
      img.onerror = ()=>{
        img.onerror = null;
        img.classList.add('no-photo');
        img.removeAttribute('onclick');
        img.alt = '图片加载失败';
        // 用 placeholder 盖住
        if(!img.nextElementSibling || !img.nextElementSibling.classList.contains('unq-img-placeholder')){
          const ph = document.createElement('div');
          ph.className = 'unq-img-placeholder';
          ph.innerHTML = '🖼️<br>图片加载失败';
          img.parentNode.insertBefore(ph, img.nextSibling);
          img.style.opacity = '0';
        }
      };
      return;
    }
    loadItemPhoto(cid).then(url=>{
      if(url){
        img.src = url;
        img.classList.remove('loading');
      } else {
        img.classList.remove('loading');
        img.classList.add('no-photo');
        img.alt = '暂无照片';
        img.removeAttribute('onclick');
        // 用 placeholder 盖住
        if(!img.nextElementSibling || !img.nextElementSibling.classList.contains('unq-img-placeholder')){
          const ph = document.createElement('div');
          ph.className = 'unq-img-placeholder';
          ph.innerHTML = '📷<br>暂无照片';
          img.parentNode.insertBefore(ph, img.nextSibling);
          img.style.opacity = '0';
        }
      }
    });
  });
}

function unqItemImg(cid, cls='unq-item-img'){
  if(!cid) return '';
  return `<img class="${cls} loading" data-photo-cid="${cid}" data-photo-title="${html(itemPhotoTitle(cid)||'')}" referrerpolicy="no-referrer" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" alt="加载中" onclick="openUnqLightbox(this)">`;
}

// fix49：通过 contentId 反查问题项的标题，用于灯箱底部 caption
function itemPhotoTitle(cid){
  if(!cid || !unqData) return '';
  const cidNum = Number(cid);
  const byItem = unqData.byItem || [];
  for(const i of byItem){
    if(Number(i.contentId) === cidNum) return i.title || '';
  }
  return '';
}

// fix49：图片灯箱
function openUnqLightbox(imgEl){
  if(!imgEl || !imgEl.src || imgEl.classList.contains('no-photo') || imgEl.classList.contains('loading')) return;
  const lb = $('unqLightbox');
  const lbImg = $('unqLightboxImg');
  const lbCap = $('unqLightboxCaption');
  if(!lb || !lbImg) return;
  // fix180：列表缩略图带 OSS h_100,w_100 压缩参数，直接放大 100px 图必然模糊；
  // 灯箱剥掉查询参数看 OSS 原图（免签名可读）。
  lbImg.src = imgEl.src.split('?')[0];
  lbCap.textContent = imgEl.dataset.photoTitle || '';
  lb.classList.add('show');
}
function closeUnqLightbox(ev){
  if(ev && ev.target && ev.target.tagName === 'IMG') return; // 点击图片本身不关闭
  const lb = $('unqLightbox');
  if(!lb) return;
  lb.classList.remove('show');
  const lbImg = $('unqLightboxImg');
  if(lbImg) lbImg.src = '';
}

// fix49：快照区间提示条——把"快照范围"和当前选择区间的不一致亮出来
/* ================= 问题汇总 v2（按报告类型 × 组别/区域/问题类别） ================= */
const UNQ2_TYPES = [
  {k:'CG', l:'常规巡检（QSC）'},
  {k:'ZJ', l:'门店自检'},
  {k:'SP', l:'视频巡检'},
  {k:'AI', l:'AI慧检'},
];
const UNQ2_DIMS = [
  {k:'cat', l:'按问题类别'},
  {k:'ps',  l:'按组别'},
  {k:'rg',  l:'按区域'},
  {k:'sn',  l:'按门店'},
];
let unq2State = {loaded:false, promise:null, data:null, type:'CG', dim:'cat', expanded:{}};

function loadUnq2(){
  if (unq2State.promise) return unq2State.promise;
  unq2State.promise = fetch(`${DATA_BASE}/unqualified_v2.json?v=${Date.now()}`)
    .then(r=>{ if(!r.ok) throw new Error('HTTP '+r.status); return r.json(); })
    .then(json=>{
      // fix269：已关店剔除——问题汇总 entries + rectify 明细行全部过滤
      //   （聚合层 aggregate.js 各店循环已按 CLOSED_STORES 跳过，这里是 unq2 数据层兜底，
      //    让问题汇总页/整改追踪不再出现关店门店，且立即生效、无需等管线重跑 unq2）
      try{
        const closed = (typeof CLOSED_STORES !== 'undefined') ? CLOSED_STORES : [];
        if (closed.length && json){
          Object.keys(json.types || {}).forEach(tk=>{
            const t = json.types[tk];
            if (t && Array.isArray(t.entries)) t.entries = t.entries.filter(x=>closed.indexOf(String(x.sn||'').trim()) < 0);
          });
          if (Array.isArray(json.rectify)) json.rectify = json.rectify.filter(x=>closed.indexOf(String(x.sn||'').trim()) < 0);
        }
      }catch(_){}
      unq2State.data = json; unq2State.loaded = true; onUnq2Ready(json);
    })
    .catch(e=>{ unq2State.promise = null; throw e; });
  return unq2State.promise;
}

// fix192：unq2 到达后两件事——
//   ① 把全量 rectify 逐报告明细挂到 window.__UNQ2_RECT_ROWS，aggregate.js 的
//      aggregateRange 会按当前区间构建「按报告类型」的整改映射（CG/ZJ/SP 各归各板块）；
//   ② 若主视图已按旧口径（混合）渲染过，重跑一次聚合+渲染让整改数按类型生效；
//      首次渲染尚未发生时不重跑（之后的 aggregateRange 自然会带上类型数据）。
function onUnq2Ready(json){
  try{
    window.__UNQ2_RECT_ROWS = (json && Array.isArray(json.rectify)) ? json.rectify : [];
    // 用户正停在「整改追踪」tab 时，立即重绘汇总区+明细（否则要等下次切 tab）
    const sup = $('unqRectify');
    if (sup && sup.classList.contains('active')) renderUnqSupervision();
    if (appData && currentStart && typeof tryAggregateRange === 'function'){
      tryAggregateRange(currentStart, currentEnd).catch(()=>{});
    }
  }catch(err){}
}

function unq2RangeEntries(){
  const d = unq2State.data; if(!d) return [];
  const t = d.types && d.types[unq2State.type];
  let ents = (t && t.entries) || [];
  const s = (currentStart||'').slice(0,10), e = (currentEnd||'').slice(0,10);
  if (s) ents = ents.filter(x=>x.d >= s);
  if (e) ents = ents.filter(x=>x.d <= e);
  return ents;
}

function unq2BuildGroups(ents, dim){
  const groups = new Map();
  for (const x of ents){
    const key = dim==='cat' ? x.t : (x[dim] || '-');
    let g = groups.get(key);
    if (!g){ g = {key, count:0, reps:new Set(), stores:new Set(), probs:new Map(), ents:[]}; groups.set(key,g); }
    g.count++; g.reps.add(x.rid); g.stores.add(x.sn); g.ents.push(x);
    let p = g.probs.get(x.t);
    if (!p){ p = {t:x.t, cat:x.cat, count:0, reps:new Set(), stores:new Set(), photos:[], descs:[]}; g.probs.set(x.t,p); }
    p.count++; p.reps.add(x.rid); p.stores.add(x.sn);
    for (const im of (x.img||[])){
      const u = typeof im==='string' ? im : im.u;
      const ts = typeof im==='string' ? '' : im.ts;
      if (p.photos.length<8 && !p.photos.some(o=>o.u===u)) p.photos.push({u, sn:x.sn, rg:x.rg, ts, d:x.d});
    }
    if (x.desc && p.descs.length<3 && !p.descs.includes(x.desc)) p.descs.push(x.desc);
  }
  const arr = [...groups.values()];
  arr.forEach(g=>{ g.probs = [...g.probs.values()].sort((a,b)=>b.count-a.count); });
  return arr.sort((a,b)=>b.count-a.count);
}

let UNQ2_PHOTOS = []; // 弹窗照片池：{u, sn, rg, ts}
function unq2ViewPhoto(i){
  const p = UNQ2_PHOTOS[i]; if(!p) return;
  let ov = document.getElementById('unq2PhotoOverlay');
  if(!ov){
    ov = document.createElement('div');
    ov.id = 'unq2PhotoOverlay';
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.75);z-index:99999;display:flex;align-items:center;justify-content:center;padding:24px';
    ov.onclick = (e)=>{ if(e.target===ov) ov.remove(); };
    document.body.appendChild(ov);
  }
  ov.innerHTML = `
    <div style="background:#fff;border-radius:12px;max-width:min(92vw,900px);max-height:92vh;overflow:auto;padding:14px 16px" onclick="event.stopPropagation()">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:10px">
        <div style="font-size:14px;font-weight:600;color:#1A2A4A">
          ${html(p.sn||'未知门店')}
          <span style="color:#7a8399;font-weight:400;font-size:12px;margin-left:8px">区域：${html(p.rg||'-')}</span>
          <span style="color:#7a8399;font-weight:400;font-size:12px;margin-left:8px">拍摄时间：${html(p.ts||p.d||'-')}</span>
        </div>
        <button onclick="this.closest('#unq2PhotoOverlay').remove()" style="border:none;background:#f0f2f7;border-radius:6px;padding:4px 10px;cursor:pointer;font-size:13px">关闭 ✕</button>
      </div>
      <img src="${html(String(p.u||'').split('?')[0])}" referrerpolicy="no-referrer" style="width:100%;max-height:76vh;object-fit:contain;border-radius:8px;background:#f5f6f8" onerror="this.parentNode.innerHTML='<div style=&quot;padding:40px;text-align:center;color:#999&quot;>照片加载失败</div>'+this.parentNode.innerHTML">
    </div>`;
}
function unq2ImgHtml(photos){
  // photos: [{u,sn,rg,ts,d}]；点击当前页弹窗看原始大图（含门店/区域/拍摄时间）
  if (!photos || !photos.length) return '';
  const items = photos.map(p=> typeof p==='string' ? {u:p, sn:'', rg:'', ts:''} : p);
  return `<div style="display:flex;gap:8px;flex-wrap:wrap;margin:6px 0">` +
    items.map(p=>{
      const pid = UNQ2_PHOTOS.push(p) - 1;
      return `
      <span style="display:inline-block;text-align:center;cursor:zoom-in" onclick="unq2ViewPhoto(${pid})" title="点击查看原始照片">
        <img src="${html(p.u)}" loading="lazy" referrerpolicy="no-referrer" style="width:96px;height:72px;object-fit:cover;border-radius:6px;border:1px solid #e3e6ee;display:block" onerror="this.parentNode.style.display='none'">
        <span style="font-size:11px;color:#5a6377;display:block;max-width:96px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:2px">${html(p.sn||'')}${p.sn&&(p.ts||p.d)?' · ':''}${html((p.ts||p.d||'').slice(5,16))}</span>
      </span>`;
    }).join('') +
    `</div>`;
}

let UNQ2_GROUP_ENTS = {}; // 卡片id -> 该卡片全部原始条目（查看更多弹窗用）
// fix186：条目级整改状态徽章（isCorrected：0未整改/1已整改/2待审核=门店已提交待督导审核）
function unq2StBadge(st){
  if (st===2) return ' <span style="display:inline-block;background:#fff4e0;color:#B26A00;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:600">待审核</span>';
  if (st===3) return ' <span style="display:inline-block;background:#eceff1;color:#607d8b;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:600">无整改单</span>';
  if (st===1) return ' <span style="display:inline-block;background:#e8f5ee;color:#1e8e3e;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:600">已整改</span>';
  if (st===0) return ' <span style="display:inline-block;background:#fdecea;color:#C0392B;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:600">待整改</span>';
  return '';
}
function unq2ShowDetail(id){
  const ents = UNQ2_GROUP_ENTS[id] || [];
  if(!ents.length) return;
  const typeLabel = (UNQ2_TYPES.find(t=>t.k===unq2State.type)||{}).l || '';
  let ov = document.getElementById('unq2DetailOverlay');
  if(!ov){
    ov = document.createElement('div');
    ov.id = 'unq2DetailOverlay';
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99998;display:flex;align-items:flex-start;justify-content:center;padding:32px 16px';
    ov.onclick = (e)=>{ if(e.target===ov) ov.remove(); };
    document.body.appendChild(ov);
  }
  const row = x=>`
    <tr style="border-bottom:1px solid #eef0f5;vertical-align:top">
      <td style="padding:8px 10px;white-space:nowrap;font-weight:700;color:#1A2A4A">${html(x.sn||'-')}</td>
      <td style="padding:8px 10px;white-space:nowrap;color:#5a6377">${html(x.rg||'-')}</td>
      <td style="padding:8px 10px;white-space:nowrap;color:#5a6377">${html((x.d||'').slice(0,10))}</td>
      <td style="padding:8px 10px;white-space:nowrap"><span class="unq-item-cat">${html(typeLabel)}</span></td>
      <td style="padding:8px 10px;min-width:180px;color:#333">${html(x.t||'-')}${unq2StBadge(x.st)}<br><span class="unq-item-cat">${html(x.cat||'')}</span></td>
      <td style="padding:8px 10px;min-width:200px;color:#5a6377;font-size:12px">${html(x.desc||'-')}</td>
      <td style="padding:8px 10px">${(x.img&&x.img.length)?unq2ImgHtml(x.img.map(p=>Object.assign({},p,{sn:p.sn||x.sn,rg:p.rg||x.rg}))):'<span style="color:#999;font-size:12px">无照片</span>'}</td>
    </tr>`;
  ov.innerHTML = `
    <div style="background:#fff;border-radius:12px;width:min(96vw,1200px);max-height:92vh;overflow:auto;padding:16px 18px" onclick="event.stopPropagation()">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
        <div style="font-size:15px;font-weight:700;color:#1A2A4A">${html(id.split('|')[2]||'')} <span style="color:#c0392b;font-weight:600;margin-left:8px">共 ${ents.length} 条不合格记录</span></div>
        <button class="no-png-btn" onclick="sharePngModal()" style="border:none;background:#E8890C;color:#fff;border-radius:6px;padding:5px 12px;cursor:pointer;font-size:13px;margin-right:8px" title="把整份弹窗内容渲染成一张长图，复制后直接粘贴发送">🖼 图片</button>
        <button class="no-png-btn" onclick="openShareOverlay()" style="border:none;background:#2f6fed;color:#fff;border-radius:6px;padding:5px 12px;cursor:pointer;font-size:13px;margin-right:8px">🔗 分享本视图</button>
        <button class="no-png-btn" onclick="document.getElementById('unq2DetailOverlay').remove()" style="border:none;background:#f0f2f7;border-radius:6px;padding:5px 12px;cursor:pointer;font-size:13px">关闭 ✕</button>
      </div>
      <div style="overflow:auto"><table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr style="background:#f6f7fb;color:#5a6377;text-align:left">
          <th style="padding:8px 10px">门店</th><th style="padding:8px 10px">所属区域</th><th style="padding:8px 10px">检查日期</th>
          <th style="padding:8px 10px">报告类型</th><th style="padding:8px 10px">问题</th><th style="padding:8px 10px">问题点（检查人员录入）</th><th style="padding:8px 10px">查看照片</th>
        </tr></thead>
        <tbody>${ents.map(row).join('')}</tbody>
      </table></div>
    </div>`;
  // fix138：记录弹窗分享上下文，供「分享本视图」生成弹窗级链接（#u=）
  try{
    const parts = id.split('|');
    ov.dataset.share = JSON.stringify({m:'unq2', type:parts[0]||'CG', dim:parts[1]||'cat', key:parts.slice(2).join('|'), s:(currentStart||'').slice(0,10), e:(currentEnd||'').slice(0,10)});
  }catch(e){}
}

function unq2RenderChips(){
  const d = unq2State.data;
  $('unq2TypeChips').innerHTML = UNQ2_TYPES.map(t=>{
    const full = d && d.types && d.types[t.k];
    const n = full ? (full.entries||[]).filter(x=>{const s=(currentStart||'').slice(0,10),e=(currentEnd||'').slice(0,10);return (!s||x.d>=s)&&(!e||x.d<=e);}).length : 0;
    return `<button class="chip ${unq2State.type===t.k?'active':''}" data-k="${t.k}">${t.l} <b style="color:#c0392b">${n}</b></button>`;
  }).join('');
  $('unq2DimChips').innerHTML = UNQ2_DIMS.map(x=>
    `<button class="chip ${unq2State.dim===x.k?'active':''}" data-k="${x.k}">${x.l}</button>`).join('');
  $('unq2TypeChips').querySelectorAll('.chip').forEach(b=>b.onclick=()=>{ unq2State.type=b.dataset.k; unq2State.expanded={}; renderUnqSummary(); });
  $('unq2DimChips').querySelectorAll('.chip').forEach(b=>b.onclick=()=>{ unq2State.dim=b.dataset.k; unq2State.expanded={}; renderUnqSummary(); });
}

function unq2RenderTable(){
  const el = $('unq2Table');
  const ents = unq2RangeEntries();
  const label = (UNQ2_TYPES.find(t=>t.k===unq2State.type)||{}).l || '';
  const dimLabel = (UNQ2_DIMS.find(x=>x.k===unq2State.dim)||{}).l || '';
  if (!ents.length){
    el.innerHTML = `<div class="empty">该区间内「${html(label)}」暂无不合格数据</div>`;
    // fix173：空数据时同步清空 KPI 条，避免残留上一次渲染的「不合格条目 N」与「暂无数据」同屏
    $('unq2Kpi').innerHTML = '';
    return;
  }
  const groups = unq2BuildGroups(ents, unq2State.dim);
  const dimHead = unq2State.dim==='cat' ? '问题项' : (unq2State.dim==='ps' ? '组别' : '区域');
  const repN = new Set(ents.map(x=>x.rid)).size;
  const storeN = new Set(ents.map(x=>x.sn)).size;
  $('unq2Kpi').innerHTML = `
    <span class="badge">${html(label)}</span>
    <span>区间 ${html(currentStart||'-')} ~ ${html(currentEnd||'-')}</span>
    <span>｜不合格条目 <b style="color:#c0392b">${ents.length}</b></span>
    <span>｜涉及报告 <b>${repN}</b></span>
    <span>｜涉及门店 <b>${storeN}</b></span>
    <span style="margin-left:auto">${html(dimLabel)} · 点「查看更多」看该卡片完整记录与照片
      <button id="unq2KbBtn" style="margin-left:10px;border:1px solid #186BEB;background:#fff;color:#186BEB;border-radius:6px;padding:4px 10px;font-size:12px;cursor:pointer;font-weight:600">📖 巡检知识库</button></span>`;
  const cards = groups.map(g=>{
    const id = unq2State.type+'|'+unq2State.dim+'|'+g.key;
    UNQ2_GROUP_ENTS[id] = g.ents;
    const shown = g.probs.slice(0,3);
    const itemRow = p=>`
      <div class="unq-item-row">
        ${p.photos.length ? unq2ImgHtml(p.photos.slice(0,2))
          : `<div class="unq-item-img no-photo" style="display:flex;align-items:center;justify-content:center;font-size:11px;color:#999">无图</div>`}
        <div class="unq-item-body" style="flex:1;min-width:0">
          <div class="unq-item-title" style="font-size:13px;font-weight:600;color:#333;line-height:1.45">${html(p.t)}
            <span style="color:#c0392b;font-weight:700;margin-left:4px">${p.count}次</span></div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:3px">
            <span class="unq-item-cat">${html(p.cat||'-')}</span>
            <span style="color:#7a8399;font-size:11px">${p.reps.size} 份报告 · ${p.stores.size} 家门店</span>
          </div>
        </div>
      </div>`;
    const metaLine = unq2State.dim==='cat'
      ? `<span class="unq-item-cat">${html(g.probs[0]?(g.probs[0].cat||'-'):'-')}</span>`
      : `涉及问题项 <b>${g.probs.length}</b>`;
    return `
      <div class="unq-card">
        <div class="unq-card-head">
          <div>
            <div class="unq-card-title">${html(g.key)}</div>
            <div class="unq-card-meta">${metaLine}${unq2State.dim!=='cat'?` · ${g.stores.size} 家门店 · ${g.reps.size} 份报告`:''}</div>
          </div>
          <span class="unq-card-badge">不合格 ${g.count} 项</span>
        </div>
        <div class="unq-card-stats">
          <span>高发问题 Top${Math.min(3,g.probs.length)}</span>
        </div>
        <div class="unq-card-items">${shown.map(itemRow).join('')}</div>
        <div style="margin-top:8px;display:flex;gap:12px">
          <a href="javascript:void(0)" class="unq2-detail" data-id="${html(id)}" style="font-size:13px;color:#186BEB;text-decoration:none;font-weight:600">查看更多 (${g.ents.length} 条记录)</a>
        </div>
      </div>`;
  }).join('');
  el.innerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:14px">${cards}</div>`;
  el.querySelectorAll('.unq2-detail').forEach(a=>{
    a.onclick = ()=>unq2ShowDetail(a.dataset.id);
  });
  const kbBtn = $('unq2KbBtn');
  if(kbBtn) kbBtn.onclick = unq2ShowKb;
}

/* ---------- 巡检知识库：问题分级标准 / 闭环率口径 / 整改处置规则 ---------- */
const UNQ2_KB = {
  crit: ['温度','过期','变质','腐败','发霉','异味','交叉','生熟','虫','鼠','蟑','异物','毛发','留样','健康证','直接入口','裸露','消毒','中毒','疑似'],
  mod:  ['标签','效期','记录','储存','存放','解冻','洗手','手套','口罩','工作帽','清洁','清洗','垃圾','废油','食材','原料','冰箱','冷柜','货架','离墙离地','返库','先进先出']
};
function unq2ShowKb(){
  const critList = UNQ2_KB.crit.map(k=>`<span style="display:inline-block;background:#fdecea;color:#C0392B;border-radius:4px;padding:2px 8px;margin:2px;font-size:12px;font-weight:600">${k}</span>`).join('');
  const modList = UNQ2_KB.mod.map(k=>`<span style="display:inline-block;background:#fff4e0;color:#B26A00;border-radius:4px;padding:2px 8px;margin:2px;font-size:12px">${k}</span>`).join('');
  const ov = document.createElement('div');
  ov.id = 'unq2KbOverlay';
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:99990;display:flex;align-items:center;justify-content:center;padding:20px';
  ov.innerHTML = `
    <div style="background:#fff;border-radius:14px;max-width:860px;width:100%;max-height:88vh;display:flex;flex-direction:column;overflow:hidden">
      <div style="display:flex;justify-content:space-between;align-items:center;padding:16px 22px;border-bottom:1px solid #eef0f5">
        <div style="font-size:17px;font-weight:700;color:#1A2A4A">📖 巡检知识库 · 问题分级与整改闭环标准</div>
        <button onclick="document.getElementById('unq2KbOverlay').remove()" style="border:none;background:#f0f2f7;border-radius:6px;padding:5px 12px;cursor:pointer;font-size:13px">关闭 ✕</button>
      </div>
      <div style="overflow:auto;padding:20px 24px;font-size:13.5px;line-height:1.75;color:#333">
        <div style="font-size:15px;font-weight:700;margin-bottom:6px">一、问题分级标准（对标国际连锁餐饮审计体系）</div>
        <div style="margin-bottom:14px">系统按<b>问题标题中的关键词</b>自动分级，命中优先级：C &gt; M &gt; L（一条问题同时涉及多级时按最高级计）。</div>
        <div style="border-left:4px solid #C0392B;background:#fdf6f5;border-radius:0 8px 8px 0;padding:12px 16px;margin-bottom:10px">
          <b style="color:#C0392B">C · Critical 关键食安问题</b> —— 直接食安风险，<b>72 小时内必须整改并复检</b><br>
          <span style="color:#666;font-size:12.5px">命中关键词：</span>${critList}
        </div>
        <div style="border-left:4px solid #E67E22;background:#fffaf2;border-radius:0 8px 8px 0;padding:12px 16px;margin-bottom:10px">
          <b style="color:#B26A00">M · Moderate 流程执行缺陷</b> —— 未命中 C 类，但属于流程/规范执行问题，<b>30 天整改窗口</b><br>
          <span style="color:#666;font-size:12.5px">命中关键词：</span>${modList}
        </div>
        <div style="border-left:4px solid #7f8c9b;background:#f7f9fb;border-radius:0 8px 8px 0;padding:12px 16px;margin-bottom:16px">
          <b style="color:#4a5a70">L · Minor 一般不规范</b> —— 未命中以上任何关键词，纳入例行辅导，随下次巡检跟踪
        </div>
        <div style="font-size:15px;font-weight:700;margin:16px 0 6px">二、整改闭环率口径</div>
        <div style="background:#f6f8fc;border-radius:8px;padding:12px 16px;margin-bottom:8px">
          <b>整改闭环率 = 已闭环记录数 ÷ 问题记录总数</b><br>
          · 某条问题记录，若为该「门店 + 问题」的<b>第 1 次出现</b> → 计为<b>已闭环</b>（整改后未再犯）<br>
          · <b>第 2 次及以后</b>出现 → 计为<b>未闭环</b>（上次整改未落实，每多出现一次多记一条）<br>
          · 从未发生该问题的门店<b>不进入公式</b>（不作为分母，避免注水）
        </div>
        <div style="color:#8a5a00;background:#fff8e8;border-radius:8px;padding:10px 14px;margin-bottom:16px">
          ⚠️ 同一门店同一问题重复出现 ≥2 次，视作<b>最严重信号</b>：单店重复 = 管理闭环问题，跨店共性 = 培训/标准问题，第二次出现即按系统性问题升级处理（复检触发、责任到人、与考核挂钩）。
        </div>
        <div style="font-size:15px;font-weight:700;margin:16px 0 6px">三、门店合格率达标线</div>
        <div>合格门店 ÷ 已巡检门店：直营组达标线 <b>90 分</b> · 新店运营组 <b>90 分</b> · 加盟营运组 <b>80 分</b>。报告分按检查项数计（合格=1），不做百分制换算。</div>
      </div>
    </div>`;
  document.body.appendChild(ov);
  ov.addEventListener('click', e=>{ if(e.target===ov) ov.remove(); });
}

function renderUnqSummary(){
  const el = $('unq2Table');
  if (!unq2State.loaded){
    el.innerHTML = `<div class="empty">正在读取问题汇总数据…</div>`;
    loadUnq2().then(()=>{ if ($('unqSummary2').classList.contains('active')) renderUnqSummary(); })
      .catch(()=>{ el.innerHTML = `<div class="empty">问题汇总数据加载失败，请稍后重试</div>`; });
    return;
  }
  unq2RenderChips();
  unq2RenderTable();
}

function renderUnqSnapshotBar(){
  const el = $('unqSnapshotBar');
  if(!el || !unqData) return;
  const snapStart = unqData.startDate || '';
  const snapEnd = unqData.endDate || '';
  const cachedAt = unqLoadedAt || '';
  const userStart = currentStart || '';
  const userEnd = currentEnd || '';
  const mismatch = userStart && userEnd && (snapStart !== userStart || snapEnd !== userEnd);
  el.innerHTML = `
    <span class="badge">快照区间 ${snapStart} ~ ${snapEnd}</span>
    <span>（每日凌晨 01:00 自动更新；最新抓取 ${cachedAt || '-'}）</span>
    ${mismatch ? `<span style="margin-left:auto">⚠️ 与右上角当前选择 (${userStart} ~ ${userEnd}) 不一致——本面板展示的是定时快照，不受日期切换影响</span>` : ''}
  `;
  el.className = 'unq-snapshot-bar' + (mismatch ? ' warn' : '');
}

function unqItemRow(item, withCount=true){
  const countHtml = withCount ? `<span style="color:#c0392b;font-weight:600">${item.count}次</span>` : '';
  return `
    <div class="unq-item-row" data-cid="${item.contentId||''}">
      ${unqItemImg(item.contentId)}
      <div class="unq-item-body">
        <div class="unq-item-title">${html(item.title)} ${countHtml}</div>
        <span class="unq-item-cat">${html(item.category)}</span>
      </div>
    </div>`;
}

/* ---------- 按门店分类（卡片） ---------- */
function buildUnqStoreTypeChips(){
  const types = [
    {k:'cg', l:'常规巡检（QSC）'},
    {k:'self', l:'每日自检'},
    {k:'video', l:'视频巡检'},
    {k:'all', l:'全部类型'},
  ];
  const el = $('unqStoreTypeChips');
  if(!el) return;
  el.innerHTML = types.map(t=>
    `<button class="chip ${unqStoreType===t.k?'active':''}" data-t="${t.k}">${t.l}</button>`
  ).join('');
  el.querySelectorAll('.chip').forEach(btn=>{
    btn.onclick = ()=>{ unqStoreType = btn.dataset.t; buildUnqStoreTypeChips(); renderUnqStore(); };
  });
}

function renderUnqStore(){
  buildUnqStoreTypeChips();
  const search = ($('unqStoreSearch').value||'').trim().toLowerCase();
  const el = $('unqStoreCards');
  if(!el) return;

  // 自检 / 全部类型 / 视频巡检：数据源不同，用简化的门店卡片渲染
  if(unqStoreType !== 'cg'){
    let src = [];
    let planTypeForLink = 'CG';
    if(unqStoreType === 'self'){ src = unqData.selfStoreRank || []; planTypeForLink = 'ZJ'; }
    else if(unqStoreType === 'all'){ src = unqData.allStoreRank || []; planTypeForLink = null; }
    else if(unqStoreType === 'video'){
      // 视频巡检门店来自主看板 videoInspection.stores（有分门店，含 score / unqualifiedItems）
      src = (appData.videoInspection && appData.videoInspection.stores || []).map(v=>({
        store: v.storeName, region: v.region, position: v.position,
        avgScore: v.score, reportCount: v.reportCount,
        reportId: v.reportId, signId: v.signId, unqualifiedItems: v.unqualifiedItems,
      }));
    }
    // fix77：视频巡检数据源 videoInspection.stores 是企业级汇总，本面板未单独维护该视图。
    //   给一个明确引导，免得用户以为"数据没了"。
    if(unqStoreType === 'video' && src.length === 0){
      el.innerHTML = `<div class="empty" style="padding:60px 16px;text-align:center">
        <div style="font-size:14px;color:#666;margin-bottom:6px">视频巡检门店明细在本面板暂未单独汇总，</div>
        <div style="font-size:13px;color:#888">请到上方「视频巡检」主面板查看各区域视频巡检门店详情。</div>
      </div>`;
      return;
    }
    // fix77：全部类型无数据时提供重试入口
    if(unqStoreType === 'all' && src.length === 0){
      el.innerHTML = `<div class="empty" style="padding:40px 16px;text-align:center">
        <div style="font-size:14px;color:#666;margin-bottom:6px">全部类型门店汇总尚未生成。</div>
        <button type="button" style="display:inline-block;padding:6px 14px;background:#186BEB;color:#fff;border:0;border-radius:6px;cursor:pointer;font-size:13px;margin-top:4px" onclick="unqData=null;loadUnqualified()">点此重新加载</button>
      </div>`;
      return;
    }
    const rows = src.filter(s=>
      (s.store||'').toLowerCase().includes(search) ||
      (s.region||'').toLowerCase().includes(search)
    );
    el.innerHTML = rows.map(s=>`
      <div class="unq-card">
        <div class="unq-card-head">
          <div>
            <div class="unq-card-title">${html(s.store)}</div>
            <div class="unq-card-meta">${html(s.region)} · ${html(s.position)}</div>
          </div>
          <span class="unq-card-badge">${s.avgScore != null ? s.avgScore + ' 分' : '无分'}</span>
        </div>
        <div class="unq-card-stats">
          <span>报告数 <b>${s.reportCount != null ? s.reportCount : '-'}</b></span>
          ${s.unqualifiedItems != null ? `<span>不合格 <b>${s.unqualifiedItems}</b></span>` : ''}
          ${s.lastDate ? `<span>最近 <b>${html(s.lastDate)}</b></span>` : ''}
        </div>
        <div class="unq-card-actions">
          ${unqStoreType === 'video' ? (s.reportId ? reportLink(s, '查看报告', 'SP') : '<span style="color:#999">暂无视频报告编号</span>') : reportLink(s, '查看报告', s.planType || planTypeForLink)}
        </div>
      </div>
    `).join('') || '<div class="empty">无数据</div>';
    return;
  }

  const rows = (unqData.byStore||[]).filter(s=>
    (s.store||'').toLowerCase().includes(search) ||
    (s.region||'').toLowerCase().includes(search)
  );
  el.innerHTML = rows.map(s=>`
    <div class="unq-card">
      <div class="unq-card-head">
        <div>
          <div class="unq-card-title">${html(s.store)}</div>
          <div class="unq-card-meta">${html(s.region)} · ${html(s.position)}</div>
        </div>
        <span class="unq-card-badge">不合格 ${s.unqCount} 项</span>
      </div>
      <div class="unq-card-stats">
        <span>涉及问题项 <b>${s.itemCount}</b></span>
        <span>${(s.topItems||[]).length ? `高发问题 Top${Math.min(s.topItems.length,3)}` : '无高发问题'}</span>
      </div>
      <div class="unq-card-items">
        ${(s.topItems||[]).slice(0,3).map(t=>unqItemRow(t)).join('')}
      </div>
    </div>
  `).join('') || '<div class="empty">无数据</div>';
  refreshUnqPhotos(el);
}

function showUnqStoreDetail(storeEnc, regionEnc, positionEnc){
  const store = decodeURIComponent(storeEnc||'');
  const region = decodeURIComponent(regionEnc||'');
  const modal = $('unqItemModal') || document.createElement('div');
  if(!modal.id){ modal.id='unqItemModal'; modal.className='modal'; document.body.appendChild(modal); }
  modal.style.display='flex';
  modal.onclick = e => { if(e.target===modal) modal.style.display='none'; };
  modal.innerHTML = `<div class="modal-box"><div class="modal-header"><h3>${html(store)} · 不合格明细</h3><button class="modal-close" onclick="$('unqItemModal').style.display='none'">&times;</button></div><div class="modal-body">加载中…</div></div>`;
  // 从 itemStoreMap 里找出该门店的所有问题项
  const items = [];
  const itemMap = unqData.itemStoreMap || {};
  const itemLookup = {};
  (unqData.byItem||[]).forEach(i=> itemLookup[i.contentId] = i);
  Object.entries(itemMap).forEach(([cid, list])=>{
    const row = list.find(r=>r.store === store);
    if(!row) return;
    const info = itemLookup[cid];
    if(!info) return;
    items.push({contentId: cid, title: info.title, category: info.category, count: row.count});
  });
  items.sort((a,b)=> b.count - a.count);
  const body = modal.querySelector('.modal-body');
  body.innerHTML = `
    <p class="modal-sub">区域：${html(region)} · 共 ${items.length} 项不合格</p>
    <div class="unq-card-items" id="unqStoreDetailItems">
      ${items.map(t=>unqItemRow(t)).join('') || '<span class="empty">无明细</span>'}
    </div>
  `;
  refreshUnqPhotos(body);
}

/* ---------- 按问题分类（分类芯片 + 卡片） ---------- */
function buildUnqItemCategoryChips(){
  const cats = ['__all__', ...new Set((unqData.byItem||[]).map(i=>i.category).filter(Boolean).sort())];
  const el = $('unqItemCategoryChips');
  if(!el) return;
  el.innerHTML = cats.map(c=>{
    const label = c==='__all__' ? '全部' : c;
    return `<button class="chip ${unqItemCategory===c?'active':''}" data-cat="${html(c)}">${html(label)}</button>`;
  }).join('');
  el.querySelectorAll('.chip').forEach(btn=>{
    btn.onclick = ()=>{ unqItemCategory = btn.dataset.cat; buildUnqItemCategoryChips(); renderUnqItem(); };
  });
}

function renderUnqItem(){
  buildUnqItemCategoryChips();
  const search = ($('unqItemSearch').value||'').trim().toLowerCase();
  const rows = (unqData.byItem||[]).filter(i=>{
    const matchCat = unqItemCategory === '__all__' || i.category === unqItemCategory;
    const matchSearch = (i.title||'').toLowerCase().includes(search) || (i.category||'').toLowerCase().includes(search);
    return matchCat && matchSearch;
  }).sort((a,b)=> b.unqCount - a.unqCount);
  const el = $('unqItemCards');
  if(!el) return;
  el.innerHTML = rows.map(i=>`
    <div class="unq-card">
      <div class="unq-card-head">
        <div>
          <div class="unq-card-title">${html(i.title)}</div>
          <div class="unq-card-meta">${html(i.category)}</div>
        </div>
        <span class="unq-card-badge">${i.unqCount} 次</span>
      </div>
      <div class="unq-card-stats">
        <span>涉及门店 <b>${i.storeCount}</b></span>
        <span>巡检次数 <b>${i.inspectCount}</b></span>
        <span>不合格率 <b class="${rateClass(i.unqRate*100)}">${fmtRate(i.unqRate)}</b></span>
      </div>
      <div class="unq-card-items">
        ${unqItemImg(i.contentId)}
        <div style="font-size:12px;color:#666">点击展开查看涉及门店 / 照片</div>
      </div>
      <div class="unq-card-actions">
        <span class="link-btn" onclick="showUnqItemDetail(${i.contentId}, '${encodeURIComponent(i.title||'')}', '${encodeURIComponent(i.category||'')}', ${i.unqCount})">查看门店 / 照片</span>
      </div>
    </div>
  `).join('') || '<div class="empty">无数据</div>';
  refreshUnqPhotos(el);
}

/* ---------- 按区域分类（区域芯片 + 门店卡片） ---------- */
function buildUnqRegionChips(){
  const regs = ['__all__', ...new Set((unqData.byStore||[]).map(s=>s.region).filter(Boolean).sort())];
  const el = $('unqRegionChips');
  if(!el) return;
  el.innerHTML = regs.map(r=>{
    const label = r==='__all__' ? '全部' : r;
    return `<button class="chip ${unqRegionFilter===r?'active':''}" data-reg="${html(r)}">${html(label)}</button>`;
  }).join('');
  el.querySelectorAll('.chip').forEach(btn=>{
    btn.onclick = ()=>{ unqRegionFilter = btn.dataset.reg; buildUnqRegionChips(); renderUnqRegion(); };
  });
}

function renderUnqRegion(){
  buildUnqRegionChips();
  const search = ($('unqRegionSearch').value||'').trim().toLowerCase();
  const groups = {};
  (unqData.byStore||[]).forEach(s=>{
    if(unqRegionFilter !== '__all__' && s.region !== unqRegionFilter) return;
    if(search && !(s.region||'').toLowerCase().includes(search) && !(s.store||'').toLowerCase().includes(search)) return;
    (groups[s.region] = groups[s.region] || []).push(s);
  });
  const el = $('unqRegionCards');
  if(!el) return;
  el.innerHTML = Object.entries(groups).sort((a,b)=> b[1].reduce((s,r)=>s+r.unqCount,0) - a[1].reduce((s,r)=>s+r.unqCount,0)).map(([region, stores])=>{
    const totalUnq = stores.reduce((s,r)=>s+r.unqCount, 0);
    const totalItem = stores.reduce((s,r)=>s+r.itemCount, 0);
    return `
      <div class="unq-region-section">
        <div class="unq-region-title">${html(region)} <span class="count">${stores.length} 家门店 · ${totalUnq} 项不合格 · ${totalItem} 个问题项</span></div>
        <div class="unq-card-grid unq-region-grid">
          ${stores.sort((a,b)=> b.unqCount - a.unqCount).map(s=>`
            <div class="unq-card">
              <div class="unq-card-head">
                <div class="unq-card-title">${html(s.store)}</div>
                <span class="unq-card-badge">${s.unqCount} 项</span>
              </div>
              <div class="unq-card-meta" style="margin-bottom:8px">${html(s.position)} · ${s.itemCount} 个问题项</div>
              <div class="unq-card-items">
                ${(s.topItems||[]).slice(0,2).map(t=>unqItemRow(t)).join('')}
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }).join('') || '<div class="empty">无数据</div>';
  refreshUnqPhotos(el);
}


function buildUnqStoreRankTypeChips(){
  const types = [
    {k:'all', l:'全部类型'},
    {k:'cg', l:'常规巡检（QSC）'},
    {k:'self', l:'每日自检'},
    {k:'video', l:'视频巡检'},
  ];
  const el = $('unqStoreRankTypeChips');
  if(!el) return;
  el.innerHTML = types.map(t=>`
    <button class="fbtn ${unqStoreRankType===t.k?'active':''}" data-t="${t.k}">${t.l}</button>
  `).join('');
  el.querySelectorAll('.fbtn').forEach(btn=>{
    btn.onclick = ()=>{
      unqStoreRankType = btn.dataset.t;
      buildUnqStoreRankTypeChips();
      renderUnqStoreRank();
    };
  });
}

function renderUnqStoreRank(){
  buildUnqStoreRankTypeChips();
  const search = ($('unqStoreRankSearch').value||'').trim().toLowerCase();
  let src = [];
  if(unqStoreRankType === 'cg') src = unqData.storeRank || [];
  else if(unqStoreRankType === 'self') src = unqData.selfStoreRank || [];
  else if(unqStoreRankType === 'video') src = [];
  else src = unqData.allStoreRank || [];

  const rows = src.filter(s=>
    (s.store||'').toLowerCase().includes(search) ||
    (s.region||'').toLowerCase().includes(search)
  ).slice().sort((a,b)=> (b.avgScore ?? -Infinity) - (a.avgScore ?? -Infinity));
  $('unqStoreRankTable').innerHTML = `
    <thead><tr>
      <th>排名</th><th>门店</th><th>区域</th><th>不合格项数</th><th>慧运营巡检得分</th><th>操作</th>
    </tr></thead>
    <tbody>
      ${rows.map((s,idx)=>`
        <tr>
          <td>${idx+1}</td>
          <td>${html(s.store)}</td>
          <td>${html(s.region)}</td>
          <td>${s.unqReports != null ? s.unqReports : '-'}</td>
          <td class="${scoreClass(s.avgScore)}">${s.avgScore != null ? s.avgScore : '-'}</td>
          <td>${reportLink(s, '巡检报告', s.planType || (unqStoreRankType==='self'?'ZJ':'CG'))}</td>
        </tr>
      `).join('')}
      ${rows.length===0?'<tr><td colspan="6" class="empty">无数据</td></tr>':''}
    </tbody>
  `;
}

function renderUnqRegionRank(){
  // 倒序：区域平均分从高到低（高分排前），无分数的排最后
  const rows = (unqData.regionRank || []).slice().sort((a,b)=>{
    const av = a.avgScore != null ? a.avgScore : -Infinity;
    const bv = b.avgScore != null ? b.avgScore : -Infinity;
    return bv - av;
  });
  $('unqRegionRankTable').innerHTML = `
    <thead><tr>
      <th>排名</th><th>区域</th><th>有分门店数</th><th>总不合格项</th><th>门店分数区间</th><th>区域平均分</th><th>整改率</th><th>操作</th>
    </tr></thead>
    <tbody>
      ${rows.map((r,idx)=>`
        <tr>
          <td>${idx+1}</td>
          <td>${html(r.region)}</td>
          <td>${r.scoredStoreCount || 0}</td>
          <td>${r.unqCount || 0}</td>
          <td>${r.minScore != null && r.maxScore != null ? r.minScore + '-' + r.maxScore : '-'}</td>
          <td class="${scoreClass(r.avgScore)}">${r.avgScore != null ? r.avgScore : '-'}</td>
          <td>${fmtRate(r.rectifyRate || 0)}</td>
          <td><span class="link-btn" onclick="showRegionStoresByName('${encodeURIComponent(r.region||'')}')">查看门店</span></td>
        </tr>
      `).join('')}
      ${rows.length===0?'<tr><td colspan="8" class="empty">无数据</td></tr>':''}
    </tbody>
  `;
}

function showRegionStoresByName(regionEnc){
  const region = decodeURIComponent(regionEnc || '');
  // 从主看板数据里找该区域的门店
  const stores = (appData && appData.stores || []).filter(s=>(s.region||'') === region);
  const modal = $('regionModal');
  if(!modal) return;
  regionModalSnapshot();$('regionModalTitle').textContent = `${html(region)} · 门店清单`;
  $('regionModalSub').textContent = `共 ${stores.length} 家门店`;
  $('regionModalTable').innerHTML = `
    <thead><tr><th>门店</th><th>组别</th><th>得分</th><th>报告</th></tr></thead>
    <tbody>
      ${stores.length ? stores.map(s=>`
        <tr>
          <td>${html(s.storeName)}</td>
          <td>${html(s.position)}</td>
          <td class="${scoreClass(s.score)}">${s.score>0?s.score:'-'}</td>
          <td>${reportLink(s, '巡检报告', 'CG')}</td>
        </tr>
      `).join('') : '<tr><td colspan="4" class="empty">该区域暂无门店数据</td></tr>'}
    </tbody>
  `;
  modal.classList.add('active');
}

// ===== fix127：门店督办（巡检变化对比 + 整改追踪），替代原「门店高发问题」 =====
let unqCmpVerdict = '__all__';   // __all__ / 差了 / 好了 / 持平
let unqCmpPs = '__all__';        // 组别筛选
let unqCmpRg = '__all__';        // 区域筛选
let unqRfType = '__all__';       // __all__ / CG / ZJ / SP / AI
let unqRfPs = '__all__';         // 组别筛选
let unqRfRg = '__all__';         // 区域筛选
let unqRfDone = '__all__';       // 整改状态筛选（fix182）：__all__ / done(已完成) / undone(未完成)

function renderUnqSupervision(){
  const active = document.querySelector('#unqSubTabs .subtab.active')?.dataset.sub;
  if (active === 'unqCompare') renderUnqCompare();
  else if (active === 'unqRectify') renderUnqRectify();
}

function renderUnqCompare(){
  const d = unq2State.data;
  let rows = (d && d.cgCompare) || [];
  const s = (currentStart||'').slice(0,10), e = (currentEnd||'').slice(0,10);
  // fix231：上次或本次巡检日期任一落在区间内即显示——培训组跨月巡检（如上次9-21→本次10-10）
  // 原先只按本次日期(cd)判定，9月月报里培训组整组消失
  const hitRange = d => (!s || d >= s) && (!e || d <= e);
  if (s || e) rows = rows.filter(x=>hitRange(x.cd) || hitRange(x.pd));
  // fix215：solo 锁组先过滤再计数——保证结论芯片数字与下方列表口径一致
  if (window.__soloCmp) rows = rows.filter(x=>x.ps === '培训组');
  // 结论芯片
  const verdicts = ['__all__','差了','好了','持平'];
  const chipsEl = $('unqCmpVerdictChips');
  const cnt = v=>v==='__all__' ? rows.length : rows.filter(x=>x.verdict===v).length;
  chipsEl.innerHTML = verdicts.map(v=>
    `<button class="chip ${unqCmpVerdict===v?'active':''}" data-v="${v}">${v==='__all__'?'全部':v} <b style="color:#c0392b">${cnt(v)}</b></button>`).join('');
  chipsEl.querySelectorAll('.chip').forEach(b=>b.onclick=()=>{ unqCmpVerdict=b.dataset.v; renderUnqCompare(); });
  if (unqCmpVerdict !== '__all__') rows = rows.filter(x=>x.verdict===unqCmpVerdict);
  // 组别 / 区域下拉筛选（fix129）
  const psList = [...new Set(rows.map(x=>x.ps).filter(Boolean))].sort();
  const rgList = [...new Set(rows.map(x=>x.rg).filter(Boolean))].sort();
  // fix215：solo 分享页组别锁死「培训组」——不参与 psList 重置，下拉禁用只读（fix196 同款）
  if (window.__soloCmp){
    unqCmpPs = '培训组';
  } else if (!psList.includes(unqCmpPs)) unqCmpPs = '__all__';
  if (!rgList.includes(unqCmpRg)) unqCmpRg = '__all__';
  const psSel = $('unqCmpPsSel'), rgSel = $('unqCmpRgSel');
  const optHtml = (list, label)=>`<option value="__all__">全部${label}（${list.length}）</option>` + list.map(v=>`<option value="${html(v)}">${html(v)}</option>`).join('');
  if (window.__soloCmp){
    // fix215 锁死态：固定单选项 + 禁用，样式降透明+灰底提示不可改（fix196 同款）
    psSel.innerHTML = `<option value="培训组">组别：培训组（已锁定）</option>`;
    psSel.value = '培训组';
    psSel.disabled = true;
    psSel.style.background = '#f3f5fa';
    psSel.style.opacity = '.85';
    psSel.title = '分享视图已锁定组别：培训组';
  } else {
    psSel.innerHTML = optHtml(psList, '组别');
    psSel.value = unqCmpPs;
    psSel.onchange = ()=>{ unqCmpPs = psSel.value; renderUnqCompare(); };
  }
  rgSel.innerHTML = optHtml(rgList, '区域');
  rgSel.value = unqCmpRg;
  rgSel.onchange = ()=>{ unqCmpRg = rgSel.value; renderUnqCompare(); };
  if (unqCmpPs !== '__all__') rows = rows.filter(x=>x.ps===unqCmpPs);
  if (unqCmpRg !== '__all__') rows = rows.filter(x=>x.rg===unqCmpRg);
  const search = ($('unqCmpSearch').value||'').trim().toLowerCase();
  if (search) rows = rows.filter(x=>(x.sn+' '+(x.rg||'')).toLowerCase().includes(search));

  if (!rows.length){ $('unqCmpList').innerHTML = '<div class="empty">当前区间/筛选下暂无可对比的巡检报告（需同店有两次常规巡检）</div>'; return; }

  const itemLine = (it, kind, card)=>{
    if (kind==='imp') return `<div style="margin:3px 0;font-size:12px">✅ ${html(it.t)}${it.pdesc?`<span style="color:#7a8399">（上次：${html(it.pdesc)}）</span>`:''}</div>`;
    const icon = it.rep30 ? '⚠️' : '🔴';
    // fix131：对比卡片照片补上门店/区域（数据源 commit_imgs 只有 u/ts）
    const photos = (it.photos||[]).map(p=>Object.assign({}, p, {sn: p.sn||card.sn, rg: p.rg||card.rg}));
    return `<div style="margin:3px 0;font-size:12px">${icon} ${html(it.t)}${it.desc?`<span style="color:#5a6377">（${html(it.desc)}）</span>`:''}${photos.length?unq2ImgHtml(photos):''}</div>`;
  };
  window.__cmpItemLine = itemLine;
  // fix230：列表仅折叠概要；点门店名打开单店弹窗报告（图片/分享按钮在弹窗内）
  window.__cmpRows = {};
  rows.forEach(x=>{ window.__cmpRows[encodeURIComponent(x.sn + '|' + x.cd)] = x; });
  $('unqCmpList').innerHTML = rows.map(x=>{
    const vc = x.verdict==='好了' ? '#1e8e3e' : (x.verdict==='差了' ? '#c0392b' : '#b8860b');
    const arrow = x.verdict==='好了' ? '↓' : (x.verdict==='差了' ? '↑' : '→');
    const key = encodeURIComponent(x.sn + '|' + x.cd);
    const sum = [];
    if (x.repeated.length) sum.push(`<span style="color:#c0392b;font-weight:700">⚠️ 连续不合格 ${x.repeated.length} 项（复发，最需督办）</span>`);
    if (x.regressed.length) sum.push(`<span style="color:#c0392b;font-weight:700">新劣化 ${x.regressed.length} 项（上次合格，本次不合格）</span>`);
    if (x.improved.length) sum.push(`<span style="color:#1e8e3e;font-weight:700">已改善 ${x.improved.length} 项</span>`);
    return `
    <div class="unq-card" style="margin-bottom:12px">
      <div class="unq-card-head" style="cursor:pointer" onclick="openCmpDetail('${key}')" title="点击查看该门店对比报告">
        <div>
          <div class="unq-card-title" style="color:#2f6fed;text-decoration:underline dotted">${html(x.sn)} <span style="font-size:11px;color:#7a8399;text-decoration:none;font-weight:400">查看报告 ›</span></div>
          <div class="unq-card-meta">${html(x.rg||'-')} · ${html(x.ps||'-')} · 上次 ${html(x.pd)} → 本次 ${html(x.cd)}</div>
        </div>
        <span class="unq-card-badge" style="background:${vc};color:#fff">${x.verdict} ${arrow} 不合格 ${x.pu}→${x.cu}</span>
      </div>
      ${sum.length?`<div style="padding:6px 12px;border-top:1px solid #eef0f5;font-size:12px;display:flex;gap:14px;flex-wrap:wrap">${sum.join('')}</div>`:''}
    </div>`;
  }).join('');
}

// fix230：单店对比报告弹窗——点门店名打开，含完整明细 + 🖼图片 / 🔗分享本店 按钮
window.openCmpDetail = function(key){
  const x = (window.__cmpRows||{})[key];
  if(!x) return;
  let ov = document.getElementById('cmpDetailOverlay');
  if(!ov){ ov = document.createElement('div'); ov.id = 'cmpDetailOverlay'; document.body.appendChild(ov); }
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:99997;display:flex;align-items:center;justify-content:center;padding:20px';
  ov.onclick = e => { if(e.target === ov) ov.remove(); };
  const vc = x.verdict==='好了' ? '#1e8e3e' : (x.verdict==='差了' ? '#c0392b' : '#b8860b');
  const arrow = x.verdict==='好了' ? '↓' : (x.verdict==='差了' ? '↑' : '→');
  const itemLine = window.__cmpItemLine || (()=>'');
  const body = `
    ${x.repeated.length?`<div style="font-size:12px;font-weight:700;color:#c0392b;margin:4px 0">⚠️ 连续不合格（复发，最需督办 ${x.repeated.length} 项）</div>${x.repeated.map(it=>itemLine(it,'rep',x)).join('')}`:''}
    ${x.regressed.length?`<div style="font-size:12px;font-weight:700;color:#c0392b;margin:8px 0 2px">新劣化 ${x.regressed.length} 项（上次合格，本次不合格）</div>${x.regressed.map(it=>itemLine(it,'reg',x)).join('')}`:''}
    ${x.improved.length?`<div style="font-size:12px;font-weight:700;color:#1e8e3e;margin:8px 0 2px">已改善 ${x.improved.length} 项（上次不合格，本次合格）</div>${x.improved.map(it=>itemLine(it,'imp',x)).join('')}`:''}
    ${(!x.repeated.length && !x.regressed.length && !x.improved.length)?'<div class="empty">两次巡检无项目变化</div>':''}`;
  ov.innerHTML = `
    <div style="background:#fff;border-radius:12px;max-width:760px;width:100%;max-height:88vh;display:flex;flex-direction:column;box-shadow:0 12px 40px rgba(0,0,0,.25)" onclick="event.stopPropagation()">
      <div id="cmpDetailBody" style="padding:16px 18px;overflow:auto">
        <div class="unq-card-head" style="padding:0 0 8px">
          <div>
            <div class="unq-card-title">${html(x.sn)}</div>
            <div class="unq-card-meta">${html(x.rg||'-')} · ${html(x.ps||'-')} · 上次 ${html(x.pd)} → 本次 ${html(x.cd)}</div>
          </div>
          <span class="unq-card-badge" style="background:${vc};color:#fff">${x.verdict} ${arrow} 不合格 ${x.pu}→${x.cu}</span>
        </div>
        <div style="border-top:1px solid #eef0f5;padding-top:8px">${body}</div>
      </div>
      <div style="padding:10px 18px;border-top:1px solid #eef0f5;display:flex;gap:8px;justify-content:flex-end;flex-shrink:0">
        <button onclick="sharePngCompare('${key}')" style="border:none;background:#E8890C;color:#fff;border-radius:6px;padding:7px 16px;cursor:pointer;font-size:13px" title="把该门店对比报告渲染成一张图片，复制后直接粘贴发送">🖼 图片</button>
        <button onclick="cmpShareView('${key}')" style="border:none;background:#2f6fed;color:#fff;border-radius:6px;padding:7px 16px;cursor:pointer;font-size:13px" title="生成该门店的只读分享链接（对方可点照片看大图）">🔗 分享本店</button>
        <button onclick="document.getElementById('cmpDetailOverlay').remove()" style="border:none;background:#f0f2f7;color:#1A2A4A;border-radius:6px;padding:7px 16px;cursor:pointer;font-size:13px">关闭</button>
      </div>
    </div>`;
};

// fix230：单店「分享本店」——solo='cmp' + sn 定向到该门店（接收方可展开明细、点照片看大图）
window.cmpShareView = function(key){
  const x = key ? (window.__cmpRows||{})[key] : null;
  const st = { t:'unqualifiedDetail', sub:'unqCompare', s:(currentStart||''), e:(currentEnd||''), ro:1, solo:'cmp' };
  if(x) st.sn = x.sn;
  const url = location.origin + location.pathname + '#s=' + b64uEnc(JSON.stringify(st));
  window.openShareOverlay(url);
};

// fix230：生成图片——传 key 时只截弹窗里该门店的报告；不传时截整份对比列表（兼容旧调用）
window.sharePngCompare = async function(key){
  const escHtml = s => String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  const showTip = (h, sticky) => {
    let ov = document.getElementById("pngShareTip");
    if (!ov) { ov = document.createElement("div"); ov.id = "pngShareTip"; ov.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center;padding:24px"; document.body.appendChild(ov); }
    ov.onclick = e => { if (e.target === ov && !sticky) ov.remove(); };
    ov.innerHTML = `<div style="background:#fff;border-radius:12px;max-width:640px;width:100%;padding:18px 20px;max-height:90vh;overflow:auto" onclick="event.stopPropagation()">${h}</div>`;
    return ov;
  };
  const single = key ? (window.__cmpRows||{})[key] : null;
  const target = single ? document.getElementById('cmpDetailBody') : document.getElementById('unqCompare');
  if(!target){ return; }
  showTip('<div style="font-size:14px;color:#1A2A4A">⏳ 正在生成图片，请稍候…</div>');
  try {
    await window._loadHtml2canvas();
    target.querySelectorAll("img").forEach(im=>{ try{ im.crossOrigin = "anonymous"; im.loading = 'eager'; }catch(e){} });
    /* fix287：长图截不全修复——目标在 max-height:88vh + overflow:auto 的弹窗卡片里，
       html2canvas 克隆时保留祖先裁剪，内容超过一屏只画出可视部分。
       截图瞬间临时解除弹窗卡片高度限制 / 目标 overflow，截完恢复。 */
    const _restoreClip = [];
    try {
      let anc = target.parentElement;
      while (anc && anc !== document.body) {
        const cs = getComputedStyle(anc);
        if ((cs.maxHeight && cs.maxHeight !== 'none') || (cs.overflow !== 'visible' && cs.overflowY !== 'visible')) {
          _restoreClip.push([anc, anc.style.cssText]);
          anc.style.maxHeight = 'none';
          anc.style.overflow = 'visible';
        }
        anc = anc.parentElement;
      }
      if (getComputedStyle(target).overflow !== 'visible') {
        _restoreClip.push([target, target.style.cssText]);
        target.style.overflow = 'visible';
      }
    } catch(e) {}
    const s2=(currentStart||'').slice(0,10), e2=(currentEnd||'').slice(0,10);
    const title = (single ? ('常规巡检·同店对比·' + single.sn) : '常规巡检·同店变化对比') + (s2||e2 ? `(${s2||'…'}~${e2||'…'})` : '');
    const canvas = await html2canvas(target, {
      useCORS: true, backgroundColor: "#ffffff", scale: 2, logging: false,
      width: target.scrollWidth || undefined, height: target.scrollHeight || undefined,
      windowWidth: target.scrollWidth || undefined, windowHeight: target.scrollHeight || undefined,
      scrollX: 0, scrollY: 0,
      /* fix281：不能 ignore 目标元素所在的祖先容器——cmpDetailBody 在 cmpDetailOverlay 里，
         祖先被剔除后 html2canvas 在克隆 iframe 中找不到元素，报 "Unable to find element in cloned iframe"。
         这些浮层都在 body 下、不在截图目标子树内，本就不会被画进长图，无需 ignore。 */
      ignoreElements: el => ["shareOverlay","pngShareTip","shareRoBar"].includes(el.id)
    });
    try { for (const [el, css] of _restoreClip) el.style.cssText = css; } catch(e) {}
    const blob = await new Promise(r => canvas.toBlob(r, "image/png"));
    let copied = false;
    try { await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]); copied = true; } catch (e) {}
    const dataUrl = canvas.toDataURL("image/png");
    const fname = title.replace(/[\\/:*?"<>|]/g, "").trim() + ".png";
    if (copied) {
      showTip(`<div style="font-size:15px;font-weight:700;color:#1A2A4A;margin-bottom:6px">✅ 图片已复制</div>
        <div style="font-size:12px;color:#7a8399;margin-bottom:10px">直接到微信/企微聊天窗口 <b>Ctrl+V 粘贴</b>即可发送，无需保存文件。</div>
        <img src="${dataUrl}" style="width:100%;border:1px solid #e3e6ee;border-radius:8px">
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px">
          <a download="${fname}" href="${dataUrl}" style="background:#f0f2f7;color:#1A2A4A;border-radius:8px;padding:8px 18px;cursor:pointer;font-size:13px;text-decoration:none">下载文件</a>
          <button onclick="document.getElementById('pngShareTip').remove()" style="background:#2f6fed;color:#fff;border:none;border-radius:8px;padding:8px 18px;cursor:pointer;font-size:13px">完成</button>
        </div>`, true);
    } else {
      showTip(`<div style="font-size:15px;font-weight:700;color:#1A2A4A;margin-bottom:6px">🖼 图片已生成</div>
        <div style="font-size:12px;color:#7a8399;margin-bottom:10px">浏览器未授权剪贴板，可「下载文件」后直接发送，或在图片上右键复制。</div>
        <img src="${dataUrl}" style="width:100%;border:1px solid #e3e6ee;border-radius:8px">
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px">
          <a download="${fname}" href="${dataUrl}" style="background:#2f6fed;color:#fff;border-radius:8px;padding:8px 18px;cursor:pointer;font-size:13px;text-decoration:none">下载文件</a>
          <button onclick="document.getElementById('pngShareTip').remove()" style="background:#f0f2f7;color:#1A2A4A;border:none;border-radius:8px;padding:8px 18px;cursor:pointer;font-size:13px">关闭</button>
        </div>`, true);
    }
  } catch (e) {
    showTip(`<div style="font-size:15px;font-weight:700;color:#e64340;margin-bottom:6px">生成失败</div><div style="font-size:12px;color:#7a8399">${escHtml(String(e && e.message || e))}<br>可改用「🔗 分享本店」按钮发链接。</div>
      <div style="display:flex;justify-content:flex-end;margin-top:10px"><button onclick="document.getElementById('pngShareTip').remove()" style="background:#f0f2f7;color:#1A2A4A;border:none;border-radius:8px;padding:8px 18px;cursor:pointer;font-size:13px">关闭</button></div>`, true);
  }
};

const UNQ_RF_TYPES = [
  {k:'__all__', l:'全部类型'},
  {k:'CG', l:'常规巡检（QSC）'},
  {k:'ZJ', l:'门店自检'},
  {k:'SP', l:'视频巡检'},
  {k:'AI', l:'AI慧检'},
];

// fix196：solo 分享页（整改追踪）「本月数据/上月数据」时段计算——
//   仅 window.__soloRect 模式下由 renderUnqRectify 读取覆盖日期过滤，
//   不写全局 currentStart/currentEnd，原看板完全不受影响。
function soloMonthRange(){
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth();   // 0-based
  const pad = n => String(n).padStart(2,'0');
  if (window.__soloMonth === 'last'){
    const py = m === 0 ? y - 1 : y, pm = m === 0 ? 11 : m - 1;
    const lastDay = new Date(py, pm + 1, 0).getDate();
    return [`${py}-${pad(pm+1)}-01`, `${py}-${pad(pm+1)}-${pad(lastDay)}`];
  }
  const lastDay = new Date(y, m + 1, 0).getDate();
  return [`${y}-${pad(m+1)}-01`, `${y}-${pad(m+1)}-${pad(lastDay)}`];
}

function renderUnqRectify(){
  const d = unq2State.data;
  let rows = (d && d.rectify) || [];
  const s0 = (currentStart||'').slice(0,10), e0 = (currentEnd||'').slice(0,10);
  let s = s0, e = e0;
  // fix196：solo 分享页——时段按钮（本月/上月）覆盖右上角全局日期区间
  if (window.__soloRect){
    const [ms, me] = soloMonthRange();
    s = ms; e = me;
    const mb = $('unqRfSoloMonthBar');
    if (mb){
      mb.style.display = 'flex';
      const items = [{k:'this', l:'本月数据'}, {k:'last', l:'上月数据'}];
      const cur = window.__soloMonth || 'this';
      mb.innerHTML = '<span style="font-size:12px;color:#7a8399;align-self:center">时段</span>' + items.map(m=>
        `<button class="chip ${cur===m.k?'active':''}" data-k="${m.k}">${m.l}</button>`).join('');
      mb.querySelectorAll('.chip').forEach(b=>b.onclick=()=>{ window.__soloMonth = b.dataset.k; renderUnqRectify(); });
    }
  } else {
    const mb = $('unqRfSoloMonthBar');
    if (mb){ mb.style.display = 'none'; mb.innerHTML = ''; }
  }
  if (s) rows = rows.filter(x=>x.d >= s);
  if (e) rows = rows.filter(x=>x.d <= e);
  // fix192：按报告类型汇总区（用户要求：整改追踪是全量看板，但要有汇总的地方）——
  //   只随右上角日期区间变化，不受下方类型/状态/组别/搜索筛选影响；明细表保持全量。
  //   口径与明细行一致：整改率 = done/total（应整改项），未完成 = total-done，待审核单列。
  const sumEl = $('unqRfSummary');
  if (sumEl){
    const order = ['CG','ZJ','SP','AI'];
    const names = {CG:'常规巡检（QSC）',ZJ:'门店自检',SP:'视频巡检',AI:'AI慧检'};
    const buckets = {};
    for (const x of rows){
      const t = x.typ || 'CG';
      const b = buckets[t] || (buckets[t] = {n:0,total:0,done:0,open:0,rev:0});
      b.n++; b.total += Number(x.total)||0; b.done += Number(x.done)||0;
      b.open += Number(x.open)||0; b.rev += Number(x.rev)||0;
    }
    const rateColor = r => r>=0.8 ? '#1e8e3e' : (r>=0.5 ? '#b8860b' : '#c0392b');
    const cardHtml = (label, b) => {
      const r = b.total ? b.done/b.total : null;
      const undone = Math.max(0, b.total - b.done);
      return `<div class="card" style="flex:1;min-width:180px;border:1px solid #eef1f6;border-radius:10px;padding:12px 14px">
        <div class="card-h">${html(label)}<span style="color:#98a2b3;font-weight:400;font-size:11px"> · ${b.n} 份报告</span></div>
        <div class="card-v" style="${r!=null?`color:${rateColor(r)}`:'color:#98a2b3'}">${r!=null ? (r*100).toFixed(1)+'%' : '—'}</div>
        <div class="card-sub">应整改 ${b.total} · 已整改 ${b.done} · 未完成 ${undone}${b.rev?` · 待审核 ${b.rev}`:''}</div>
      </div>`;
    };
    let cards = '';
    const allB = {n:0,total:0,done:0,open:0,rev:0};
    for (const t of order){ const b = buckets[t]; if(!b) continue; allB.n+=b.n; allB.total+=b.total; allB.done+=b.done; allB.open+=b.open; allB.rev+=b.rev; }
    if (allB.n) cards += cardHtml('全部类型', allB);
    for (const t of order){ if (buckets[t]) cards += cardHtml(names[t], buckets[t]); }
    for (const t of Object.keys(buckets)){ if (!order.includes(t)) cards += cardHtml(t, buckets[t]); }
    sumEl.innerHTML = cards || '<span style="color:#98a2b3;font-size:12px">当前区间暂无整改数据</span>';
  }
  const chipsEl = $('unqRfTypeChips');
  chipsEl.innerHTML = UNQ_RF_TYPES.map(t=>{
    const n = t.k==='__all__' ? rows.length : rows.filter(x=>x.typ===t.k).length;
    return `<button class="chip ${unqRfType===t.k?'active':''}" data-k="${t.k}">${t.l} <b style="color:#c0392b">${n}</b></button>`;
  }).join('');
  chipsEl.querySelectorAll('.chip').forEach(b=>b.onclick=()=>{ unqRfType=b.dataset.k; renderUnqRectify(); });
  if (unqRfType !== '__all__') rows = rows.filter(x=>x.typ===unqRfType);
  // 整改状态筛选（fix182）：全部 / 已完成（整改率100%） / 未完成
  const nDone = rows.filter(x=>x.done>=x.total).length;
  const doneEl = $('unqRfDoneChips');
  doneEl.innerHTML = [{k:'__all__',l:'全部'},{k:'done',l:'已完成'},{k:'undone',l:'未完成'}].map(t=>{
    const n = t.k==='__all__' ? rows.length : (t.k==='done' ? nDone : rows.length-nDone);
    return `<button class="chip ${unqRfDone===t.k?'active':''}" data-k="${t.k}">${t.l} <b style="color:#c0392b">${n}</b></button>`;
  }).join('');
  doneEl.querySelectorAll('.chip').forEach(b=>b.onclick=()=>{ unqRfDone=b.dataset.k; renderUnqRectify(); });
  if (unqRfDone==='done') rows = rows.filter(x=>x.done>=x.total);
  else if (unqRfDone==='undone') rows = rows.filter(x=>x.done<x.total);
  // 组别 / 区域下拉筛选（选项随类型与日期区间联动）
  const psList = [...new Set(rows.map(x=>x.ps).filter(Boolean))].sort();
  const rgList = [...new Set(rows.map(x=>x.rg).filter(Boolean))].sort();
  // fix196：solo 分享页组别锁死「培训组」——不参与 psList 重置，下拉禁用只读
  if (window.__soloRect){
    unqRfPs = '培训组';
  } else if (!psList.includes(unqRfPs)) unqRfPs = '__all__';
  if (!rgList.includes(unqRfRg)) unqRfRg = '__all__';
  const psSel = $('unqRfPsSel'), rgSel = $('unqRfRgSel');
  const optHtml = (list, label)=>`<option value="__all__">全部${label}（${list.length}）</option>` + list.map(v=>`<option value="${html(v)}">${html(v)}</option>`).join('');
  if (window.__soloRect){
    // 锁死态：固定单选项 + 禁用，样式降透明+灰底提示不可改
    psSel.innerHTML = `<option value="培训组">组别：培训组（已锁定）</option>`;
    psSel.value = '培训组';
    psSel.disabled = true;
    psSel.style.background = '#f3f5fa';
    psSel.style.opacity = '.85';
    psSel.title = '分享视图已锁定组别：培训组';
    psSel.onchange = null;
  } else {
    psSel.innerHTML = optHtml(psList, '组别');
    psSel.value = unqRfPs;
    psSel.disabled = false;
    psSel.style.background = '';
    psSel.style.opacity = '';
    psSel.title = '';
    psSel.onchange = ()=>{ unqRfPs = psSel.value; renderUnqRectify(); };
  }
  rgSel.innerHTML = optHtml(rgList, '区域');
  rgSel.value = unqRfRg;
  rgSel.onchange = ()=>{ unqRfRg = rgSel.value; renderUnqRectify(); };
  if (unqRfPs !== '__all__') rows = rows.filter(x=>x.ps===unqRfPs);
  if (unqRfRg !== '__all__') rows = rows.filter(x=>x.rg===unqRfRg);
  const search = ($('unqRfSearch').value||'').trim().toLowerCase();
  if (search) rows = rows.filter(x=>(x.sn+' '+(x.rg||'')).toLowerCase().includes(search));
  // fix254（12/7）：同一门店 + 同一报告类型在所选区间内按月度合并成一行，
  //   应整改/已整改/待整改/待审核累加，日期显示区间；不再一天一份重复刷屏。
  {
    const grp = new Map();
    for (const x of rows){
      const k = [x.sn||'', x.typ||'CG', x.rg||'', x.ps||''].join('||');
      let g = grp.get(k);
      if (!g){
        g = {sn:x.sn, rg:x.rg, ps:x.ps, typ:x.typ, total:0, done:0, open:0, rev:0,
             dmin:String(x.d||''), dmax:String(x.d||''), reports:0};
        grp.set(k, g);
      }
      g.total += Number(x.total)||0;
      g.done  += Number(x.done)||0;
      g.open  += Number(x.open)||0;
      g.rev   += Number(x.rev)||0;
      g.reports += 1;
      const dd = String(x.d||'');
      if (dd && dd < g.dmin) g.dmin = dd;
      if (dd && dd > g.dmax) g.dmax = dd;
    }
    rows = Array.from(grp.values()).map(g=>({
      ...g,
      d: g.dmin === g.dmax ? g.dmin : `${g.dmin} ~ ${g.dmax}`,
    }));
  }
  // 按整改率降序（同率按应整改项数多的在前）
  rows = rows.slice().sort((a,b)=>{
    const ra = a.total ? a.done/a.total : -1, rb = b.total ? b.done/b.total : -1;
    return rb - ra || b.total - a.total;
  });
  const tl = (UNQ_RF_TYPES.find(t=>t.k===unqRfType)||UNQ_RF_TYPES[0]).l;
  const total = rows.reduce((t,x)=>t+x.total,0), done = rows.reduce((t,x)=>t+x.done,0);
  const rateRow = x=>{
    const r = x.total ? x.done/x.total : 0;
    const color = r>=0.8 ? '#1e8e3e' : (r>=0.5 ? '#b8860b' : '#c0392b');
    return `<span style="color:${color};font-weight:700">${(r*100).toFixed(0)}%</span>（${x.done}/${x.total}）`;
  };
  // fix186：整改状态明细徽章——待整改(isCorrected=0)/待审核(=2，门店已提交待督导审核)，两者都计入「未完成」统计
  const stBadges = x=>{
    const open = x.open||0, rev = x.rev||0;
    let s = '';
    if (open>0) s += ` <span style="display:inline-block;background:#fdecea;color:#C0392B;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:600;margin-left:4px">待整改 ${open}</span>`;
    if (rev>0) s += ` <span style="display:inline-block;background:#fff4e0;color:#B26A00;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:600;margin-left:4px">待审核 ${rev}</span>`;
    return s;
  };
  // fix257（12/7）：门店自检类型 → 直营自检月报清单（图2样式，10列按门店一行）。
  //   常规QSC( CG )/视频(SP)/AI/全部类型 仍走原来的整改追踪表，完全不受影响。
  if (unqRfType === 'ZJ'){
    $('unqRfTable').innerHTML = renderSelfCheckRectTable(s, e);
    return;
  }
  $('unqRfTable').innerHTML = `
    <thead><tr>
      <th>门店</th><th>所属区域</th><th>组别</th><th>报告日期（区间）</th><th>报告类型</th><th title="直营门店自检月报口径：已完成 ÷ max(已完成, 当月天数×2)，封顶100%">本月完成率</th><th title="直营门店自检月报口径：已完成 ÷ max(已完成, 上月天数×2)，封顶100%">上月完成率</th><th>应整改项</th><th>已整改数</th><th>整改率</th>
    </tr></thead>
    <tbody>
      ${rows.map(x=>`
        <tr>
          <td style="white-space:nowrap;font-weight:700;color:#1A2A4A">${html(x.sn)}</td>
          <td style="white-space:nowrap;color:#5a6377">${html(x.rg||'-')}</td>
          <td style="white-space:nowrap;color:#5a6377">${html(x.ps||'-')}</td>
          <td style="white-space:nowrap">${html(x.d)}</td>
          <td><span class="unq-item-cat">${html((UNQ_RF_TYPES.find(t=>t.k===x.typ)||{}).l||x.typ)}</span></td>
          ${selfCompletionCells(x.sn)}
          <td>${x.total}</td>
          <td>${x.done}</td>
          <td>${rateRow(x)}${stBadges(x)}</td>
        </tr>`).join('')}
      ${rows.length===0?'<tr><td colspan="10" class="empty">当前区间/类型下暂无待整改报告</td></tr>':`<tr style="background:#f6f7fb;font-weight:700"><td colspan="7">合计（${html(tl)} · ${rows.length} 家门店）</td><td>${total}</td><td>${done}</td><td>${total?`<span style="color:${done/total>=0.8?'#1e8e3e':(done/total>=0.5?'#b8860b':'#c0392b')}">${(done/total*100).toFixed(1)}%</span>`:'-'}${stBadges({open:rows.reduce((t,x)=>t+(x.open||0),0),rev:rows.reduce((t,x)=>t+(x.rev||0),0)})}</td></tr>`}
    </tbody>
  `;
}


// fix120：全部报告类型的 v2 条目（按右上角日期区间过滤）
function unq2AllRangeEntries(){
  const d = unq2State.data; if(!d) return [];
  let ents = [];
  Object.values(d.types || {}).forEach(t=>{ ents = ents.concat((t && t.entries) || []); });
  const s = (currentStart||'').slice(0,10), e = (currentEnd||'').slice(0,10);
  if (s) ents = ents.filter(x=>x.d >= s);
  if (e) ents = ents.filter(x=>x.d <= e);
  return ents;
}


function buildUnqCategoryTopPositionChips(){
  const positions = ['__all__', ...new Set((unqData.byCategory||[]).flatMap(c=>c.positions||[]).filter(Boolean).sort())];
  const el = $('unqCategoryTopPositionChips');
  if(!el) return;
  el.innerHTML = positions.map(p=>{
    const label = p==='__all__' ? '全部组别' : p;
    return `<button class="chip ${unqCategoryTopPosition===p?'active':''}" data-pos="${html(p)}">${html(label)}</button>`;
  }).join('');
  el.querySelectorAll('.chip').forEach(btn=>{
    btn.onclick = ()=>{ unqCategoryTopPosition = btn.dataset.pos; buildUnqCategoryTopPositionChips(); renderUnqCategoryTop(); };
  });
}

function renderUnqCategoryTop(){
  buildUnqCategoryTopPositionChips();
  const search = ($('unqCategoryTopSearch').value||'').trim().toLowerCase();
  const rows = (unqData.byCategory||[])
    .filter(c=>{
      if(!(c.category||'').toLowerCase().includes(search)) return false;
      if(unqCategoryTopPosition !== '__all__' && !(c.positions||[]).includes(unqCategoryTopPosition)) return false;
      return true;
    })
    .sort((a,b)=> a.unqRate - b.unqRate);
  $('unqCategoryTopTable').innerHTML = `
    <thead><tr>
      <th>排名</th><th>分类</th><th>发现次数</th><th>占比</th><th>涉及门店</th><th>操作</th>
    </tr></thead>
    <tbody>
      ${rows.map((c,idx)=>`
        <tr>
          <td>${idx+1}</td>
          <td>${html(c.category)}</td>
          <td>${c.unqCount}</td>
          <td>${fmtRate(c.unqRate)}</td>
          <td>${c.storeUnqCount}</td>
          <td><span class="link-btn" onclick="showCategoryStoreDetail('${encodeURIComponent(c.category||'')}')">查看门店</span></td>
        </tr>
      `).join('')}
      ${rows.length===0?'<tr><td colspan="6" class="empty">无数据</td></tr>':''}
    </tbody>
  `;
}

function showCategoryStoreDetail(encCategory){
  const category = decodeURIComponent(encCategory || '');
  const list = (unqData.categoryStoreMap && unqData.categoryStoreMap[category]) || [];
  const modal = $('unqItemModal') || document.createElement('div');
  if(!modal.id){ modal.id='unqItemModal'; modal.className='modal'; document.body.appendChild(modal); }
  modal.style.display='flex';
  modal.onclick = e => { if(e.target===modal) modal.style.display='none'; };
  modal.innerHTML = `<div class="modal-box"><div class="modal-header"><h3>${html(category)} · 涉及门店</h3><button class="modal-close" onclick="$('unqItemModal').style.display='none'">&times;</button></div><div class="modal-body">加载中…</div></div>`;
  const filtered = unqCategoryTopPosition === '__all__' ? list : list.filter(s=>s.position === unqCategoryTopPosition);
  const storeRows = filtered.map(s=>`<tr><td>${html(s.store)}</td><td>${html(s.region||'')}</td><td>${html(s.position||'')}</td><td>${s.count}</td></tr>`).join('');
  modal.querySelector('.modal-body').innerHTML = `
    <p class="modal-sub">${filtered.length} 家门店涉及该问题</p>
    <table class="rank"><thead><tr><th>门店</th><th>区域</th><th>组别</th><th>出现次数</th></tr></thead><tbody>${storeRows || '<tr><td colspan="4" class="empty">无明细</td></tr>'}</tbody></table>
  `;
}

function renderCategoryStoreList(category){
  const list = (unqData.categoryStoreMap && unqData.categoryStoreMap[category]) || [];
  if(!list.length) return '<span class="empty">无明细</span>';
  return `<table class="rank" style="margin:0;background:#fff"><thead><tr><th>门店</th><th>区域</th><th>出现次数</th></tr></thead><tbody>` +
    list.map(s=>`<tr><td>${html(s.store)}</td><td>${html(s.region)}</td><td>${s.count}</td></tr>`).join('') +
    `</tbody></table>`;
}

async function showUnqItemDetail(contentId, encTitle, encCategory, unqCount){
  const title = decodeURIComponent(encTitle||'');
  const category = decodeURIComponent(encCategory||'');
  const modal = $('unqItemModal') || document.createElement('div');
  if(!modal.id){ modal.id='unqItemModal'; modal.className='modal'; document.body.appendChild(modal); }
  modal.style.display='flex';
  modal.onclick = e => { if(e.target===modal) modal.style.display='none'; };
  modal.innerHTML = `<div class="modal-box"><div class="modal-header"><div><h3>${html(title)}</h3><div style="font-size:12px;color:#666;margin-top:4px">${html(category)} · 不合格 ${unqCount||0} 次</div></div><button class="modal-close" onclick="$('unqItemModal').style.display='none'">&times;</button></div><div class="modal-body">加载中…</div></div>`;
  try{
    // fix28：改为读静态数据——门店清单来自 itemStoreMap，照片来自 itemPhotos（均由采集端写入 unqualified.json）
    const stores = (unqData.itemStoreMap || {})[contentId] || [];
    const storeRows = (stores||[]).map(s=>`<tr><td>${html(s.store)}</td><td>${html(s.region||'')}</td><td>${s.count}</td></tr>`).join('');
    const photos = itemPhotoUrls(contentId).map(u=>({url:u}));
    const photoRows = photos.map(p=>`<img src="${html(p.url)}" referrerpolicy="no-referrer" style="width:100%;max-width:140px;height:120px;object-fit:cover;border-radius:6px;cursor:pointer" onclick="window.open('${html(String(p.url||'').split('?')[0])}','_blank')">`).join('');
    modal.querySelector('.modal-body').innerHTML = `
      <h4>涉及门店</h4>
      <table class="rank"><thead><tr><th>门店</th><th>区域</th><th>次数</th></tr></thead><tbody>${storeRows || '<tr><td colspan="3" class="empty">无</td></tr>'}</tbody></table>
      <h4 style="margin-top:16px">现场照片（${photos.length} 张）</h4>
      <div class="unq-photo-grid">${photoRows || '<span class="empty">暂无照片</span>'}</div>
    `;
  }catch(e){
    modal.querySelector('.modal-body').innerHTML = '<span style="color:#c0392b">加载失败：'+html(e.message)+'</span>';
  }
}

function renderOverview(d){
  const avgScore = d.stores.filter(s=>s.score>0).length > 0
    ? (d.stores.reduce((sum,s)=>sum+(s.score>0?s.score:0),0) / d.stores.filter(s=>s.score>0).length).toFixed(1)
    : '0.0';
  const totalNeed = d.stores.reduce((sum,s)=>sum+s.needRectify,0);
  const totalRectified = d.stores.reduce((sum,s)=>sum+s.rectified,0);
  const totalExpired = d.stores.reduce((sum,s)=>sum+s.expired,0);
  const self = d.selfInspection || {};
  const video = d.videoInspection || {};
  const selfRate = self.totalExpected ? (self.totalCompleted/self.totalExpected*100).toFixed(1) : '0.0';
  $('overviewCards').innerHTML = `
    <div class="card"><div class="card-h"><span class="scope-tag scope-cg">常规巡检（QSC）</span>覆盖门店总数</div><div class="card-v">${d.totalStores}</div><div class="card-sub">五个组别组织树门店数之和</div></div>
    <div class="card"><div class="card-h"><span class="scope-tag scope-cg">常规巡检（QSC）</span>已检门店</div><div class="card-v">${d.totalInspected}</div><div class="card-sub">区间内产生巡检报告的门店</div></div>
    <div class="card"><div class="card-h"><span class="scope-tag scope-cg">常规巡检（QSC）</span>平均分</div><div class="card-v">${avgScore}</div><div class="card-sub">按慧运营 avgScore 聚合</div></div>
    <div class="card"><div class="card-h"><span class="scope-tag scope-cg">常规巡检（QSC）</span>需整改 / 已整改</div><div class="card-v">${totalNeed} / ${totalRectified}</div><div class="card-sub">逾期未整改 ${totalExpired}</div></div>
    <div class="card"><div class="card-h"><span class="scope-tag scope-zj">门店自检</span>已完成报告</div><div class="card-v">${self.totalCompleted || 0}</div><div class="card-sub">${self.realExpected ? '按任务排程应完成 ' + (self.totalExpected||0) : '按公式估算应完成 ' + (self.totalExpected||0)}，完成率约 ${selfRate}%</div></div>
  `;

  renderTopCategories(d);
}

function renderTopList(elId, items){
  const el = $(elId);
  if(!el) return;
  if(!items || items.length===0){
    el.innerHTML = '<li class="empty" style="border:none">暂无数据</li>';
    return;
  }
  const total = items.reduce((s,x)=>s+x.count,0) || 1;
  const max = Math.max(...items.map(x=>x.count)) || 1;
  el.innerHTML = items.map((x,idx)=>{
    const pct = (x.count/total*100).toFixed(1);
    const bar = (x.count/max*100).toFixed(1);
    return `<li>
      <div class="trow">
        <span class="tno">${idx+1}</span>
        <span class="tname" title="${html(x.category)}">${html(x.category)}</span>
        <span class="tpct">${pct}%</span>
      </div>
      <span class="tbar"><i style="width:${bar}%"></i></span>
    </li>`;
  }).join('');
}

// fix130：总览「巡检类型高发问题」板块已删除（与问题高发 v2 重复）
function renderTopCategories(d){}

function renderPositions(d){
  if(!d) return;
  // fix8：完全照搬 V1（原版根目录）做法——直接读 d.positions[i] 的所有字段，
  // 不再用 storePool 按区间实时聚合、不再用 baseline 兜底。
  // data.json 由 Actions 每日生成（含已排除测试门店的组织树门店数），
  // 这是时点恒定值，跨月份都是同一个"应覆盖门店数"，与 V1 完全一致。
  $('overviewPositions').innerHTML = (d.positions || []).map(p=>`
    <div class="pos-card">
      <div class="pos-title">${html(p.position)}<span class="scope-tag scope-cg">常规巡检（QSC）</span></div>
      <div class="pos-subtitle">常规巡检（QSC）汇总 · 不含门店自检 / 视频巡检</div>
      <div class="pos-meta">
        <div><span class="pv">${p.storeCount || 0}</span><span class="pl">门店数</span></div>
        <div><span class="pv">${p.inspectedCount || 0}</span><span class="pl">已巡检</span></div>
        <div><span class="pv">${p.submitRate != null ? p.submitRate : 0}%</span><span class="pl">完成率</span></div>
        <div><span class="pv">${p.avgScore || '0.0'}</span><span class="pl">平均分</span></div>
        <div><span class="pv">${p.unqualifiedItems || 0}</span><span class="pl">不合格项</span></div>
        <div><span class="pv">${p.qualifiedRate != null ? p.qualifiedRate : 0}%</span><span class="pl">合格率</span></div>
        <div><span class="pv">${(p.regions || []).length}</span><span class="pl">区域数</span></div>
      </div>
      <div class="reg-tags">${(p.regions || []).map(r=>`<span class="reg-tag">${html(r)}</span>`).join('')}</div>
    </div>
  `).join('');
}


function buildPosFilter(containerId, onChange){
  const d = appData;
  const positions = ['__all__'].concat(d.positions.map(p=>p.position));
  const labels = {'__all__':'全部组别'};
  d.positions.forEach(p=>labels[p.position]=p.position);
  const el = $(containerId);
  if(!el) return;
  el.innerHTML = positions.map(pos=>`
    <button class="fbtn ${pos===activePosFilter?'active':''}" data-pos="${html(pos)}">${html(labels[pos])}</button>
  `).join('');
  el.querySelectorAll('.fbtn').forEach(btn=>{
    btn.onclick = ()=>{
      activePosFilter = btn.dataset.pos;
      // fix48：换组别时，重置三个面板内的"区域二级筛选"（旧组别下的区域选择对新组别无意义）
      selfRankRegionFilter = '__all__';
      regularRankRegionFilter = '__all__';
      videoRankRegionFilter = '__all__';
      document.querySelectorAll('.pos-filter .fbtn').forEach(b=>{
        b.classList.toggle('active', b.dataset.pos===activePosFilter);
      });
      onChange();
    };
  });
}

function filterByPos(items){
  if(activePosFilter==='__all__') return items;
  return items.filter(x=>x.position===activePosFilter);
}

// fix48：门店分数排名内的「组别 → 区域」二级 chip。
// regions 是 string[]（当前选中组别下出现过的所有区域）。
function buildRankRegionFilter(containerId, regions, currentSel, onChange){
  const el = $(containerId);
  if(!el) return;
  const list = ['__all__'].concat(regions || []);
  el.innerHTML = list.map(reg=>{
    const label = reg === '__all__' ? '全部区域' : reg;
    return `<button class="fbtn rank-region-fbtn ${reg===currentSel?'active':''}" data-region="${html(reg)}">${html(label)}</button>`;
  }).join('');
  el.querySelectorAll('.rank-region-fbtn').forEach(btn=>{
    btn.onclick = ()=>{
      onChange(btn.dataset.region);
    };
  });
}

// fix48：取当前选中组别下的所有区域（来自 appData.positions.regions）
function regionsForActivePos(){
  if(activePosFilter === '__all__') return [];
  const pos = (appData.positions || []).find(p => p.position === activePosFilter);
  return (pos && pos.regions) || [];
}

function renderSelfInspection(d){
  const self = d.selfInspection || {};

  // 1. 区域汇总（fix238：报告类型筛选——全部 / 门店开店自检 / 打烊检查 / fix263 周检）
  const typeBtns = [
    {k:'__all__', l:'全部（门店自检）'},
    {k:'kaidian', l:'门店开店自检'},
    {k:'dayan',   l:'打烊检查'},
    {k:'week',    l:'周检'},
  ];
  const typeFilterEl = $('selfRegionTypeFilter');
  typeFilterEl.innerHTML = typeBtns.map(t =>
    `<button class="fbtn ${selfRegionTypeFilter===t.k?'active':''}" data-ty="${t.k}">${t.l}</button>`
  ).join('');
  typeFilterEl.querySelectorAll('.fbtn').forEach(btn=>{
    btn.onclick = ()=>{
      selfRegionTypeFilter = btn.dataset.ty || '__all__';
      renderSelfInspection(d);
    };
  });
  const ty = selfRegionTypeFilter;
  const tyLabel = {'__all__':'门店自检','kaidian':'门店开店自检','dayan':'打烊检查','week':'周检'}[ty];
  const titleEl = $('selfRegionTitle');
  if (titleEl) titleEl.textContent = '区域汇总 · ' + tyLabel;
  const isKd = ty === 'kaidian', isDy = ty === 'dayan', isWk = ty === 'week';
  // 按所选类型取数（全部=原口径；fix263 周检=week* 专用字段）
  const pick = (r, base, kd, dy) => isKd ? kd : (isDy ? dy : base);
  const pickWk = (r, wk) => isWk ? wk : null;

  buildPosFilter('selfRegionPosFilter', ()=>renderSelfInspection(d));
  const regionItems = filterByPos(self.regions || []);
  const rsearch = ($('selfRegionSearch').value||'').trim().toLowerCase();
  // fix38：按区域平均分降序，无平均分（-）排最后；同分按区域名兜底
  const rfiltered = regionItems
    .map(r=>{
      const sc = isWk ? r.weekAvgScore : pick(r, r.avgScore, r.kaidianAvgScore, r.dayanAvgScore);
      const hasScore = sc != null && sc > 0;
      return {r, hasScore, score: hasScore ? sc : -1};
    })
    .filter(x=>
      (x.r.region||'').toLowerCase().includes(rsearch) ||
      (x.r.position||'').toLowerCase().includes(rsearch)
    )
    .sort((a,b)=>{
      if(a.hasScore !== b.hasScore) return a.hasScore ? -1 : 1;
      if(a.hasScore) return b.score - a.score;
      return String(a.r.region||'').localeCompare(String(b.r.region||''),'zh');
    });
  $('selfRegionTable').innerHTML = `
    <thead><tr>
      <th>区域</th><th>组别</th><th>门店数</th>
      <th>应完成自检数</th><th>已完成</th>
      <th>合格份数</th><th>区域平均分</th>
      <th>完成率</th><th>点评率</th><th>合格率</th><th>待审核</th><th>整改率</th>
      <th>门店清单</th>
    </tr></thead>
    <tbody>
      ${rfiltered.map(({r})=>{
        const qTotal = (r.qualified||0) + (r.unqualified||0);
        const qRate = qTotal > 0 ? (r.qualified||0) / qTotal : 0;
        // 完成率 = 已完成 / 应完成（沿用系统口径，跟 V1 完全一致）
        const completionRate = r.completionRate != null
          ? r.completionRate
          : (r.expected > 0 ? Math.round((r.completed||0) / r.expected * 1000) / 10 : 0);
        // fix36：区域平均分 = 该区域有得分的门店各自平均分的平均（aggregate.js 已算）
        const regionAvgRaw = isWk ? r.weekAvgScore : pick(r, r.avgScore, r.kaidianAvgScore, r.dayanAvgScore);
        const regionAvg = (regionAvgRaw != null && regionAvgRaw > 0) ? regionAvgRaw : '-';
        const regionAvgCls = (regionAvg !== '-') ? scoreClass(regionAvg) : '';
        // fix238：分档指标（全部=原口径）；fix263：周检=week* 专用字段
        const vExpected = isWk ? r.weekExpected : pick(r, r.expected, r.kaidianExpected, r.dayanExpected);
        const vCompleted = isWk ? r.weekCompleted : pick(r, r.completed, r.kaidianCompleted, r.dayanCompleted);
        const vQualified = isWk ? (r.weekQualified||0) : pick(r, r.qualified||0, r.kaidianQualified||0, r.dayanQualified||0);
        const vUnq = isWk ? (r.weekUnqualified||0) : pick(r, r.unqualified||0, r.kaidianUnqualified||0, r.dayanUnqualified||0);
        const vRate = (vQualified + vUnq) > 0 ? vQualified / (vQualified + vUnq) : 0;
        const vCompletion = vExpected > 0 ? Math.round((vCompleted||0) / vExpected * 1000) / 10 : 0;
        return `
        <tr>
          <td>${html(r.region||'-')}</td>
          <td>${html(r.position||'-')}</td>
          <td>${r.storeCount || 0}</td>
          <td>${vExpected != null ? vExpected : '-'}</td>
          <td>${vCompleted != null ? vCompleted : 0}</td>
          <td>${vQualified || 0}</td>
          <td class="${regionAvgCls}">${regionAvg}</td>
          <td class="${rateClass(vCompletion)}">${vCompletion}%</td>
          <td class="${rateClass(r.reviewRate)}">${r.reviewRate != null ? r.reviewRate : 0}%</td>
          <td class="${rateClass(vRate*100)}">${(vQualified + vUnq) > 0 ? Math.round(vRate * 1000) / 10 + '%' : '-'}</td>
          <td>${(() => { const pa = regionPendingAudit(r); return pa > 0 ? `<span style="display:inline-block;background:#fff4e0;color:#B26A00;border-radius:4px;padding:1px 8px;font-weight:600">${pa}</span>` : 0; })()}</td>
          <td class="${rateClass(r.rectifyRate)}">${(r.rectified != null && (r.rectified + (r.needRectify||0)) > 0) ? r.rectifyRate + '%' : '-'}</td>
          <td><span class="link-btn" onclick="showSelfRegionStores('${encodeURIComponent(r.region||'')}', '${encodeURIComponent(r.position||'')}')">查看门店 &gt;</span></td>
        </tr>`;
      }).join('')}
      ${rfiltered.length===0?'<tr><td colspan="13" class="empty">无数据</td></tr>':''}
    </tbody>
  `;

  // 2. 组别组织（四张组别大卡）
  renderPositionCards('self', d);

  // 4. 门店分数排名及明细
  buildPosFilter('selfStoreRankPosFilter', ()=>renderSelfInspection(d));
  // fix48：组别已选时，渲染"区域二级 chip"；未选组别则不显示二级目录
  if(activePosFilter !== '__all__'){
    buildRankRegionFilter('selfStoreRankRegionFilter', regionsForActivePos(), selfRankRegionFilter, reg=>{
      selfRankRegionFilter = reg;
      renderSelfInspection(d);
    });
  } else {
    const _rfc = $('selfStoreRankRegionFilter'); if(_rfc) _rfc.innerHTML = '';
  }
  const rankSearch = ($('selfStoreRankSearch').value||'').trim().toLowerCase();
  const rankItems = filterByPos(self.rankStores || [])
    .filter(s=>s.avgScore>0)
    .filter(s => selfRankRegionFilter==='__all__' || s.region===selfRankRegionFilter)
    .filter(s=>(s.storeName||'').toLowerCase().includes(rankSearch))
    .sort((a,b)=> b.avgScore - a.avgScore);
  $('selfStoreRankTable').innerHTML = `
    <thead><tr><th>排名</th><th>门店</th><th>组别</th><th>区域</th><th>每日自检平均分</th><th>已点评次数</th><th>自检报告</th></tr></thead>
    <tbody>
      ${rankItems.map((s,idx)=>{
        const rank = idx+1;
        let cls = 'top-num';
        if(rank===1) cls += ' gold';
        else if(rank===2) cls += ' silver';
        else if(rank===3) cls += ' bronze';
        return `
          <tr>
            <td><span class="${cls}">${rank}</span></td>
            <td>${html(s.storeName)}</td>
            <td>${html(s.position)}</td>
            <td>${html(s.region)}</td>
            <td class="${scoreClass(s.avgScore)}">${s.avgScore}</td>
            <td>${s.scoreCount}</td>
            <td>${
              (s.reports && s.reports.length)
                ? `<span class="link-btn" onclick="showStoreSelfReports('${encodeURIComponent(s.storeName||'')}', '${encodeURIComponent(s.position||'')}', '${encodeURIComponent(s.region||'')}')">查看报告(${s.reports.length})</span>`
                : '<span style="color:#999">无报告</span>'
            }</td>
          </tr>
        `;
      }).join('')}
      ${rankItems.length===0?'<tr><td colspan="7" class="empty">无数据</td></tr>':''}
    </tbody>
  `;

  // 5. 高发问题汇总 —— 由 switchSubTab 触发（unqData 异步加载）
}

// fix268：区域汇总「待审核」列取数——动态聚合路径区域对象自带 pendingAudit；
// 静态 data.json 快照路径区域层暂无该字段 → 回退用区域 stores 里每店 pendingAudit 求和
function regionPendingAudit(r){
  if (r && r.pendingAudit != null) return rawSafeInt(r.pendingAudit);
  return ((r && r.stores) || []).reduce((a, s) => a + rawSafeInt(s.pendingAudit), 0);
}

function renderRegularInspection(d){
  // 1. 区域汇总
  buildPosFilter('regionPosFilter', ()=>renderRegularInspection(d));
  const items = filterByPos(d.regions);
  const search = ($('regionSearch').value||'').trim().toLowerCase();
  // fix52：区域汇总按平均分降序，无平均分排最后（与门店自检一致）
  const filtered = items
    .map(r=>({ r, hasScore: (r.avgScore!=null && r.avgScore>0), score: (r.avgScore!=null && r.avgScore>0) ? r.avgScore : -1 }))
    .filter(x=>
      (x.r.region||'').toLowerCase().includes(search) ||
      (x.r.position||'').toLowerCase().includes(search)
    )
    .sort((a,b)=>{
      if(a.hasScore !== b.hasScore) return a.hasScore ? -1 : 1;
      if(a.hasScore) return b.score - a.score;
      return String(a.r.region||'').localeCompare(String(a.r.region||''),'zh');
    })
    .map(x=>x.r);
  $('regionTable').innerHTML = `
    <thead><tr>
      <th>区域</th><th>组别</th><th>门店数</th><th>已巡检</th><th>完成率</th><th>平均分</th>
      <th>巡检项合格率</th>
      <th>应整改</th><th>已整改</th><th>未整改</th><th>待审核</th><th>整改率</th>
      <th>门店清单</th>
    </tr></thead>
    <tbody>
      ${filtered.map(r=>{
        // fix59：「应整改」= 累计应修（含已修）= 待修 + 已修，与整效率分母一致；
        //       「未整改」= 当前仍待修 = needRectify（仅未修部分）。
        const rectTotal = (r.needRectify||0) + (r.rectified||0);
        const rectRate = rectTotal > 0 ? Math.round((r.rectified||0) / rectTotal * 1000) / 10 : 0;
        const unrectified = Math.max(0, (r.needRectify||0) - (r.rectified||0));
        const pendAudit = regionPendingAudit(r);
        return `
        <tr>
          <td>${html(r.region)}</td>
          <td>${html(r.position)}</td>
          <td>${r.storeCount}</td>
          <td>${r.inspectedCount}</td>
          <td class="${rateClass(r.submitRate)}">${r.submitRate != null ? r.submitRate : 0}%</td>
          <td class="${scoreClass(r.avgScore)}">${r.avgScore || '-'}</td>
          <td class="${rateClass(r.qualifiedRate)}">${r.qualifiedRate != null ? r.qualifiedRate : 0}%</td>
          <td>${rectTotal}</td>
          <td>${r.rectified || 0}</td>
          <td>${unrectified}</td>
          <td>${pendAudit > 0 ? `<span style="display:inline-block;background:#fff4e0;color:#B26A00;border-radius:4px;padding:1px 8px;font-weight:600">${pendAudit}</span>` : 0}</td>
          <td class="${rateClass(rectRate)}">${rectTotal > 0 ? rectRate + '%' : '-'}</td>
          <td><span class="link-btn" onclick="showRegionStores('${encodeURIComponent(r.region||'')}', '${encodeURIComponent(r.position||'')}')">查看门店 &gt;</span></td>
        </tr>`;
      }).join('')}
      ${filtered.length===0?'<tr><td colspan="13" class="empty">无数据</td></tr>':''}
    </tbody>
  `;

  // 2. 组别组织（四张组别大卡：直营组·培训组 / 新店运营组 / 加盟营运组 / 新店筹建组）
  renderPositionCards('regular', d);

  // 4. 门店分数排名及明细
  buildPosFilter('regularStoreRankPosFilter', ()=>renderRegularInspection(d));
  // fix48：组别已选时，渲染"区域二级 chip"
  if(activePosFilter !== '__all__'){
    buildRankRegionFilter('regularStoreRankRegionFilter', regionsForActivePos(), regularRankRegionFilter, reg=>{
      regularRankRegionFilter = reg;
      renderRegularInspection(d);
    });
  } else {
    const _rfc = $('regularStoreRankRegionFilter'); if(_rfc) _rfc.innerHTML = '';
  }
  const rankSearch = ($('regularStoreRankSearch').value||'').trim().toLowerCase();
  const rankItems = filterByPos(d.stores)
    .filter(s=>s.score>0)
    .filter(s => regularRankRegionFilter==='__all__' || s.region===regularRankRegionFilter)
    .filter(s=>(s.storeName||'').toLowerCase().includes(rankSearch))
    .sort((a,b)=> b.score - a.score);
  $('regularStoreRankTable').innerHTML = `
    <thead><tr><th>排名</th><th>门店</th><th>组别</th><th>区域</th><th>常规巡检（QSC）得分</th><th>报告数</th><th>巡检报告</th><th>自检报告</th></tr></thead>
    <tbody>
      ${rankItems.map((s,idx)=>{
        const rank = idx+1;
        let cls = 'top-num';
        if(rank===1) cls += ' gold';
        else if(rank===2) cls += ' silver';
        else if(rank===3) cls += ' bronze';
        // fix216：自检报告列——与巡店报告分离，点开只看被标记自检的报告（fix195/203 同源 mk）
        const scReps = (s.reports || []).filter(r=>r.mk);
        const scCell = scReps.length
          ? `<span class="link-btn" style="color:#1a7f37" onclick="showStoreInspReports('CG','${encodeURIComponent(s.storeName||'')}','${encodeURIComponent(s.position||'')}',1)">查看自检(${scReps.length})</span>`
          : '<span style="color:#ccc">-</span>';
        return `
          <tr>
            <td><span class="${cls}">${rank}</span></td>
            <td>${html(s.storeName)}</td>
            <td>${html(s.position)}</td>
            <td>${html(s.region)}</td>
            <td class="${scoreClass(s.score)}">${s.score}</td>
            <td>${s.reportCount || 0}</td>
            <td>${(s.reports && s.reports.length > 1)
              ? `<span class="link-btn" onclick="showStoreInspReports('CG','${encodeURIComponent(s.storeName||'')}','${encodeURIComponent(s.position||'')}')">查看报告(${s.reports.filter(r=>!r.mk).length})</span>`
              : reportLink(s, '查看报告', 'CG')}</td>
            <td>${scCell}</td>
          </tr>
        `;
      }).join('')}
      ${rankItems.length===0?'<tr><td colspan="8" class="empty">无数据</td></tr>':''}
    </tbody>
  `;

  // 4.5 单店成绩查询（fix240：多月份并排 + 描述归纳 + 点分数开报告）
  try{ renderStoreQuery(d); }catch(e){ console.error('[storeQuery]', e); }

  // 5. 高发问题汇总 —— 由 switchSubTab 触发（unqData 异步加载后写 regularProblemsCards）
}

/* ===== fix240：单店成绩查询（QSC）============================ */
let storeQueryCache = null; // {months, rows}
function buildStoreQueryData(){
  const months = Object.keys(rawMonthCache).sort();
  const rows = {};
  for(const month of months){
    const payload = rawMonthCache[month]; if(!payload) continue;
    for(const [orgName, pdata] of Object.entries(payload.positions||{})){
      const posLabel = RAW_POSITION_LABELS[orgName] || orgName;
      for(const rep of (pdata.cg||[])){
        const sname=(rep.sn||'').trim();
        if(!sname || rawIsTestStore(sname)) continue;
        if(!rawInOrgNl(rep.nl, orgName)) continue;
        if(isSelfCheckMarked(rep, sname)) continue; // 自检不计分（fix195 同源）
        const key = posLabel+'||'+sname;
        const r = rows[key] || (rows[key]={storeName:sname, position:posLabel, orgPath:rep.nl, monthly:{}});
        (r.monthly[month] = r.monthly[month]||[]).push({rid:rep.rid||'', sid:rep.sid||'', d:rep.d||'', s:rawSafeFloat(rep.s,null), pass:rep.pass, tn:rep.tn||''});
      }
    }
  }
  return {months, rows: Object.values(rows)};
}
function sqAvg(list){
  const scored = (list||[]).filter(x=>x.s!=null && x.s>0);
  if(!scored.length) return null;
  return Math.round(scored.reduce((a,x)=>a+x.s,0)/scored.length*10)/10;
}
function sqDesc(row, months){
  const parts=[];
  const withRep = months.filter(m=>(row.monthly[m]||[]).length);
  const scores = withRep.map(m=>sqAvg(row.monthly[m])).filter(v=>v!=null);
  if(scores.length>=2){
    const diff = Math.round((scores[scores.length-1]-scores[0])*10)/10;
    parts.push(`走势 ${scores.map(v=>Math.round(v)).join('→')}${diff>0?'↑':(diff<0?'↓':'→')}`);
  } else if(scores.length===1){
    parts.push(`${withRep[0].slice(5)}月 ${Math.round(scores[0])} 分`);
  }
  const unq = months.reduce((a,m)=>a+(row.monthly[m]||[]).filter(x=>x.pass===false||Number(x.pass)===0).length,0);
  if(unq) parts.push(`不合格 ${unq} 份`);
  const miss = months.filter(m=>!(row.monthly[m]||[]).length).map(m=>m.slice(5)+'月');
  if(miss.length) parts.push(`失检：${miss.join('/')}`);
  if(!parts.length) parts.push('区间内无有效报告');
  return parts.join('；');
}
function renderStoreQuery(d){
  buildPosFilter('storeQueryPosFilter', ()=>renderRegularInspection(d));
  const monthKey = Object.keys(rawMonthCache).sort().join(',');
  if(!storeQueryCache || storeQueryCache.months.join(',')!==monthKey) storeQueryCache = buildStoreQueryData();
  const {months, rows} = storeQueryCache;
  if(!months.length){ $('storeQueryTable').innerHTML='<tbody><tr><td class="empty">月份数据尚未加载完成，请稍后再试</td></tr></tbody>'; return; }
  const regionOf = {};
  (d.stores||[]).forEach(s=>{ regionOf[s.position+'||'+s.storeName]=s.region; });
  const search=($('storeQuerySearch').value||'').trim().toLowerCase();
  const sf=$('storeQueryScoreFilter') ? ($('storeQueryScoreFilter').value||'__all__') : '__all__';
  // fix243：月份筛选 + 区域筛选（chips 风格与组别一致）
  const monthsAll = storeQueryCache.months;
  // fix276：null=全部月份；Set（可为空集）=仅显示勾选月份（空集=一个都不选）
  const monthsSel = (storeQueryMonthsSel==null) ? monthsAll : monthsAll.filter(m=>storeQueryMonthsSel.has(m));
  const mfEl=$('storeQueryMonthFilter');
  if(mfEl){
    const allSel = storeQueryMonthsSel==null;
    const sel = allSel ? new Set(monthsAll) : storeQueryMonthsSel;
    // fix274：月份改为下拉多选面板（月份越长不再撑爆一行）
    const label = allSel ? '全部月份' : `已选 ${sel.size} 个月`;
    // 按年份分组
    const byYear = {};
    monthsAll.forEach(m=>{ const y=m.slice(0,4); (byYear[y]=byYear[y]||[]).push(m); });
    mfEl.innerHTML = `<span style="font-size:12px;color:#666;align-self:center;margin-right:2px">月份：</span>`
      + `<span style="position:relative;display:inline-flex">`
      + `<button class="fbtn ${allSel?'active':''}" onclick="SQMonthPanelToggle(event)">${label} ▾</button>`
      + `<div id="sqMonthPanel" style="display:${storeQueryMonthPanelOpen?'flex':'none'};position:absolute;top:calc(100% + 4px);left:0;z-index:900;background:#fff;border:1px solid #e3e6ee;border-radius:10px;box-shadow:0 10px 28px rgba(0,0,0,.14);padding:12px 14px;flex-direction:column;gap:8px;min-width:240px;max-height:320px;overflow:auto">`
      + `<div style="display:flex;gap:12px;align-items:center">`
      + `<span class="link-btn" onclick="SQMonthPickAll()">全选</span>`
      + `<span class="link-btn" onclick="SQMonthClear()">清空</span>`
      + `<span style="flex:1"></span>`
      + `<span class="link-btn" onclick="SQMonthPanelClose()">收起</span>`
      + `</div>`
      + Object.keys(byYear).sort().reverse().map(y=>`
        <div>
          <div style="font-size:12px;font-weight:700;color:#555;margin-bottom:4px">${y} 年</div>
          <div style="display:flex;flex-wrap:wrap;gap:4px 12px">
            ${byYear[y].map(m=>`<label style="font-size:12px;display:inline-flex;align-items:center;gap:3px;cursor:pointer"><input type="checkbox" ${sel.has(m)?'checked':''} onchange="SQMonthCheck(this,'${m}')"> ${m.slice(5)}月</label>`).join('')}
          </div>
        </div>`).join('')
      + `</div></span>`;
  }
  const rcEl=$('storeQueryRegionChips');
  let regionList=[];
  if(rcEl){
    const setR=new Set();
    filterByPos(rows).forEach(r=>{ const rg=regionOf[r.position+'||'+r.storeName]; if(rg) setR.add(rg); });
    regionList=[...setR].sort((a,b)=>String(a).localeCompare(String(b),'zh'));
    rcEl.innerHTML = `<span style="font-size:12px;color:#666;align-self:center;margin-right:2px">区域：</span>`
      + `<button class="fbtn ${storeQueryRegion==='__all__'?'active':''}" onclick="SQRegionSet('__all__')">全部区域</button>`
      + regionList.map(rg=>`<button class="fbtn ${storeQueryRegion===rg?'active':''}" onclick="SQRegionSet('${html(encodeURIComponent(rg))}')">${html(rg)}</button>`).join('');
  }
  // fix241：门店勾选面板（未勾选=全部）
  const sqPanel=$('storeQueryStoreFilter');
  if(sqPanel){
    const storeList = filterByPos(rows)
      .filter(r=>storeQueryRegion==='__all__' || regionOf[r.position+'||'+r.storeName]===storeQueryRegion)
      .slice().sort((a,b)=>String(a.storeName).localeCompare(String(b.storeName),'zh'));
    const picked = storeQueryPicked || new Set();
    sqPanel.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:4px">
        <span style="font-size:12px;color:#666">勾选要比对的门店（当前已选 <b>${picked.size}</b>${storeQueryPicked?'，仅显示勾选门店':'，未勾选=显示全部'}）</span>
        <span class="link-btn" onclick="SQStorePickAll()">全选</span>
        <span class="link-btn" onclick="SQStorePickNone()">清空</span>
        <input type="text" class="search" placeholder="筛选门店…" style="width:150px;padding:2px 8px" oninput="SQPickFilter(this)">
      </div>
      <div style="display:flex;flex-wrap:wrap;gap:4px 14px;max-height:150px;overflow:auto;border:1px solid #e3e6ee;border-radius:6px;padding:8px">
        ${storeList.map(r=>{const key=r.position+'||'+r.storeName;return `<label style="font-size:12px;display:inline-flex;align-items:center;gap:3px;cursor:pointer"><input type="checkbox" ${picked.has(key)?'checked':''} onchange="SQStoreChange(this,'${encodeURIComponent(key)}')"> ${html(r.storeName)}</label>`;}).join('') || '<span style="font-size:12px;color:#999">无门店</span>'}
      </div>`;
  }
  const lineOf = pos => (pos||'').indexOf('加盟')>=0?80:90;
  let items = filterByPos(rows)
    .filter(r=>(r.storeName||'').toLowerCase().includes(search))
    .filter(r=>!storeQueryPicked || storeQueryPicked.has(r.position+'||'+r.storeName))
    .filter(r=>storeQueryRegion==='__all__' || regionOf[r.position+'||'+r.storeName]===storeQueryRegion)
    .map(r=>{
      const avgMonths = monthsSel.map(m=>sqAvg(r.monthly[m]));
      const valid = avgMonths.filter(v=>v!=null);
      const latest = valid.length?valid[valid.length-1]:null;
      const miss = monthsSel.some(m=>!(r.monthly[m]||[]).length);
      return {r, avgMonths, latest, miss};
    });
  if(sf==='pass') items=items.filter(x=>x.latest!=null && x.latest>=lineOf(x.r.position));
  else if(sf==='unpass') items=items.filter(x=>x.latest!=null && x.latest<lineOf(x.r.position));
  else if(sf==='miss') items=items.filter(x=>x.miss);
  items.sort((a,b)=>((b.latest!=null)-(a.latest!=null)) || ((b.latest||0)-(a.latest||0)) || String(a.r.storeName).localeCompare(String(b.r.storeName),'zh'));
  $('storeQueryTable').innerHTML=`
    <thead><tr><th>门店</th><th>组别</th><th>区域</th>${monthsSel.map(m=>`<th>${m.slice(5)}月得分</th>`).join('')}<th style="width:22%">描述（归纳）</th></tr></thead>
    <tbody>
      ${items.map(({r,avgMonths})=>`
        <tr>
          <td>${html(r.storeName)}</td>
          <td>${html(r.position)}</td>
          <td>${html(regionOf[r.position+'||'+r.storeName] || rawMatchRegion(r.orgPath, new Set()) || '-')}</td>
          ${monthsSel.map((m,i)=>{
            const list=r.monthly[m]||[];
            const v=avgMonths[i];
            if(!list.length) return '<td style="color:#ccc">—</td>';
            return `<td class="${v!=null?scoreClass(v):''}"><span class="link-btn" onclick="showStoreQueryMonthReports('${encodeURIComponent(r.position)}','${encodeURIComponent(r.storeName)}','${m}')">${v!=null?v:'未点评'}</span></td>`;
          }).join('')}
          <td style="font-size:12px;color:#555;text-align:left">${html(sqDesc(r, monthsSel))}</td>
        </tr>`).join('')}
      ${items.length===0?`<tr><td colspan="${monthsSel.length+4}" class="empty">无数据</td></tr>`:''}
    </tbody>`;
}
/* fix245：数据快照——把当前筛选下的单店成绩查询表格导出为一张图片（复制剪贴板+下载） */
window.SQExportSnapshot = async function(){
  const tbl = document.getElementById('storeQueryTable');
  if(!tbl || !tbl.querySelector('tbody tr')){ alert('表格暂无数据，无法生成快照'); return; }
  let tip = document.getElementById('pngShareTip');
  if(tip) tip.remove();
  tip = document.createElement('div'); tip.id='pngShareTip';
  tip.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center;padding:24px';
  tip.innerHTML='<div style="background:#fff;border-radius:12px;padding:18px 20px;font-size:14px;color:#1A2A4A">⏳ 正在生成数据快照…</div>';
  document.body.appendChild(tip);
  try{
    await window._loadHtml2canvas();
    // 汇总当前筛选条件
    const monthsAll=(storeQueryCache&&storeQueryCache.months)||[];
    const monthsSel=(storeQueryMonthsSel==null)?monthsAll:monthsAll.filter(m=>storeQueryMonthsSel.has(m));
    const posChips=document.querySelectorAll('#storeQueryPosFilter .fbtn, #storeQueryPosFilter .chip');
    let posTxt='全部组别';
    posChips.forEach(el=>{ if(el.classList.contains('active')||el.classList.contains('on')) posTxt=el.textContent.trim(); });
    const regionTxt = storeQueryRegion==='__all__' ? '全部区域' : storeQueryRegion;
    const pickTxt = storeQueryPicked ? ('已勾选 '+storeQueryPicked.size+' 家门店') : '未勾选门店（全部）';
    const scoreSel=document.getElementById('storeQueryScoreFilter');
    const scoreTxt=scoreSel&&scoreSel.selectedIndex>0?scoreSel.options[scoreSel.selectedIndex].text:'成绩：全部';
    const searchTxt=($('storeQuerySearch').value||'').trim();
    // 离屏容器：标题+筛选条件+表格克隆
    const box=document.createElement('div');
    box.style.cssText='position:fixed;left:-99999px;top:0;background:#fff;padding:24px 28px;font-family:inherit;z-index:-1;width:max-content';
    box.innerHTML=`
      <div style="font-size:20px;font-weight:700;color:#1A2A4A;margin-bottom:6px">单店成绩查询 · 常规巡检（QSC）数据快照</div>
      <div style="font-size:13px;color:#667085;margin-bottom:14px">月份：${monthsSel.map(m=>m.slice(5)+'月').join(' / ') || '—'}　|　组别：${html(posTxt)}　|　区域：${html(regionTxt)}　|　${html(pickTxt)}　|　${html(scoreTxt)}${searchTxt?'　|　搜索：'+html(searchTxt):''}　|　生成时间：${new Date().toLocaleString('zh-CN',{hour12:false})}</div>`;
    const clone=tbl.cloneNode(true);
    clone.querySelectorAll('.link-btn, a').forEach(el=>{ el.style.color='#1a5fb4'; el.removeAttribute('onclick'); });
    box.appendChild(clone);
    document.body.appendChild(box);
    let canvas;
    try{
      canvas=await html2canvas(box,{useCORS:true,backgroundColor:'#ffffff',scale:2,logging:false});
    } finally { box.remove(); }
    const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));
    let copied=false;
    try{ await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]); copied=true; }catch(e){}
    const dataUrl=canvas.toDataURL('image/png');
    const fname='单店成绩查询数据快照_'+new Date().toISOString().slice(0,10)+'.png';
    tip.innerHTML=`<div style="background:#fff;border-radius:12px;max-width:720px;width:100%;padding:18px 20px;max-height:90vh;overflow:auto" onclick="event.stopPropagation()">
      <div style="font-size:15px;font-weight:700;color:#1A2A4A;margin-bottom:6px">${copied?'✅ 数据快照已复制':'🖼 数据快照已生成'}</div>
      <div style="font-size:12px;color:#7a8399;margin-bottom:10px">${copied?'到微信/企微聊天窗口 <b>Ctrl+V 粘贴</b>即可发送。':'可「下载文件」后直接发送，或在图片上右键复制。'}</div>
      <img src="${dataUrl}" style="width:100%;border:1px solid #e3e6ee;border-radius:8px">
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px">
        <a download="${fname}" href="${dataUrl}" style="background:#f0f2f7;color:#1A2A4A;border-radius:8px;padding:8px 18px;cursor:pointer;font-size:13px;text-decoration:none">下载文件</a>
        <button onclick="document.getElementById('pngShareTip').remove()" style="background:#2f6fed;color:#fff;border:none;border-radius:8px;padding:8px 18px;cursor:pointer;font-size:13px">完成</button>
      </div></div>`;
  }catch(e){
    tip.innerHTML=`<div style="background:#fff;border-radius:12px;padding:18px 20px;font-size:14px;color:#e64340">生成失败：${html(String(e&&e.message||e))}</div>`;
  }
};
/* fix241：门店勾选比对 */
let storeQueryPicked = null; // null=全部；Set('组别||门店')=仅显示勾选
/* fix243：月份/区域筛选 */
let storeQueryMonthsSel = null; // null=全部月份；Set('2026-10')=仅显示勾选月份
let storeQueryRegion = '__all__';
/* fix274：月份下拉多选面板 */
let storeQueryMonthPanelOpen = false;
function SQMonthPanelToggle(ev){
  if(ev) ev.stopPropagation();
  storeQueryMonthPanelOpen = !storeQueryMonthPanelOpen;
  renderRegularInspection(appData);
}
function SQMonthPanelClose(){ if(storeQueryMonthPanelOpen){ storeQueryMonthPanelOpen=false; renderRegularInspection(appData); } }
function SQMonthCheck(inp, m){
  // fix276：null 才初始化为全选；空集合法（=一个都不选），不再回退 null
  if(storeQueryMonthsSel==null) storeQueryMonthsSel = new Set(Object.keys(rawMonthCache).sort());
  if(inp.checked) storeQueryMonthsSel.add(m); else storeQueryMonthsSel.delete(m);
  renderRegularInspection(appData); // storeQueryMonthPanelOpen 保持 true，面板不关
}
function SQMonthPickAll(){ storeQueryMonthsSel = null; renderRegularInspection(appData); }
function SQMonthClear(){
  storeQueryMonthsSel = new Set(); // fix276：清空=全部取消勾选（空集），表格显示无月份
  renderRegularInspection(appData);
}
// 点面板外自动收起（只绑一次）
if(!window._sqMonthDocBound){
  window._sqMonthDocBound = true;
  document.addEventListener('click', function(e){
    if(!storeQueryMonthPanelOpen) return;
    const p = document.getElementById('sqMonthPanel');
    if(p && p.contains(e.target)) return;
    SQMonthPanelClose();
  });
}
function SQRegionSet(rg){ storeQueryRegion = decodeURIComponent(rg||'__all__'); renderRegularInspection(appData); }
function SQPickFilter(inp){
  const q=(inp.value||'').trim().toLowerCase();
  const panel=$('storeQueryStoreFilter'); if(!panel) return;
  panel.querySelectorAll('label').forEach(l=>{ l.style.display = (!q || (l.textContent||'').toLowerCase().includes(q)) ? '' : 'none'; });
}
function SQToggleStorePanel(){
  const p=$('storeQueryStoreFilter'); if(!p) return;
  p.style.display = p.style.display==='none' ? '' : 'none';
}
function SQStoreChange(el, keyEnc){
  const key=decodeURIComponent(keyEnc||'');
  if(!storeQueryPicked) storeQueryPicked=new Set();
  if(el.checked) storeQueryPicked.add(key); else storeQueryPicked.delete(key);
  renderRegularInspection(appData);
}
function SQStorePickAll(){ storeQueryPicked=null; renderRegularInspection(appData); }
function SQStorePickNone(){ storeQueryPicked=new Set(); renderRegularInspection(appData); }
function showStoreQueryMonthReports(posEnc, storeEnc, month){
  const position=decodeURIComponent(posEnc||''), storeName=decodeURIComponent(storeEnc||'');
  let payload=rawMonthCache[month];
  /* fix246：该月原始数据未在缓存（启动预加载单月失败/新月份）时自动补拉，不再静默无反应 */
  if(!payload){
    if(typeof loadRawMonth==='function'){
      setStatus(`正在加载 ${month.slice(5)} 月原始数据…`, 'loading');
      loadRawMonth(month).then(()=>{ setStatus(''); const m=$('regionModal'); if(m&&m.classList.contains('active')) showStoreQueryMonthReports(posEnc,storeEnc,month); }).catch(()=>{
        setStatus('');
        alert(`${month.slice(5)} 月原始数据加载失败，请刷新页面重试`);
      });
      return;
    }
    alert(`${month.slice(5)} 月数据尚未加载，请刷新页面后重试`);
    return;
  }
  let reports=[];
  for(const [orgName,pdata] of Object.entries(payload.positions||{})){
    const posLabel=RAW_POSITION_LABELS[orgName]||orgName;
    if(posLabel!==position) continue;
    for(const rep of (pdata.cg||[])){
      if((rep.sn||'').trim()!==storeName) continue;
      if(isSelfCheckMarked(rep, storeName)) continue;
      reports.push({rid:rep.rid,sid:rep.sid,d:rep.d,s:rawSafeFloat(rep.s,null),pass:rep.pass,tn:rep.tn});
    }
  }
  reports.sort((a,b)=>(b.d||'').localeCompare(a.d||''));
  // fix242：整改情况——unq2 rectify 逐报告明细按 rid 挂（typ=CG）；页面快照=慧运营原报告页
  const rectByRid = {};
  try{
    const rows=(unq2State.data && Array.isArray(unq2State.data.rectify)) ? unq2State.data.rectify : [];
    for(const x of rows){ if((x.typ||'CG')==='CG' && x.rid) rectByRid[String(x.rid)]=x; }
  }catch(err){}
  if(!unq2State.promise){ loadUnq2().then(()=>{ const m=$('regionModal'); if(m&&m.classList.contains('active')) showStoreQueryMonthReports(posEnc,storeEnc,month); }).catch(()=>{}); }
  regionModalSnapshot();
  $('regionModalTitle').textContent=`${storeName} · ${month.slice(5)}月 QSC 报告`;
  $('regionModalSub').innerHTML=`组别：${html(position)}　报告数：<b>${reports.length}</b>`;
  $('regionModalTable').innerHTML=`
    <thead><tr><th>日期</th><th>巡检类型</th><th>结果</th><th>分数</th><th>整改情况</th><th>巡店报告</th><th>页面快照</th></tr></thead>
    <tbody>
      ${reports.map(r=>{
        const pass=(r.pass===true||Number(r.pass)===1);
        const passStyle=r.pass==null?'color:#999':(pass?'color:#1a7f37;font-weight:600':'color:#c0392b;font-weight:600');
        const link=(r.s==null||!(r.s>0))?'<span style="color:#bbb">未点评</span>':(r.rid?reportLink({reportId:r.rid,signId:r.sid,storeName,region:'',reportDate:r.d,score:r.s,isPass:r.pass},'查看详情','CG'):'<span style="color:#999">无报告编号</span>');
        let rectHtml='<span style="color:#bbb">—</span>';
        if(!pass && r.rid){
          const rc=rectByRid[String(r.rid)];
          if(rc && (Number(rc.total)||0)>0){
            const total=Number(rc.total)||0, done=Number(rc.done)||0, open=Number(rc.open)||0, rev=Number(rc.rev)||0;
            const color = done>=total ? '#1e8e3e' : (done>0 ? '#b8860b' : '#c0392b');
            rectHtml = `<span style="color:${color};font-weight:700">${done}/${total}</span>`
              + (open>0?` <span style="display:inline-block;background:#fdecea;color:#C0392B;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:600">待整改 ${open}</span>`:'')
              + (rev>0?` <span style="display:inline-block;background:#fff4e0;color:#B26A00;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:600">待审核 ${rev}</span>`:'')
              + (done>=total?' <span style="display:inline-block;background:#e8f5ee;color:#1e8e3e;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:600">已闭环</span>':'');
          } else {
            rectHtml = '<span style="display:inline-block;background:#eceff1;color:#607d8b;border-radius:4px;padding:1px 6px;font-size:11px;font-weight:600">无整改单</span>';
          }
        }
        const snapUrl = r.rid ? reportUrl(r.rid, r.sid, 'CG') : '';
        // fix275：页面快照=慧运营报告页（OSS hyyweb 桶托管，开了 Referer 防盗链）。
        //   只带 noopener 时新标签页仍带 Referer=joker-lyy.github.io，被桶拒绝，
        //   打开直接看到 "You are denied by bucket referer policy" XML（fix63 同源教训）。
        //   必须 noreferrer（隐含 noopener）去掉 Referer 才能正常打开。
        const snap = snapUrl ? `<a href="${html(snapUrl)}" target="_blank" rel="noreferrer" style="color:#1a5fb4;font-size:12px">页面快照</a>` : '<span style="color:#bbb">—</span>';
        return `<tr><td>${html(r.d||'-')}</td><td>${html(r.tn||'常规巡检')}</td><td style="${passStyle}">${r.pass==null?'-':(pass?'合格':'不合格')}</td><td class="${(r.s!=null&&r.s>0)?scoreClass(r.s):''}">${(r.s!=null&&r.s>0)?r.s:'-'}</td><td style="white-space:nowrap">${rectHtml}</td><td>${link}</td><td>${snap}</td></tr>`;
      }).join('')}
      ${reports.length===0?'<tr><td colspan="7" class="empty">该月无报告</td></tr>':''}
    </tbody>`;
  $('regionModal').classList.add('active');
}
/* ===== fix240 end ============================================ */

function renderVideoInspection(d){
  const video = d.videoInspection || {};

  // fix45：视频巡检补「组别分类」chip（与门店自检 / 常规巡检一致）
  buildPosFilter('videoRegionPosFilter', ()=>renderVideoInspection(d));
  buildPosFilter('videoStoreRankPosFilter', ()=>renderVideoInspection(d));

  // 1. 区域汇总
  const rsearch = ($('videoRegionSearch').value||'').trim().toLowerCase();
  // fix52：区域汇总按平均分降序，无平均分排最后（与门店自检一致）
  // fix73：去掉门店数=0 的占位行（如"范鑫区域"、"空间设计"等无门店但出现在 leaves 的占位）
  const rfiltered = filterByPos(video.regions || [])
    .filter(r => rawSafeInt(r.storeCount) > 0)
    .map(r=>({ r, hasScore: (r.avgScore!=null && r.avgScore>0), score: (r.avgScore!=null && r.avgScore>0) ? r.avgScore : -1 }))
    .filter(x=>
      (x.r.region||'').toLowerCase().includes(rsearch) ||
      (x.r.position||'').toLowerCase().includes(rsearch)
    )
    .sort((a,b)=>{
      if(a.hasScore !== b.hasScore) return a.hasScore ? -1 : 1;
      if(a.hasScore) return b.score - a.score;
      return String(a.r.region||'').localeCompare(String(b.r.region||''),'zh');
    })
    .map(x=>x.r);
  $('videoRegionTable').innerHTML = `
    <thead><tr>
      <th>区域</th><th>组别</th><th>门店数</th><th>已巡检</th><th>完成率</th><th>平均分</th>
      <th>巡检项</th><th>合格项</th><th>不合格项</th><th>合格率</th>
      <th>需整改</th><th>已整改</th><th>待审核</th><th>整改率</th><th>逾期</th><th>门店清单</th>
    </tr></thead>
    <tbody>
      ${rfiltered.map(r=>{
        const rectTotal = (r.needRectify||0) + (r.rectified||0);
        const rectRate = rectTotal > 0 ? Math.round((r.rectified||0) / rectTotal * 1000) / 10 : 0;
        const pendAuditV = regionPendingAudit(r);
        return `
        <tr>
          <td>${html(r.region)}</td>
          <td>${html(r.position)}</td>
          <td>${r.storeCount}</td>
          <td>${r.inspectedCount}</td>
          <td class="${rateClass(r.submitRate)}">${r.submitRate != null ? r.submitRate : 0}%</td>
          <td class="${scoreClass(r.avgScore)}">${r.avgScore || '-'}</td>
          <td>${r.totalItems || 0}</td>
          <td>${r.normalItems || 0}</td>
          <td>${r.unqualifiedItems || 0}</td>
          <td class="${rateClass(r.qualifiedRate)}">${r.qualifiedRate != null ? r.qualifiedRate : 0}%</td>
          <td>${r.needRectify}</td>
          <td>${r.rectified}</td>
          <td>${pendAuditV > 0 ? `<span style="display:inline-block;background:#fff4e0;color:#B26A00;border-radius:4px;padding:1px 8px;font-weight:600">${pendAuditV}</span>` : 0}</td>
          <td class="${rateClass(rectRate)}">${rectTotal > 0 ? rectRate + '%' : '-'}</td>
          <td>${r.expired}</td>
          <td><span class="link-btn" onclick="showVideoRegionStores('${encodeURIComponent(r.region||'')}', '${encodeURIComponent(r.position||'')}')">查看门店 &gt;</span></td>
        </tr>`;
      }).join('')}
      ${rfiltered.length===0?'<tr><td colspan="16" class="empty">无数据</td></tr>':''}
    </tbody>
  `;

  // 2. 组别组织（四张组别大卡：直营组·培训组 / 新店运营组 / 加盟营运组 / 新店筹建组）
  renderPositionCards('video', d);

  // 4. 门店分数排名及明细
  // fix48：组别已选时，渲染"区域二级 chip"
  if(activePosFilter !== '__all__'){
    buildRankRegionFilter('videoStoreRankRegionFilter', regionsForActivePos(), videoRankRegionFilter, reg=>{
      videoRankRegionFilter = reg;
      renderVideoInspection(d);
    });
  } else {
    const _rfc = $('videoStoreRankRegionFilter'); if(_rfc) _rfc.innerHTML = '';
  }
  const vsearch = ($('videoStoreRankSearch').value||'').trim().toLowerCase();
  const vstores = video.stores || video.rankStores || [];
  const vrankItems = filterByPos(vstores)
    .filter(s=>(s.score||0)>0)
    .filter(s => videoRankRegionFilter==='__all__' || s.region===videoRankRegionFilter)
    .filter(s=>(s.storeName||'').toLowerCase().includes(vsearch))
    .sort((a,b)=> (b.score||0) - (a.score||0));
  $('videoStoreRankTable').innerHTML = `
    <thead><tr><th>排名</th><th>门店</th><th>区域</th><th>组别</th><th>视频巡检得分</th><th>巡检报告</th></tr></thead>
    <tbody>
      ${vrankItems.map((s,idx)=>{
        const rank = idx+1;
        let cls = 'top-num';
        if(rank===1) cls += ' gold';
        else if(rank===2) cls += ' silver';
        else if(rank===3) cls += ' bronze';
        return `
          <tr>
            <td><span class="${cls}">${rank}</span></td>
            <td>${html(s.storeName)}</td>
            <td>${html(s.region)}</td>
            <td>${html(s.position)}</td>
            <td class="${scoreClass(s.score)}">${s.score}</td>
            <td>${(s.reports && s.reports.length > 1)
              ? `<span class="link-btn" onclick="showStoreInspReports('SP','${encodeURIComponent(s.storeName||'')}','${encodeURIComponent(s.position||'')}')">查看报告(${s.reports.filter(r=>!r.mk).length})</span>`
              : reportLink(s, '查看报告', 'SP')}</td>
          </tr>
        `;
      }).join('')}
      ${vrankItems.length===0?'<tr><td colspan="6" class="empty">无数据</td></tr>':''}
    </tbody>
  `;

  // 5. 高发问题汇总 —— 由 switchSubTab 触发（unqData 异步加载后写 videoProblemsCards）
}

// fix54：AI 慧检看板（结构照视频巡检，字段以后端 aiInspection 为准）
function showAiRegionStores(region, position){
  region = decodeURIComponent(region || '');
  position = decodeURIComponent(position || '');
  const ai = (appData && appData.aiInspection) || {};
  const rows = (ai.regions || []).filter(r => r.region === region && r.position === position);
  if(!rows.length){
    alert('该区域暂无 AI 慧检门店数据');
    return;
  }
  const regionData = rows[0];
  const stores = regionData.stores || [];
  const total = regionData.storeCount || 0;
  const inspected = stores.length;
  const uninspected = Math.max(0, total - inspected);
  regionModalSnapshot();$('regionModalTitle').textContent = `${html(region)} · AI 慧检门店清单`;
  $('regionModalSub').innerHTML =
    `组别：${html(position)}　区域门店总数：<b>${total}</b>　` +
    `已巡检：<b style="color:#1a7f37">${inspected}</b> 家　` +
    `未巡检：<b style="color:#c0392b">${uninspected}</b> 家`;
  // fix109：与自检门店清单统一格式（10 列，平均分降序）
  const list = stores.slice().sort((a,b)=> (Number(b.score) || 0) - (Number(a.score) || 0));
  $('regionModalTable').innerHTML = renderUniformStoreRows(list, 'AI', true);
  $('regionModal').classList.add('active');
}

function renderAiInspection(d){
  const ai = (d && d.aiInspection) || {};
  buildPosFilter('aiRegionPosFilter', ()=>renderAiInspection(d));
  buildPosFilter('aiStoreRankPosFilter', ()=>renderAiInspection(d));

  // fix54：自定义区间视图下 AI 慧检为企业级报告，显示 baseline 全量并提示未做区间拆分
  const noteEl = $('aiRangeNote');
  if (noteEl) {
    if (ai._rangeNote) {
      noteEl.textContent = ai._rangeNote;
      noteEl.style.display = '';
    } else {
      noteEl.style.display = 'none';
    }
  }

  // 1. 区域汇总（按平均分降序，无分排末）
  const rsearch = ($('aiRegionSearch').value||'').trim().toLowerCase();
  // fix73：去掉门店数=0 的占位行（区域下没门店）
  const rfiltered = filterByPos(ai.regions || [])
    .filter(r => rawSafeInt(r.storeCount) > 0)
    .map(r=>({ r, hasScore: (r.avgScore!=null && r.avgScore>0), score: (r.avgScore!=null && r.avgScore>0) ? r.avgScore : -1 }))
    .filter(x=>
      (x.r.region||'').toLowerCase().includes(rsearch) ||
      (x.r.position||'').toLowerCase().includes(rsearch)
    )
    .sort((a,b)=>{
      if(a.hasScore !== b.hasScore) return a.hasScore ? -1 : 1;
      if(a.hasScore) return b.score - a.score;
      return String(a.r.region||'').localeCompare(String(b.r.region||''),'zh');
    })
    .map(x=>x.r);
  $('aiRegionTable').innerHTML = `
    <thead><tr>
      <th>区域</th><th>组别</th><th>门店数</th><th>已巡检</th><th>完成率</th>
      <th>平均分</th><th>合格率</th><th>待审核</th><th>门店清单</th>
    </tr></thead>
    <tbody>
      ${rfiltered.map(r=>`
        <tr>
          <td>${html(r.region)}</td>
          <td>${html(r.position)}</td>
          <td>${r.storeCount}</td>
          <td>${r.inspectedCount}</td>
          <td class="${rateClass(r.submitRate)}">${r.submitRate != null ? r.submitRate : 0}%</td>
          <td class="${scoreClass(r.avgScore)}">${r.avgScore || '-'}</td>
          <td class="${rateClass(r.qualifiedRate)}">${r.qualifiedRate != null ? r.qualifiedRate : 0}%</td>
          <td>${(() => { const pa = regionPendingAudit(r); return pa > 0 ? `<span style="display:inline-block;background:#fff4e0;color:#B26A00;border-radius:4px;padding:1px 8px;font-weight:600">${pa}</span>` : 0; })()}</td>
          <td><span class="link-btn" onclick="showAiRegionStores('${encodeURIComponent(r.region||'')}', '${encodeURIComponent(r.position||'')}')">查看门店 &gt;</span></td>
        </tr>`).join('')}
      ${rfiltered.length===0?'<tr><td colspan="9" class="empty">无数据</td></tr>':''}
    </tbody>
  `;

  // 2. 组别汇总
  renderPositionCards('ai', d);

  // 3. 门店分数排名及明细（fix252：0 分门店保留、任务筛选 chips、日期列、测试徽章）
  const vsearch = ($('aiStoreRankSearch').value||'').trim().toLowerCase();
  const vstores = ai.stores || ai.rankStores || [];
  // 任务类型筛选 chips（全部/正式任务/测试任务）
  const hasTest = vstores.some(s=>s.testTask);
  const chipsEl = $('aiTaskFilterChips');
  if (chipsEl) {
    const nTest = vstores.filter(s=>s.testTask).length;
    const nFormal = vstores.length - nTest;
    const opts = [
      {k:'all', l:`全部 <b>${vstores.length}</b>`},
      {k:'formal', l:`正式任务 <b>${nFormal}</b>`},
      {k:'test', l:`测试任务 <b>${nTest}</b>`},
    ];
    chipsEl.innerHTML = opts.map(o=>
      `<button class="chip ${aiTaskFilter===o.k?'active':''}" data-k="${o.k}">${o.l}</button>`).join('');
    chipsEl.querySelectorAll('.chip').forEach(b=>b.onclick=()=>{ aiTaskFilter=b.dataset.k; renderAiInspection(d); });
    chipsEl.style.display = hasTest ? '' : 'none';
  }
  const vrankItems = filterByPos(vstores)
    .filter(s=> aiTaskFilter==='all' || (aiTaskFilter==='test' ? !!s.testTask : !s.testTask))
    .filter(s=>(s.storeName||'').toLowerCase().includes(vsearch))
    .sort((a,b)=> (b.score||0) - (a.score||0));
  $('aiStoreRankTable').innerHTML = `
    <thead><tr><th>排名</th><th>门店</th><th>区域</th><th>组别</th><th>报告日期</th><th>AI 巡检得分</th><th>巡检报告</th></tr></thead>
    <tbody>
      ${vrankItems.map((s,idx)=>{
        const rank = idx+1;
        let cls = 'top-num';
        if(rank===1) cls += ' gold';
        else if(rank===2) cls += ' silver';
        else if(rank===3) cls += ' bronze';
        return `
          <tr>
            <td><span class="${cls}">${rank}</span></td>
            <td>${html(s.storeName)}${s.testTask?' <span style="background:#186BEB;color:#fff;border-radius:10px;padding:1px 8px;font-size:11px">测试</span>':''}</td>
            <td>${html(s.region)}</td>
            <td>${html(s.position)}</td>
            <td style="white-space:nowrap;color:#5a6377;font-size:12px">${html((s._date||'').slice(0,10)) || '-'}</td>
            <td class="${scoreClass(s.score)}">${s.score}</td>
            <td>${(s.reports && s.reports.length > 1)
              ? `<span class="link-btn" onclick="showStoreInspReports('AI','${encodeURIComponent(s.storeName||'')}','${encodeURIComponent(s.position||'')}')">查看报告(${s.reports.length})</span>`
              : reportLink(s, '查看报告', 'AI')}</td>
          </tr>`;
      }).join('')}
      ${vrankItems.length===0?'<tr><td colspan="7" class="empty">无数据</td></tr>':''}
    </tbody>
  `;
}

// 视频巡检数据看板（区域得分 + 整改情况）
function renderVideoOverviewChart(video){
  const el = $('videoOverviewChart');
  if(!el || typeof echarts === 'undefined') return;
  const regs = (video && video.regions) || [];
  const rows = regs
    .filter(r => r.avgScore > 0 || (r.needRectify||0) + (r.rectified||0) > 0)
    .slice(0, 12);
  if(rows.length === 0){
    el.innerHTML = '<div class="empty" style="padding:60px 0">该区间暂无视频巡检数据</div>';
    return;
  }
  const labels = rows.map(r => r.region || '-');
  const scores = rows.map(r => Number(r.avgScore) || 0);
  const need = rows.map(r => Number(r.needRectify) || 0);
  const fixed = rows.map(r => Number(r.rectified) || 0);
  if(!el._chart) el._chart = echarts.init(el);
  el._chart.setOption({
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { data: ['平均分', '需整改', '已整改'], top: 4 },
    grid: { left: 50, right: 30, top: 40, bottom: 60 },
    xAxis: { type: 'category', data: labels, axisLabel: { interval: 0, rotate: 25, fontSize: 11 } },
    yAxis: [
      { type: 'value', name: '平均分', min: 0, max: 100, position: 'left' },
      { type: 'value', name: '项数', position: 'right' },
    ],
    series: [
      { name: '平均分', type: 'bar', data: scores, itemStyle: { color: '#2f6fed' }, barMaxWidth: 24, label: { show: true, position: 'top', fontSize: 11, formatter: p => p.value || '' } },
      { name: '需整改', type: 'bar', yAxisIndex: 1, data: need, itemStyle: { color: '#e0603a' }, barMaxWidth: 18 },
      { name: '已整改', type: 'bar', yAxisIndex: 1, data: fixed, itemStyle: { color: '#1a7f37' }, barMaxWidth: 18 },
    ],
  }, true);
}

function renderVideoProblems(video){
  const rows = video.categoryDetails || [];
  const kw = ($('videoProblemSearch').value||'').trim().toLowerCase();

  const chips = $('videoProblemPosChips');
  if(chips){
    const poss = ['__all__'].concat([...new Set(rows.map(r=>r.position))].filter(Boolean));
    if(videoProblemPos === '' || !poss.includes(videoProblemPos)) videoProblemPos = '__all__';
    chips.innerHTML = poss.map(p=>{
      const label = p==='__all__' ? '全部组别' : p;
      return `<button class="chip ${p===videoProblemPos?'active':''}" data-pos="${html(p)}">${html(label)}</button>`;
    }).join('');
    chips.querySelectorAll('.chip').forEach(btn=>{
      btn.onclick = ()=>{
        videoProblemPos = btn.dataset.pos;
        renderVideoProblems(video);
      };
    });
  }

  let list = rows.filter(r=>videoProblemPos==='__all__' || r.position===videoProblemPos);
  if(kw){
    list = list.filter(r=>
      (r.title||'').toLowerCase().includes(kw) || (r.category||'').toLowerCase().includes(kw));
  }
  list = list.slice().sort((a,b)=>(b.unqualified||0)-(a.unqualified||0));

  // 同组别内合并同名巡检项（三个组别可能共用同一套模板）
  const merged = {};
  list.forEach(r=>{
    const k = `${r.category||''}|${r.title||''}`;
    if(!merged[k]){
      merged[k] = {
        category: r.category || '视频巡检',
        title: r.title || '',
        unqualified: 0, inspected: 0, storeCount: 0, unqStoreCount: 0,
      };
    }
    const m = merged[k];
    m.unqualified += r.unqualified || 0;
    m.inspected += r.inspected || 0;
    m.storeCount = Math.max(m.storeCount, r.storeCount || 0);
    m.unqStoreCount = Math.max(m.unqStoreCount, r.unqStoreCount || 0);
  });
  const items = Object.values(merged).sort((a,b)=>b.unqualified-a.unqualified);
  const maxCount = items.length ? Math.max(...items.map(x=>x.unqualified)) : 1;

  $('videoProblemTable').innerHTML = `
    <thead><tr>
      <th>排名</th><th>问题分类</th><th>巡检项</th><th>不合格次数</th>
      <th>不合格率</th><th>涉及门店</th><th>不合格门店</th>
    </tr></thead>
    <tbody>
      ${items.map((x,idx)=>{
        const rate = x.inspected > 0 ? (x.unqualified / x.inspected * 100).toFixed(1) : '0.0';
        const bar = maxCount ? (x.unqualified / maxCount * 100).toFixed(1) : 0;
        return `
        <tr>
          <td>${idx+1}</td>
          <td>${html(x.category)}</td>
          <td title="${html(x.title)}">${html(x.title)}</td>
          <td>${x.unqualified}</td>
          <td><span class="bar-bg"><span class="barfill" style="width:${bar}%"></span></span>${rate}%</td>
          <td>${x.storeCount || '-'}</td>
          <td>${x.unqStoreCount || '-'}</td>
        </tr>`;
      }).join('')}
      ${items.length===0?'<tr><td colspan="7" class="empty">暂无视频巡检问题数据</td></tr>':''}
    </tbody>
  `;
}

// ---------- 自检趋势图 ----------
let selfTrendChart = null;
const TREND_PERIOD_LABELS = {'7':'近7天','30':'近30天','month':'本月','range':'当前区间'};

function fmtDate(d){
  const y = d.getFullYear();
  const m = String(d.getMonth()+1).padStart(2,'0');
  const day = String(d.getDate()).padStart(2,'0');
  return `${y}-${m}-${day}`;
}

function buildSelfTrendPeriodChips(){
  const el = $('selfTrendPeriodChips');
  if(!el) return;
  const periods = ['7','30','month','range'];
  el.innerHTML = periods.map(p=>{
    const cls = p===selfTrendPeriod?'active':'';
    return `<button class="chip ${cls}" data-period="${p}">${TREND_PERIOD_LABELS[p]}</button>`;
  }).join('');
  el.querySelectorAll('.chip').forEach(btn=>{
    btn.onclick = ()=>{
      selfTrendPeriod = btn.dataset.period;
      el.querySelectorAll('.chip').forEach(b=>b.classList.toggle('active', b.dataset.period===selfTrendPeriod));
      loadSelfTrends();
    };
  });
}

function buildSelfTrendGroupChips(){
  const el = $('selfTrendGroupChips');
  if(!el) return;
  const groups = [
    {k:'region', l:'按区域'},
    {k:'position', l:'按组别'}
  ];
  el.innerHTML = groups.map(g=>{
    const cls = g.k===selfTrendGroupBy?'active':'';
    return `<button class="chip ${cls}" data-group="${g.k}">${g.l}</button>`;
  }).join('');
  el.querySelectorAll('.chip').forEach(btn=>{
    btn.onclick = ()=>{
      selfTrendGroupBy = btn.dataset.group;
      el.querySelectorAll('.chip').forEach(b=>b.classList.toggle('active', b.dataset.group===selfTrendGroupBy));
      loadSelfTrends();
    };
  });
}

async function loadSelfTrends(){
  buildSelfTrendPeriodChips();
  buildSelfTrendGroupChips();
  if(selfTrendChart){
    selfTrendChart.showLoading({text:'加载中…'});
  }
  const meta = $('selfTrendMeta');
  if(meta) meta.textContent = TREND_PERIOD_LABELS[selfTrendPeriod] + ' · 加载中';

  try{
    const url = `${DATA_BASE}/trends_${encodeURIComponent(selfTrendPeriod)}_${encodeURIComponent(selfTrendGroupBy)}.json`;
    const resp = await fetch(cb(url), {cache:'no-store'});
    const json = await resp.json();
    if(!json.success) throw new Error(json.error || '加载失败');
    renderSelfTrends(json.data);
    if(meta){
      meta.textContent = `${TREND_PERIOD_LABELS[selfTrendPeriod]} · 共 ${json.data.dates.length} 天`;
    }
  }catch(e){
    if(meta) meta.textContent = TREND_PERIOD_LABELS[selfTrendPeriod] + ' · 加载失败：' + e.message;
    $('selfTrendKpi').innerHTML = `<div class="empty">${html(e.message)}</div>`;
  }finally{
    if(selfTrendChart) selfTrendChart.hideLoading();
  }
}

function renderSelfTrends(data){
  const kpi = data.kpi || {};
  const series = data.series || [];
  $('selfTrendKpi').innerHTML = `
    <div class="card"><div class="card-h">总完成报告数</div><div class="card-v">${kpi.totalCompleted || 0}</div></div>
    <div class="card"><div class="card-h">总合格报告数</div><div class="card-v">${kpi.totalQualified || 0}</div></div>
    <div class="card"><div class="card-h">日均完成</div><div class="card-v">${kpi.avgDailyCompleted || 0}</div></div>
    <div class="card"><div class="card-h">平均合格率</div><div class="card-v ${rateClass(parseFloat(kpi.qualifiedRate || 0))}">${kpi.qualifiedRate || '0.0'}%</div></div>
  `;

  if(!selfTrendChart){
    selfTrendChart = echarts.init($('selfTrendChart'));
  }
  const colors = ['#2f6fed','#1a7f37','#e0603a','#8e44ad'];
  const option = {
    tooltip: {trigger:'axis'},
    legend: {
      type: series.length>8?'scroll':'plain',
      data: series.map(s=>s.name),
      bottom:0,
      textStyle:{fontSize:11}
    },
    grid: {left:50, right:20, top:30, bottom: series.length>8?55:40},
    xAxis: {type:'category', boundaryGap:false, data: data.dates},
    yAxis: {type:'value', minInterval:1},
    series: series.map((s,i)=>({
      name: s.name,
      type: 'line',
      smooth: true,
      // 不加面积填充：三条线叠一起时大面积色块会互相遮挡，看不清各组别走势
      symbol:'circle',
      symbolSize:5,
      data: s.data,
      itemStyle:{color: colors[i % colors.length]},
      lineStyle:{width:2}
    }))
  };
  selfTrendChart.setOption(option, true);
}

// ---------- 视频巡检趋势图 ----------
let videoTrendChart = null;

function buildVideoTrendPeriodChips(){
  const el = $('videoTrendPeriodChips');
  if(!el) return;
  const periods = ['7','30','month','range'];
  el.innerHTML = periods.map(p=>{
    const cls = p===videoTrendPeriod?'active':'';
    return `<button class="chip ${cls}" data-period="${p}">${TREND_PERIOD_LABELS[p]}</button>`;
  }).join('');
  el.querySelectorAll('.chip').forEach(btn=>{
    btn.onclick = ()=>{
      videoTrendPeriod = btn.dataset.period;
      el.querySelectorAll('.chip').forEach(b=>b.classList.toggle('active', b.dataset.period===videoTrendPeriod));
      loadVideoTrends();
    };
  });
}

function buildVideoTrendGroupChips(){
  const el = $('videoTrendGroupChips');
  if(!el) return;
  const groups = [
    {k:'region', l:'按区域'},
    {k:'position', l:'按组别'}
  ];
  el.innerHTML = groups.map(g=>{
    const cls = g.k===videoTrendGroupBy?'active':'';
    return `<button class="chip ${cls}" data-group="${g.k}">${g.l}</button>`;
  }).join('');
  el.querySelectorAll('.chip').forEach(btn=>{
    btn.onclick = ()=>{
      videoTrendGroupBy = btn.dataset.group;
      el.querySelectorAll('.chip').forEach(b=>b.classList.toggle('active', b.dataset.group===videoTrendGroupBy));
      loadVideoTrends();
    };
  });
}

async function loadVideoTrends(){
  buildVideoTrendPeriodChips();
  buildVideoTrendGroupChips();
  if(videoTrendChart){
    videoTrendChart.showLoading({text:'加载中…'});
  }
  const meta = $('videoTrendMeta');
  if(meta) meta.textContent = TREND_PERIOD_LABELS[videoTrendPeriod] + ' · 加载中';

  try{
    const url = `${DATA_BASE}/trends_video_${encodeURIComponent(videoTrendPeriod)}_${encodeURIComponent(videoTrendGroupBy)}.json`;
    const resp = await fetch(cb(url), {cache:'no-store'});
    const json = await resp.json();
    if(!json.success) throw new Error(json.error || '加载失败');
    renderVideoTrends(json.data);
    if(meta){
      meta.textContent = `${TREND_PERIOD_LABELS[videoTrendPeriod]} · 共 ${json.data.dates.length} 天`;
    }
  }catch(e){
    if(meta) meta.textContent = TREND_PERIOD_LABELS[videoTrendPeriod] + ' · 加载失败：' + e.message;
    $('videoTrendKpi').innerHTML = `<div class="empty">${html(e.message)}</div>`;
  }finally{
    if(videoTrendChart) videoTrendChart.hideLoading();
  }
}

function renderVideoTrends(data){
  const kpi = data.kpi || {};
  const series = data.series || [];
  $('videoTrendKpi').innerHTML = `
    <div class="card"><div class="card-h">总完成报告数</div><div class="card-v">${kpi.totalCompleted || 0}</div></div>
    <div class="card"><div class="card-h">总合格报告数</div><div class="card-v">${kpi.totalQualified || 0}</div></div>
    <div class="card"><div class="card-h">日均完成</div><div class="card-v">${kpi.avgDailyCompleted || 0}</div></div>
    <div class="card"><div class="card-h">平均合格率</div><div class="card-v ${rateClass(parseFloat(kpi.qualifiedRate || 0))}">${kpi.qualifiedRate || '0.0'}%</div></div>
  `;

  if(!videoTrendChart){
    videoTrendChart = echarts.init($('videoTrendChart'));
  }
  const colors = ['#2f6fed','#1a7f37','#e0603a','#8e44ad'];
  const option = {
    tooltip: {trigger:'axis'},
    legend: {
      type: series.length>8?'scroll':'plain',
      data: series.map(s=>s.name),
      bottom:0,
      textStyle:{fontSize:11}
    },
    grid: {left:50, right:20, top:30, bottom: series.length>8?55:40},
    xAxis: {type:'category', boundaryGap:false, data: data.dates},
    yAxis: {type:'value', minInterval:1},
    series: series.map((s,i)=>({
      name: s.name,
      type: 'line',
      smooth: true,
      symbol:'circle',
      symbolSize:5,
      data: s.data,
      itemStyle:{color: colors[i % colors.length]},
      lineStyle:{width:2}
    }))
  };
  videoTrendChart.setOption(option, true);
}

// ---------- 区域排名（每周 / 每月） ----------
function buildPeriodChips(containerId, typeName){
  const el = $(containerId);
  if(!el) return;
  const periods = ['thisWeek','lastWeek','thisMonth','lastMonth'];
  el.innerHTML = periods.map(p=>
    `<button class="chip ${p===regionRankPeriod[typeName]?'active':''}" data-period="${p}">${PERIOD_LABELS[p]}</button>`
  ).join('');
  el.querySelectorAll('.chip').forEach(btn=>{
    btn.onclick = ()=>{
      regionRankPeriod[typeName] = btn.dataset.period;
      el.querySelectorAll('.chip').forEach(b=>b.classList.toggle('active', b.dataset.period===regionRankPeriod[typeName]));
      renderRegionRanking(typeName);
    };
  });
}

function renderRankTable(tableId, metaId, rows, period, loading, typeName='regular'){
  const table = $(tableId);
  const meta = $(metaId);
  if(!table) return;
  if(loading){
    table.innerHTML = '<tbody><tr><td class="empty">正在从慧运营拉取该区间数据…</td></tr></tbody>';
    if(meta) meta.textContent = PERIOD_LABELS[period] + ' · 加载中';
    return;
  }
  const sorted = (rows||[]).slice().sort((a,b)=> b.avgScore - a.avgScore);
  const isAll = typeName === 'all';
  const header = isAll
    ? '<th>排名</th><th>区域</th><th>组别</th><th>门店数</th><th>已巡检</th><th>不合格项</th><th>完成率</th><th>合格率</th><th>点评率</th><th>整改率</th><th>区域平均分</th><th>门店分数区间</th>'
    : (typeName === 'regular'
        ? '<th>排名</th><th>区域</th><th>组别</th><th>门店数</th><th>已巡检</th><th>平均分</th><th title="合格店数 ÷ 已巡检店数（单店达标线：加盟 80 分 / 其余 90 分）">门店合格率</th><th>整改率</th><th>点评率</th>'
        : '<th>排名</th><th>区域</th><th>组别</th><th>门店数</th><th>已巡检</th><th>平均分</th><th>合格率</th><th>整改率</th><th>点评率</th>');
  const colspan = isAll ? 12 : 9;
  const regionLink = (r) => `<span class="link-btn" onclick="showRankRegionStores('${encodeURIComponent(r.region||'').replace(/'/g,'%27')}','${encodeURIComponent(r.position||'').replace(/'/g,'%27')}','${typeName}')">${html(r.region)}</span>`;
  table.innerHTML = `
    <thead><tr>${header}</tr></thead>
    <tbody>
      ${sorted.map((r,idx)=>{
        const rank = idx+1;
        let cls = 'top-num';
        if(rank===1) cls += ' gold';
        else if(rank===2) cls += ' silver';
        else if(rank===3) cls += ' bronze';
        const scoreDisplay = r.hasData ? `<span class="${scoreClass(r.avgScore)}">${r.avgScore}</span>` : '<span style="color:#999">-</span>';
        const rowStyle = r.hasData ? '' : 'style="background:#fafafa"';
        const submitRateDisplay = r.hasData && r.submitRate != null ? `<span class="${rateClass(r.submitRate)}">${r.submitRate}%</span>` : '<span style="color:#999">-</span>';
        const commentRateDisplay = r.hasData && r.commentRate != null ? `<span class="${rateClass(r.commentRate)}">${r.commentRate}%</span>` : '<span style="color:#999">-</span>';
        const rectifyRateDisplay = '<span style="color:#999">—</span>';
        if(!isAll){
          return `
            <tr ${rowStyle}>
              <td><span class="${cls}">${rank}</span></td>
              <td>${regionLink(r)}</td>
              <td>${html(r.position)}</td>
              <td>${r.storeCount}</td>
              <td>${r.inspectedCount}</td>
              <td>${scoreDisplay}</td>
              <td>${submitRateDisplay}</td>
              <td>${rectifyRateDisplay}</td>
              <td>${commentRateDisplay}</td>
            </tr>
          `;
        }
        const unqDisplay = r.unqualifiedItems != null ? r.unqualifiedItems : '<span style="color:#999">-</span>';
        const completionDisplay = r.hasData && r.completionRate != null ? `<span class="${rateClass(r.completionRate)}">${r.completionRate}%</span>` : '<span style="color:#999">-</span>';
        const qualifiedDisplay = r.hasData && r.qualifiedRate != null ? `<span class="${rateClass(r.qualifiedRate)}">${r.qualifiedRate}%</span>` : '<span style="color:#999">-</span>';
        const rangeDisplay = (r.scoreMin != null && r.scoreMax != null) ? `${r.scoreMin} ~ ${r.scoreMax}` : '<span style="color:#999">-</span>';
        return `
          <tr ${rowStyle}>
            <td><span class="${cls}">${rank}</span></td>
            <td>${regionLink(r)}</td>
            <td>${html(r.position)}</td>
            <td>${r.storeCount}</td>
            <td>${r.inspectedCount}</td>
            <td>${unqDisplay}</td>
            <td>${completionDisplay}</td>
            <td>${qualifiedDisplay}</td>
            <td>${commentRateDisplay}</td>
            <td>${rectifyRateDisplay}</td>
            <td>${scoreDisplay}</td>
            <td>${rangeDisplay}</td>
          </tr>
        `;
      }).join('')}
      ${sorted.length===0?`<tr><td colspan="${colspan}" class="empty">该区间暂无数据</td></tr>`:''}
    </tbody>
  `;
  if(meta){
    const scored = sorted.filter(x=>x.hasData).length;
    meta.textContent = `${PERIOD_LABELS[period]} · 共 ${sorted.length} 个区域 · 有得分的 ${scored} 个`;
  }
  // 渲染柱状图数据看板
  renderRankChart(typeName, sorted);
}

// 数据看板 - 区域排名柱状图
function renderRankChart(typeName, sorted){
  const chartIds = {
    all:     'regionRankAllChart',
    regular: 'regionRankRegularChart',
    self:    'regionRankSelfChart',
    video:   'regionRankVideoChart',
  };
  const chartId = chartIds[typeName];
  if(!chartId) return;
  const el = $(chartId);
  if(!el || typeof echarts === 'undefined') return;
  // 限制最多展示 12 个区域，否则柱子太挤
  const rows = (sorted || []).filter(x=>x.hasData && x.avgScore > 0).slice(0, 12);
  if(rows.length === 0){
    el.innerHTML = '<div class="empty" style="padding:60px 0">该区间暂无评分数据</div>';
    return;
  }
  const labels = rows.map(r => r.region || '-');
  const scores = rows.map(r => Number(r.avgScore) || 0);
  const submissions = rows.map(r => Number(r.submitRate) || 0);
  if(!el._chart) el._chart = echarts.init(el);
  el._chart.setOption({
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { data: ['区域平均分', '完成率(%)'], top: 4 },
    grid: { left: 50, right: 30, top: 40, bottom: 60 },
    xAxis: { type: 'category', data: labels, axisLabel: { interval: 0, rotate: 25, fontSize: 11 } },
    yAxis: [
      { type: 'value', name: '平均分', min: 0, max: 100, position: 'left' },
      { type: 'value', name: '完成率%', min: 0, max: 100, position: 'right' },
    ],
    series: [
      { name: '区域平均分', type: 'bar', data: scores, itemStyle: { color: '#2f6fed' }, barMaxWidth: 28, label: { show: true, position: 'top', fontSize: 11, formatter: p => p.value } },
      { name: '完成率(%)', type: 'line', yAxisIndex: 1, data: submissions, itemStyle: { color: '#e0603a' }, symbol: 'circle', symbolSize: 6, smooth: true },
    ],
  }, true);
}

// v2 区域分数排名映射到各 tab 内的 subtab 容器
const RANK_TABLE_IDS = {
  all:     {table:'regionRankAllTable',     meta:'allRankMeta',      chips:'allPeriodChips'},
  regular: {table:'regularRegionRankTable', meta:'regularRegionRankMeta', chips:'regularRegionRankPeriodChips'},
  self:    {table:'selfRegionRankTable',    meta:'selfRegionRankMeta',    chips:'selfRegionRankPeriodChips'},
  video:   {table:'videoRegionRankTable',   meta:'videoRegionRankMeta',   chips:'videoRegionRankPeriodChips'},
};

async function renderRegionRanking(typeName){
  const ids = RANK_TABLE_IDS[typeName] || RANK_TABLE_IDS.regular;
  const period = regionRankPeriod[typeName] || 'thisWeek';
  const tableId = ids.table, metaId = ids.meta;
  buildPeriodChips(ids.chips, typeName);

  // 视频巡检：后端已支持（planType = SP），正常走接口渲染
  const cached = regionRankData[typeName][period];
  if(cached){
    renderRankTable(tableId, metaId, cached, period, false, typeName);
    return;
  }

  renderRankTable(tableId, metaId, [], period, true, typeName);
  try{
    let data = [];
    if(typeName === 'all'){
      // 全部类型：后端已合并常规巡检（QSC） + 门店自检
      const resp = await fetch(cb(`${DATA_BASE}/rankings_all_${period}.json`), {cache:'no-store'});
      const json = await resp.json();
      if(!json.success){
        throw new Error(json.error || '拉取失败');
      }
      data = json.data || [];
    }else{
      const resp = await fetch(cb(`${DATA_BASE}/rankings_${typeName}_${period}.json`), {cache:'no-store'});
      const json = await resp.json();
      if(!json.success){
        throw new Error(json.error || '拉取失败');
      }
      data = json.data || [];
    }
    regionRankData[typeName][period] = data;
    // 期间可能已切换，仅在当前仍匹配时渲染
    if(regionRankPeriod[typeName] === period){
      renderRankTable(tableId, metaId, data, period, false, typeName);
    }
  }catch(e){
    const table = $(tableId);
    if(table) table.innerHTML = `<tbody><tr><td class="empty">加载失败：${html(e.message)}</td></tr></tbody>`;
    if($(metaId)) $(metaId).textContent = PERIOD_LABELS[period] + ' · 加载失败';
  }
}

function showRegionStores(region, position){
  region = decodeURIComponent(region || '');
  position = decodeURIComponent(position || '');
  const regionData = (appData.regions || []).find(r=>r.region===region && r.position===position);
  if(!regionData) return;
  const stores = regionData.stores || [];
  const total = regionData.storeCount || 0;
  const inspected = stores.length;
  const uninspected = Math.max(0, total - inspected);
  regionModalSnapshot();$('regionModalTitle').textContent = `${html(region)} · 常规巡检（QSC）门店清单`;
  $('regionModalSub').innerHTML =
    `组别：${html(position)}　区域门店总数：${total}　` +
    `本月已巡检：<b style="color:#1a7f37">${inspected}</b> 家　` +
    `未巡检：<b style="color:#c0392b">${uninspected}</b> 家`;
  // fix109：与自检门店清单统一格式（10 列，平均分降序）
  const list = stores.slice().sort((a, b)=> (Number(b.score) || 0) - (Number(a.score) || 0));
  // fix191：整改列按报告类型拆分；unq2 数据迟到时先渲染、就绪后重绘
  const paint191 = ()=>{ $('regionModalTable').innerHTML = renderUniformStoreRows(list, 'CG'); };
  paint191();
  scheduleRectRepaint(paint191);
  $('regionModal').classList.add('active');
}

// fix191：整改列按报告类型拆分——
//   data.json 门店清单的 rectified/needRectify 来自「门店整改汇总」接口（storeRectificationSummary，
//   门店维度全类型混合），导致 常规QSC/视频巡检/自检 三个清单的整改列完全一样（例：黄圃唯一未整改
//   是 9/17 视频巡检，却让该店自检清单也显示未完成）。unqualified_v2.json 的 rectify 行是逐报告
//   明细（typ：CG=常规QSC / ZJ=门店自检 / SP=视频巡检，total=不合格项数，done=已整改），
//   按 typ+门店 汇总即为各类型自己的整改单。
//   返回 null = unq2 未就绪或缺日期区间（调用方回退旧口径，数据到达后经 scheduleRectRepaint 重绘）。
let __rectByTypeCache = { key: '', map: null };
function __rectByTypeMap(){
  const rows = (unq2State.data && Array.isArray(unq2State.data.rectify)) ? unq2State.data.rectify : null;
  const s = (currentStart || '').slice(0, 10), e = (currentEnd || '').slice(0, 10);
  if(!rows || (!s && !e)) return null;
  const key = s + '~' + e;
  if(__rectByTypeCache.key === key) return __rectByTypeCache.map;
  const map = {};
  for(const r of rows){
    const d = (r.d || '').slice(0, 10);
    if(s && d && d < s) continue;
    if(e && d && d > e) continue;
    const sn = (r.sn || '').trim(); if(!sn) continue;
    const typ = r.typ || 'CG';
    const b = map[typ] || (map[typ] = {});
    const o = b[sn] || (b[sn] = { total: 0, done: 0 });
    o.total += Number(r.total) || 0;
    o.done += Number(r.done) || 0;
  }
  __rectByTypeCache = { key, map };
  return map;
}
// fix191：unq2 首次加载未完成时清单先按旧口径渲染，数据到达后若弹窗仍开着则重绘
function scheduleRectRepaint(paint){
  try{
    if(unq2State.data) return;
    if(!unq2State.promise){ loadUnq2().catch(()=>{}); return; }
    unq2State.promise.then(()=>{
      const m = $('regionModal');
      if(m && m.classList.contains('active')) paint();
    }).catch(()=>{});
  }catch(err){}
}

// fix109：统一门店清单格式——门店/应完成份数/已完成/完成率/合格份数/合格率/平均分/应整改单数/已整改/整改率，平均分降序
// kind: 'CG'|'SP' → 有 reportCount/sumCount/normalCount/needRectify/rectified
//       'AI' → 只有 score/isPass/unRectifyNum/reportId
function renderUniformStoreRows(list, kind, withReport){
  const head = `
    <thead><tr>
      <th>门店</th><th>应完成份数</th><th>已完成</th><th>完成率</th>
      <th>合格份数</th><th>合格率</th><th>平均分</th>
      <th>应整改单数</th><th>已整改</th><th>整改率</th>
    </tr></thead>`;
  const rateTxt = (v, ok)=> ok ? `<span class="${rateClass(v)}">${v}%</span>` : '-';
  const rows = list.map(s=>{
    let exp, cmp, compRate, qCount, qRate, avg, need, rec, rectRate;
    if(kind === 'AI'){
      exp = '-'; cmp = s.reportId ? 1 : 0; compRate = null;
      qCount = s.isPass === true ? 1 : 0;
      qRate = s.isPass === true ? 100 : (s.isPass === false ? 0 : null);
      avg = Number(s.score) || 0;
      need = rawSafeInt(s.unRectifyNum); rec = null; rectRate = null;
    }else{
      const rc = rawSafeInt(s.reportCount);
      exp = rc; cmp = rc; compRate = rc > 0 ? 100 : null;   // CG/SP 无排程应完成数，以区间内报告份数为准
      const totalItems = rawSafeInt(s.sumCount);
      avg = Number(s.score) || 0;
      // fix109k：合格份数一律按"逐份报告"判定——单份得分 >=90 计 1 份合格，不再使用检查项口径
      if(s.passCount != null){
        qCount = rawSafeInt(s.passCount);
        qRate = rc > 0 ? Math.round(qCount / rc * 1000) / 10 : null;
      }else if(Array.isArray(s.reports) && s.reports.length){
        const pc = s.reports.filter(r => (Number(r.s) || 0) >= 90).length;
        qCount = pc;
        qRate = rc > 0 ? Math.round(pc / rc * 1000) / 10 : null;
      }else{
        // 无逐份数据（data.json 基线等）→ 整店按平均分>=90
        const pass = (avg >= 90);
        qCount = (rc > 0 && pass) ? rc : 0;
        qRate = rc > 0 ? (pass ? 100 : 0) : null;
      }
      rec = rawSafeInt(s.rectified);
      need = (s.rectifyTotal != null) ? rawSafeInt(s.rectifyTotal) : (rawSafeInt(s.needRectify) + rec);
      // fix191：按报告类型拆分整改单（CG=常规QSC / SP=视频巡检），不再显示全类型混合数
      const bm191 = __rectByTypeMap();
      if(bm191 && (kind === 'CG' || kind === 'SP')){
        const o = (bm191[kind] || {})[(s.storeName || '').trim()];
        rec = o ? o.done : 0;
        need = o ? o.total : 0;
      }
      rectRate = need > 0 ? Math.round(rec / need * 1000) / 10 : null;
    }
    return `
      <tr>
        <td>${withReport && kind === 'AI' ? reportLink(s, s.storeName || s.store, 'AI') : html(s.storeName)}</td>
        <td>${exp}</td>
        <td>${cmp}</td>
        <td>${rateTxt(compRate, compRate != null)}</td>
        <td>${qCount}</td>
        <td>${rateTxt(qRate, qRate != null)}</td>
        <td class="${avg>0?scoreClass(avg):''}">${avg>0?avg:'-'}</td>
        <td>${need || 0}</td>
        <td>${rec == null ? '-' : (rec || 0)}</td>
        <td>${rateTxt(rectRate, rectRate != null)}</td>
      </tr>`;
  }).join('');
  return head + `<tbody>${rows || `<tr><td colspan="10" class="empty">该区域暂无门店数据</td></tr>`}</tbody>`;
}

// fix51：视频巡检 · 区域汇总 → 该区域门店清单（与常规/自检一致风格，独立函数读 videoInspection.regions）
function showVideoRegionStores(region, position){
  region = decodeURIComponent(region || '');
  position = decodeURIComponent(position || '');
  const v = (appData && appData.videoInspection) || {};
  const rows = (v.regions || []).filter(r => r.region === region && r.position === position);
  if(!rows.length){
    alert('该区域暂无视频巡检门店数据');
    return;
  }
  const regionData = rows[0];
  const stores = regionData.stores || [];
  const total = regionData.storeCount || 0;
  const inspected = stores.length;
  const uninspected = Math.max(0, total - inspected);
  const monthLabel = v.monthLabel || '本月';

  regionModalSnapshot();$('regionModalTitle').textContent = `${html(region)} · 视频巡检门店清单`;
  $('regionModalSub').innerHTML =
    `组别：${html(position)}　区域门店总数：<b>${total}</b>　` +
    `已巡检：<b style="color:#1a7f37">${inspected}</b> 家　` +
    `未巡检：<b style="color:#c0392b">${uninspected}</b> 家` +
    `　<span style="color:#888">（${monthLabel}）</span>`;

  // fix109：与自检门店清单统一格式（10 列，平均分降序）
  const list = stores.slice().sort((a,b)=> (Number(b.score) || 0) - (Number(a.score) || 0));
  // fix191：整改列按报告类型拆分；unq2 数据迟到时先渲染、就绪后重绘
  const paint191 = ()=>{ $('regionModalTable').innerHTML = renderUniformStoreRows(list, 'SP'); };
  paint191();
  scheduleRectRepaint(paint191);
  $('regionModal').classList.add('active');
}

// 门店自检：点击区域行 → 该区域门店清单 + 本月是否已巡检
function showSelfRegionStores(region, position){
  const rname = decodeURIComponent(region || '');
  const pname = decodeURIComponent(position || '');
  const isWeekMode = (typeof selfRegionTypeFilter !== 'undefined' && selfRegionTypeFilter === 'week');
  const rows = (appData.selfInspection.regions || []).filter(r=>r.region===rname && r.position===pname);
  if(!rows.length){
    alert('该区域暂无自检门店数据');
    return;
  }
  const monthLabel = (appData.selfInspection || {}).monthLabel || '本月';
  // fix263：周检应完成周数（aggregate 输出 weekPerStore=区间周数；旧数据兜底按区间天数算）
  const si0 = appData.selfInspection || {};
  const weekExpectedPerStore = si0.weekPerStore || Math.max(1, Math.ceil(((new Date(si0.rangeEnd||0) - new Date(si0.rangeStart||0)) / 86400000 + 1) / 7)) || 1;

  // 同一门店可能来自多个自检任务，按 storeCode 去重
  const seen = new Set();
  const list = [];
  rows.forEach(r=>(r.stores || []).forEach(s=>{
    const k = String(s.storeCode || s.storeName || '');
    if(!k || seen.has(k)) return;
    seen.add(k);
    list.push(s);
  }));
  list.sort((a,b)=>{
    if (isWeekMode) {
      return (b.week||0)-(a.week||0) ||
        ((b.avgScore||0) - (a.avgScore||0)) ||
        String(a.storeName||'').localeCompare(String(b.storeName||''),'zh');
    }
    return ((b.avgScore||0) - (a.avgScore||0)) ||
      ((b.monthCompleted||0)>0 ? 1:0) - ((a.monthCompleted||0)>0 ? 1:0) ||
      (b.completed||0)-(a.completed||0) ||
      String(a.storeName||'').localeCompare(String(b.storeName||''),'zh');
  });

  const total = rows[0].storeCount || list.length;
  const enrolled = list.length;

  regionModalSnapshot();$('regionModalTitle').textContent = `${rname} · 自检门店清单`;
  // fix35：删除「已提交/未提交/区间内提交」一行，只保留组别和门店统计
  $('regionModalSub').innerHTML =
    `组别：${html(pname)}　区域门店总数：${total}　参与自检任务：${enrolled}` +
    (isWeekMode ? `　<span style="color:#2563eb">本周检口径：每店每周 1 份，区间共 ${weekExpectedPerStore} 周</span>` : '');

  if (isWeekMode){
    // fix263：周检模式——每店完成进度（应完成周数 / 已完成 / 进度条）
    $('regionModalTable').innerHTML = `
    <thead><tr>
      <th>门店</th><th>应完成(周)</th><th>已完成</th><th style="min-width:180px">完成进度</th>
      <th>合格份数</th><th>平均分</th><th style="min-width:200px">周检报告（点击查看）</th>
    </tr></thead>
    <tbody>
      ${list.map(s=>{
        const cmp = s.week || 0;
        const pct = weekExpectedPerStore > 0 ? Math.min(100, Math.round(cmp / weekExpectedPerStore * 1000) / 10) : 0;
        const done = cmp >= weekExpectedPerStore;
        const barColor = done ? '#16a34a' : (pct >= 50 ? '#f59e0b' : '#ef4444');
        const avg = s.weekScoreCount > 0 ? s.weekScore : '-';
        // fix264：列出该店每一份周检报告，可点击查看详情
        const wkReps = (s.reports || []).filter(r => String(r.tn || '').indexOf('周检') >= 0);
        const repLinks = wkReps.length ? wkReps.map(r=>{
          const unreviewed = (r.ps === '未点评') || (r.s == null || isNaN(r.s));
          const scoreTxt = (r.s == null || isNaN(r.s)) ? (r.ps || '未点评') : r.s;
          const link = unreviewed
            ? `<span style="color:#bbb">${r.d}（未点评）</span>`
            : r.rid
            ? reportLink({ reportId: r.rid, signId: r.sid, storeName: s.storeName, region: rname, reportDate: r.d, score: r.s, isPass: r.pass }, `${r.d}（${scoreTxt}分）`, 'ZJ')
            : `<a class="report-link" href="${HYY_WEB_BASE}/selfTestReport-details?beFrom=${encodeURIComponent('自检报告')}&planType=ZJ" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" style="text-decoration:underline">${r.d}（${scoreTxt}分）</a>`;
          return `<div style="margin:2px 0">${link}</div>`;
        }).join('') : '<span style="color:#999">暂无周检报告</span>';
        return `
          <tr>
            <td>${html(s.storeName)}</td>
            <td>${weekExpectedPerStore}</td>
            <td>${cmp}</td>
            <td>
              <div style="display:flex;align-items:center;gap:8px">
                <div style="flex:1;height:10px;background:#e5e7eb;border-radius:5px;overflow:hidden">
                  <div style="width:${pct}%;height:100%;background:${barColor};border-radius:5px;transition:width .4s"></div>
                </div>
                <span class="${rateClass(pct)}" style="min-width:52px;text-align:right">${pct}%</span>
              </div>
            </td>
            <td>${s.weekPass || 0}</td>
            <td class="${avg>0?scoreClass(avg):''}">${avg>0?avg:'-'}</td>
            <td style="text-align:left">${repLinks}</td>
          </tr>
        `;
      }).join('')}
      ${list.length===0?'<tr><td colspan="7" class="empty">该区域暂无参与周检的门店</td></tr>' : ''}
    </tbody>
  `;
    $('regionModal').classList.add('active');
    return;
  }

  const _fmtMD = d => { const t=String(d||''); return t.length>=10 ? t.slice(5,7)+'/'+t.slice(8,10) : t; };
  const paint191 = ()=>{ $('regionModalTable').innerHTML = `
    <thead><tr>
      <th>门店</th><th>应完成份数</th><th>已完成</th><th>完成率</th>
      <th>合格份数</th><th>合格率</th><th>平均分</th>
      <th>应整改单数</th><th>已整改</th><th>整改率</th>
      <th>报告周期</th>
    </tr></thead>
    <tbody>
      ${list.map(s=>{
        const qTotal = (s.qualified||0) + (s.unqualified||0);
        const qRate = qTotal > 0 ? Math.round((s.qualified||0) / qTotal * 1000) / 10 : 0;
        const exp = s.expected;
        const cmp = s.completed || 0;
        const completionRate = (exp > 0) ? Math.round((cmp / exp) * 1000) / 10 : 0;
        // 整改率：按每店自己的 yzg/dzg（来自 rectification 按 sn 聚合）
        let rec = s.rectified || 0;
        let rectTotal = rec + (s.needRectify || 0);
        // fix191：按报告类型(ZJ=门店自检)拆分整改单——原为全类型混合数，与视频/常规清单重复
        const bm191 = __rectByTypeMap();
        if(bm191){
          const o = (bm191.ZJ || {})[(s.storeName || '').trim()];
          rec = o ? o.done : 0;
          rectTotal = o ? o.total : 0;
        }
        const rectifyRate = rectTotal > 0 ? Math.round((rec / rectTotal) * 1000) / 10 : 0;
        // fix278：报告周期——该店本区间内自检报告的日期范围（最早~最晚）
        const ds = (s.reports || []).map(r=>r.d).filter(Boolean).sort();
        const period = ds.length ? (ds.length===1 ? _fmtMD(ds[0]) : `${_fmtMD(ds[0])} ~ ${_fmtMD(ds[ds.length-1])}`) : '—';
        return `
          <tr>
            <td>${html(s.storeName)}</td>
            <td>${exp === undefined ? '-' : exp}</td>
            <td>${cmp}</td>
            <td class="${rateClass(completionRate)}">${exp > 0 ? completionRate + '%' : '-'}</td>
            <td>${s.qualified}</td>
            <td class="${rateClass(qRate)}">${qTotal > 0 ? qRate + '%' : '-'}</td>
            <td class="${s.avgScore>0?scoreClass(s.avgScore):''}">${s.avgScore>0?s.avgScore:'-'}</td>
            <td>${rectTotal}</td>
            <td>${rec}</td>
            <td class="${rateClass(rectifyRate)}">${rectTotal > 0 ? rectifyRate + '%' : '-'}</td>
            <td style="white-space:nowrap;color:#555">${period}</td>
          </tr>
        `;
      }).join('')}
      ${list.length===0?'<tr><td colspan="11" class="empty">该区域暂无参与自检任务的门店</td></tr>':''}
    </tbody>
  `; };
  paint191();
  scheduleRectRepaint(paint191);
  $('regionModal').classList.add('active');
}

function closeRegionModal(){
  $('regionModal').classList.remove('active');
  window.__regionModalStack = [];
  $('regionModalBack').style.display = 'none';
}

// fix109m：regionModal 层级返回——每次填入新内容前先快照上一层，弹窗右上角"返回上一页"逐层回退
window.__regionModalStack = [];
function regionModalSnapshot(){
  const modal = $('regionModal');
  if(!modal.classList.contains('active')){
    // fix109m4：第一层弹窗（如排名页直接打开的报告明细）也显示返回按钮，点了关闭弹窗回到页面
    window.__regionModalStack.push({ close: true });
    $('regionModalBack').style.display = '';
    return;
  }
  const t = $('regionModalTable').innerHTML;
  if(!t || !t.trim()) return;
  window.__regionModalStack.push({
    title: $('regionModalTitle').textContent,
    sub: $('regionModalSub').innerHTML,
    table: t
  });
  $('regionModalBack').style.display = '';
}
function regionModalBack(){
  const prev = window.__regionModalStack.pop();
  if(!prev || prev.close){ closeRegionModal(); return; }
  regionModalSnapshot();$('regionModalTitle').textContent = prev.title;
  $('regionModalSub').innerHTML = prev.sub;
  $('regionModalTable').innerHTML = prev.table;
  $('regionModalBack').style.display = window.__regionModalStack.length ? '' : 'none';
}

// fix46：自检报告弹窗——展示单店所有自检报告明细（日期 / 类型 / 点评 / 分数）
//   入参 encodeURIComponent 后的 storeName/position/region，传进来后 decode
function showStoreSelfReports(storeNameEnc, positionEnc, regionEnc){
  const storeName = decodeURIComponent(storeNameEnc || '');
  const position  = decodeURIComponent(positionEnc  || '');
  const region    = decodeURIComponent(regionEnc    || '');

  // 从 appData.selfInspection.rankStores 里反查该店的 reports 数组
  const stores = (appData.selfInspection && appData.selfInspection.rankStores) || [];
  const target = stores.find(s => (s.storeName||'') === storeName && (s.position||'') === position);
  const reports = (target && target.reports) ? target.reports.slice() : [];

  regionModalSnapshot();$('regionModalTitle').textContent = `${html(storeName)} · 自检报告明细`;
  $('regionModalSub').innerHTML =
    `区域：${html(region)}　组别：${html(position)}　报告数：<b>${reports.length}</b>`;

  $('regionModalTable').innerHTML = `
    <thead><tr>
      <th>日期</th><th>自检类型</th><th>点评结果</th><th>分数</th><th>报告</th>
    </tr></thead>
    <tbody>
      ${reports.map(r=>{
        const passTxt = r.ps || (r.pass ? '合格' : '不合格');
        // 合格=绿色、不合格=红色；未点评用灰色
        const passStyle = r.pass ? 'color:#1a7f37;font-weight:600' : (r.ps === '未点评' ? 'color:#999' : 'color:#c0392b;font-weight:600');
        const scoreTxt = (r.s == null || isNaN(r.s)) ? (r.ps || '未点评') : r.s;
        const scoreCls = (typeof r.s === 'number' && r.s > 0) ? scoreClass(r.s) : '';
        // fix109l：未点评的报告无明细可看，点了会报错 → 不给点，显示灰色占位
        const unreviewed = (r.ps === '未点评') || (r.s == null || isNaN(r.s));
        const cell = unreviewed
          ? '<span style="color:#bbb">未点评</span>'
          : r.rid
          ? reportLink({ reportId: r.rid, signId: r.sid, storeName: storeName, region: region, reportDate: r.d, score: r.s, isPass: r.pass }, '查看详情', 'ZJ')
          : `<a class="report-link" href="${HYY_WEB_BASE}/selfTestReport-details?beFrom=${encodeURIComponent('自检报告')}&planType=ZJ" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" onclick="event.stopPropagation()" style="color:#888;text-decoration:underline">打开自检报告</a>`;
        return `
          <tr>
            <td>${html(r.d || '-')}</td>
            <td>${html(r.tn || '-')}</td>
            <td style="${passStyle}">${html(passTxt)}</td>
            <td class="${scoreCls}">${scoreTxt}</td>
            <td>${cell}</td>
          </tr>
        `;
      }).join('')}
      ${reports.length===0?'<tr><td colspan="5" class="empty">该门店在当前区间内暂无自检报告</td></tr>':''}
    </tbody>
  `;
  $('regionModal').classList.add('active');
}

// fix109h：常规(CG)/视频(SP)/AI 巡检门店的多份报告明细弹窗（与自检「查看报告(N)」同风格）
// fix216：scOnly=1 → 自检报告视图（排名页「自检报告」列入口）：只展示被标记自检的报告
function showStoreInspReports(kind, storeNameEnc, positionEnc, scOnly){
  const storeName = decodeURIComponent(storeNameEnc || '');
  const position  = decodeURIComponent(positionEnc || '');
  const typeLabel = kind === 'CG' ? '常规巡检（QSC）' : (kind === 'SP' ? '视频巡检' : 'AI 慧检');
  const planType  = kind === 'CG' ? 'CG' : (kind === 'SP' ? 'SP' : 'AI');
  // 反查门店记录（reports 数组在 raw 聚合模式下由 aggregate.js 产出）
  let reports = [];
  const pools = [
    kind === 'CG' ? (appData.stores || []) : null,
    kind === 'SP' ? ((appData.videoInspection && appData.videoInspection.stores) || []) : null,
    kind === 'AI' ? ((appData.aiInspection && appData.aiInspection.stores) || []) : null,
  ].filter(Boolean);
  for(const stores of pools){
    const target = stores.find(s => (s.storeName||'') === storeName && (!position || (s.position||'') === position));
    if(target){ reports = (target.reports || []).slice(); if(reports.length) break; }
  }
  reports.sort((a,b)=> (b.d||'').localeCompare(a.d||''));
  // fix216：自检视图只留被标记的报告（手动标记+模板自动判定同源 mk）
  const isSc = !!scOnly;
  if (isSc) reports = reports.filter(r=>r.mk);

  // fix195：记录当前弹窗参数与报告行（勾选「自检」重算后按原参数重开弹窗）
  window.__lastInspReportsArgs = { kind, storeNameEnc, positionEnc };
  window.__curInspReports = reports;
  const markedCnt = reports.filter(r=>r.mk).length;

  regionModalSnapshot();$('regionModalTitle').textContent = `${html(storeName)} · ${typeLabel}${isSc ? '自检' : ''}报告明细`;
  $('regionModalSub').innerHTML = isSc
    ? `组别：${html(position)}　自检报告：<b>${reports.length}</b> 份（不计入 QSC 统计）　<span style="color:#888">（当前查询区间）</span>`
    : `组别：${html(position)}　报告数：<b>${reports.length - markedCnt}</b>${markedCnt ? `<span style="color:#b8860b">（另有自检 ${markedCnt} 份，不计入统计）</span>` : ''}　<span style="color:#888">（当前查询区间）</span>`;

  $('regionModalTable').innerHTML = `
    <thead><tr>
      <th>日期</th><th>巡检类型</th><th>结果</th><th>分数</th><th>巡店报告</th><th>自检报告</th>
    </tr></thead>
    <tbody>
      ${reports.map((r,idx)=>{
        const pass = (r.pass === true || Number(r.pass) === 1);
        const passStyle = r.pass == null ? 'color:#999' : (pass ? 'color:#1a7f37;font-weight:600' : 'color:#c0392b;font-weight:600');
        const passTxt = r.pass == null ? '-' : (pass ? '合格' : '不合格');
        const scoreCls = (r.s != null && r.s > 0) ? scoreClass(r.s) : '';
        // fix109l：无分数的报告不给点详情，避免报错
        const link = (r.s == null || !(r.s > 0))
          ? '<span style="color:#bbb">未点评</span>'
          : r.rid
          ? reportLink({ reportId: r.rid, signId: r.sid, storeName: storeName, region: '', reportDate: r.d, score: r.s, isPass: r.pass }, '查看详情', planType)
          : '<span style="color:#999">无报告编号</span>';
        // fix195：「自检」标记 —— key=888 可勾选（勾选即从 QSC 计分统计剔除并全页重算）；
        //   被标记的报告仍显示，但不计入分数/报告数等统计口径
        // fix203：模板自动判定（QSC常规巡检·直营自检表）与手动勾选同效
        // fix206：「巡店报告」列恒显示查看详情链接（被标记报告也不挪走）；
        //   「自检报告」列只放标记——手动+自动渲染一致（绿色「✅ 自检」），
        //   888 对未标记报告就地勾选，勾选后全页重算重开弹窗
        const repCell = link;
        const scCell = r.mk
          ? '<span style="color:#1a7f37;font-weight:600">✅ 自检</span>'
          : (window.__IS_KEY888__ && r.mkKey)
            ? `<label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;font-size:12px;color:#555;white-space:nowrap"><input type="checkbox" onchange="__toggleScMarkByRow(this,${idx})">自检</label>`
            : '<span style="color:#ccc">-</span>';
        return `
          <tr${r.mk ? ' style="background:rgba(255,193,7,.10)"' : ''}>
            <td>${html(r.d || '-')}</td>
            <td>${html(r.tn || typeLabel)}</td>
            <td style="${passStyle}">${passTxt}</td>
            <td class="${scoreCls}">${(r.s != null && r.s > 0) ? r.s : '-'}${r.mk ? '<span style="color:#b8860b;font-size:11px;margin-left:4px">不计分</span>' : ''}</td>
            <td>${repCell}</td>
            <td>${scCell}</td>
          </tr>
        `;
      }).join('')}
      ${reports.length===0?`<tr><td colspan="6" class="empty">${isSc ? '该门店在当前区间内暂无自检报告' : '该门店在当前区间内暂无报告明细'}</td></tr>`:''}
    </tbody>
  `;
  $('regionModal').classList.add('active');
}

/* ============================================================================
   fix195：常规巡检（QSC）「自检」标记 —— 交互与持久化
   ----------------------------------------------------------------------------
   · 标记真源 = data/selfCheckMarks.json（随仓库上线，全端生效）
   · key=888 页面勾选：内存即时生效 + 重算全页；localStorage 暂存，刷新不丢；
     右下角浮条「复制标记数据」发给维护侧合入上线后，其他访客刷新即可见
   · 非 888 状态：只读展示勾选结果（✅ 自检），统计口径同样剔除（数据同源）
   ============================================================================ */
window.__IS_KEY888__ = (function(){ try{ return new URLSearchParams(location.search).get('key') === '888'; }catch(e){ return false; } })();
window.__SELF_CHECK_MARKS__ = {};
window.__SC_MARKS_LS__ = 'hyyScMarksLocal_v1';

function loadSelfCheckMarks(){
  let localMarks = null;
  if(window.__IS_KEY888__){
    try{ localMarks = JSON.parse(localStorage.getItem(window.__SC_MARKS_LS__) || 'null'); }catch(e){ localMarks = null; }
  }
  return fetch(`${DATA_BASE}/selfCheckMarks.json?v=${Date.now()}`, {cache:'no-store'})
    .then(r=> r.ok ? r.json() : {})
    .then(json=>{
      const server = (json && json.marks) || {};
      // key=888：本浏览器未上线的勾选暂存优先（勾选 = 用户最新意图），否则以线上文件为准
      window.__SELF_CHECK_MARKS__ = Object.assign({}, server, localMarks || {});
      if(window.__IS_KEY888__) setTimeout(()=>{ try{ __updateScSyncBar(); }catch(e){} }, 0);
    })
    .catch(()=>{ window.__SELF_CHECK_MARKS__ = localMarks || {}; });
}

// fix250：直营店 CG 报告非稽核三人组提交 = 门店自检（rid 集合，管线扫明细生成 selfCheckAuto.json）
window.__SELF_CHECK_AUTO_RIDS__ = new Set();
function loadSelfCheckAuto(){
  return fetch(`${DATA_BASE}/selfCheckAuto.json?v=${Date.now()}`, {cache:'no-store'})
    .then(r=> r.ok ? r.json() : {})
    .then(json=>{ window.__SELF_CHECK_AUTO_RIDS__ = new Set((json && json.rids) || []); })
    .catch(()=>{ window.__SELF_CHECK_AUTO_RIDS__ = new Set(); });
}

// fix253（12/7）：直营门店自检完成率（月报口径：已完成 ÷ 当月自然日×2），
//   由 build_self_completion.py 每日生成，整改追踪明细表按门店名查表展示。
window.__SELF_COMPLETION__ = { month:'', generatedAt:'', stores:[] };
function loadSelfCompletion(){
  return fetch(`${DATA_BASE}/selfCompletion.json?v=${Date.now()}`, {cache:'no-store'})
    .then(r=> r.ok ? r.json() : {})
    .then(json=>{ if(json && Array.isArray(json.stores)) window.__SELF_COMPLETION__ = json; })
    .catch(()=>{});
}
function selfCompletionOne(store, mn){
  if(!store) return '<td style="color:#98a2b3">-</td>';
  const denom = store.expectedEff || store.expected;
  const t = `${store.completed}/${denom}（${mn||''} 月报口径：已完成 ÷ max(已完成, 天数×2)）`;
  const color = store.rate >= 100 ? '#1e8e3e' : (store.rate >= 80 ? '#c0392b' : '#c0392b');
  return `<td><span title="${html(t)}" style="color:${color};font-weight:700">${store.rate}%</span></td>`;
}
function selfCompletionCells(sn){
  const d = window.__SELF_COMPLETION__ || {};
  const cur = ((d.stores||[]).find(s => s.storeName === sn));
  const prev = (((d.previous||{}).stores||[]).find(s => s.storeName === sn));
  return selfCompletionOne(cur, d.month) + selfCompletionOne(prev, (d.previous||{}).month);
}

// fix257（12/7）：rect 页「门店自检」类型 → 直营门店自检月报清单（10列：门店/应完成份数/
//   已完成/完成率/合格份数/合格率/平均分/应整改单数/已整改/整改率，按门店一行、平均分降序）。
//   数据来自 selfCompletion.json（本月 stores / 上月 previous.stores，随 rect 时段切换），
//   整改单按所选时段聚合 unqualified_v2.json 中 typ='ZJ' 的行。常规QSC/视频/AI 不受影响。
function renderSelfCheckRectTable(s, e){
  const d = window.__SELF_COMPLETION__ || {};
  const prev = d.previous || {};
  const sm = (s||'').slice(0,7);
  // 时段决定用哪个月的自检月报数据：上月→previous，其余→当月
  const src = (prev.month && sm === prev.month) ? prev : d;
  const monthLabel = src.month || '';
  // 该时段 ZJ 整改单按门店聚合（应整改单数 / 已整改）
  const rectMap = {};
  const allRect = (unq2State.data && unq2State.data.rectify) || [];
  for (const r of allRect){
    if ((r.typ||'CG') !== 'ZJ') continue;
    const dd = (r.d||'').slice(0,10);
    if (s && dd < s) continue;
    if (e && dd > e) continue;
    const sn = (r.sn||'').trim(); if(!sn) continue;
    const o = rectMap[sn] || (rectMap[sn] = {total:0, done:0});
    o.total += Number(r.total)||0;
    o.done  += Number(r.done)||0;
  }
  let list = (src.stores||[]).slice();
  const search = ($('unqRfSearch').value||'').trim().toLowerCase();
  if (search) list = list.filter(x=>(x.storeName||'').toLowerCase().includes(search));
  list.sort((a,b)=> (Number(b.avgScore)||0) - (Number(a.avgScore)||0));
  const rc = v => v >= 100 ? '#1e8e3e' : '#c0392b';
  const head = `<thead><tr>
    <th>门店</th><th>应完成份数</th><th>已完成</th><th>完成率</th>
    <th>合格份数</th><th>合格率</th><th>平均分</th>
    <th>应整改单数</th><th>已整改</th><th>整改率</th>
  </tr></thead>`;
  const body = list.map(x=>{
    const rm = rectMap[(x.storeName||'').trim()] || {total:0, done:0};
    const rr = rm.total ? Math.round(rm.done/rm.total*1000)/10 : 0;
    return `<tr>
      <td style="font-weight:700;color:#1A2A4A;white-space:nowrap">${html(x.storeName)}</td>
      <td>${x.expectedEff}</td>
      <td>${x.completed}</td>
      <td><span style="color:${rc(x.rate)};font-weight:700">${x.rate}%</span></td>
      <td>${x.qualified}</td>
      <td><span style="color:${rc(x.passRate)};font-weight:700">${x.passRate}%</span></td>
      <td class="${Number(x.avgScore)>0?scoreClass(x.avgScore):''}">${Number(x.avgScore)>0?x.avgScore:'-'}</td>
      <td>${rm.total}</td>
      <td>${rm.done}</td>
      <td>${rm.total?`<span style="color:${rc(rr)};font-weight:700">${rr}%</span>`:'-'}</td>
    </tr>`;
  }).join('');
  return head + `<tbody>${body || `<tr><td colspan="10" class="empty">${html(monthLabel)} 暂无直营门店自检数据</td></tr>`}</tbody>`;
}

window.__toggleScMarkByRow = async function(cbEl, idx){
  const rep = (window.__curInspReports || [])[idx];
  if(!rep || !rep.mkKey){ cbEl.checked = !cbEl.checked; return; }
  if(cbEl.checked){
    window.__SELF_CHECK_MARKS__[rep.mkKey] = { by:'key888', at:new Date().toISOString().slice(0,19).replace('T',' '), rid:rep.rid||'', sn:decodeURIComponent(window.__lastInspReportsArgs ? window.__lastInspReportsArgs.storeNameEnc : '')||'', d:rep.d||'', s:rep.s!=null?rep.s:'' };
  }else{
    delete window.__SELF_CHECK_MARKS__[rep.mkKey];
  }
  try{ localStorage.setItem(window.__SC_MARKS_LS__, JSON.stringify(window.__SELF_CHECK_MARKS__)); }catch(e){}
  __updateScSyncBar();
  // 全页重算（门店排名/区域汇总/组别汇总/总览共用一套聚合），再按原参数重开弹窗
  if(currentStart && currentEnd && typeof tryAggregateRange === 'function'){
    try{ await tryAggregateRange(currentStart, currentEnd); }catch(e){}
    try{
      const a = window.__lastInspReportsArgs;
      if(a && $('regionModal') && $('regionModal').classList.contains('active')) showStoreInspReports(a.kind, a.storeNameEnc, a.positionEnc);
    }catch(e){}
  }
};

function __updateScSyncBar(){
  let bar = document.getElementById('scSyncBar');
  if(!window.__IS_KEY888__){ if(bar) bar.remove(); return; }
  const n = Object.keys(window.__SELF_CHECK_MARKS__ || {}).length;
  if(!bar){
    bar = document.createElement('div'); bar.id = 'scSyncBar';
    bar.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:99997;background:#1A2A4A;color:#fff;padding:10px 14px;border-radius:10px;font-size:12px;box-shadow:0 4px 16px rgba(0,0,0,.28);display:flex;gap:10px;align-items:center;max-width:70vw';
    bar.innerHTML = '<span id="scSyncTxt"></span>'
      + '<button onclick="__copyScMarks()" style="cursor:pointer;border:0;border-radius:6px;padding:5px 10px;background:#4A90E2;color:#fff;font-size:12px;white-space:nowrap">复制标记数据</button>'
      + '<button onclick="__discardScLocal()" title="放弃本浏览器未上线的勾选，恢复线上状态" style="cursor:pointer;border:0;border-radius:6px;padding:5px 10px;background:rgba(255,255,255,.16);color:#fff;font-size:12px;white-space:nowrap">清掉本地改动</button>';
    document.body.appendChild(bar);
  }
  bar.style.display = n ? 'flex' : 'none';
  const t = document.getElementById('scSyncTxt');
  if(t) t.textContent = `🟡 自检标记共 ${n} 份（勾选已即时生效）— 点「复制标记数据」发给AI同步上线，其他访客才可见`;
}

window.__copyScMarks = function(){
  const payload = JSON.stringify({ version:1, updatedAt:new Date().toISOString().slice(0,19).replace('T',' '), note:'常规巡检(QSC)自检标记：被标记报告不计入QSC计分统计', marks: window.__SELF_CHECK_MARKS__ || {} });
  const done = ()=>{ try{ setStatus('自检标记已复制，发给AI即可同步上线', 'ok'); }catch(e){} };
  if(navigator.clipboard && navigator.clipboard.writeText){
    navigator.clipboard.writeText(payload).then(done).catch(()=>{ window.__fallbackCopy(payload); done(); });
  }else{ window.__fallbackCopy(payload); done(); }
};
window.__fallbackCopy = function(text){
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.cssText = 'position:fixed;left:-9999px;top:0';
  document.body.appendChild(ta); ta.select();
  try{ document.execCommand('copy'); }catch(e){}
  ta.remove();
};
window.__discardScLocal = function(){
  try{ localStorage.removeItem(window.__SC_MARKS_LS__); }catch(e){}
  location.reload();
};

function showRankRegionStores(region, position, typeName){
  region = decodeURIComponent(region || '');
  position = decodeURIComponent(position || '');
  const period = regionRankPeriod[typeName] || 'thisWeek';
  const rows = regionRankData[typeName] && regionRankData[typeName][period] ? regionRankData[typeName][period] : [];
  const r = rows.find(x => x.region === region && x.position === position);
  if(!r) return;
  const stores = (r.stores || []).slice();
  const total = r.storeCount || 0;
  const inspected = stores.length;
  const uninspected = Math.max(0, total - inspected);

  // 已做排前，未做排后；已做的按分数降序
  stores.sort((a,b)=>{
    const aDone = (a.regularScore != null || a.selfScore != null || a.score != null) ? 1 : 0;
    const bDone = (b.regularScore != null || b.selfScore != null || b.score != null) ? 1 : 0;
    if(aDone !== bDone) return bDone - aDone;
    const aScore = a.regularScore != null ? a.regularScore : (a.selfScore != null ? a.selfScore : (a.score || 0));
    const bScore = b.regularScore != null ? b.regularScore : (b.selfScore != null ? b.selfScore : (b.score || 0));
    return bScore - aScore;
  });

  const typeLabel = {all:'全部类型', regular:'常规巡检（QSC）', self:'门店自检', video:'视频巡检'}[typeName] || typeName;
  regionModalSnapshot();$('regionModalTitle').textContent = `${html(region)} · ${typeLabel}门店清单`;
  $('regionModalSub').innerHTML =
    `组别：${html(position)}　区域门店总数：<b>${total}</b>　` +
    `已做：<b style="color:#1a7f37">${inspected}</b>　` +
    `未做：<b style="color:#c0392b">${uninspected}</b>`;

  let thead, tbody;
  if(typeName === 'all'){
    thead = '<th>门店</th><th>常规巡检（QSC）</th><th>门店自检</th>';
    tbody = stores.map(s=>{
      const regDone = s.regularScore != null;
      const selfDone = s.selfScore != null;
      const regCell = regDone
        ? `<span class="badge-ok">已巡检</span> <span class="${scoreClass(s.regularScore)}">${s.regularScore}</span> ${s.regularIsPass === true ? '<span class="badge-ok">合格</span>' : (s.regularIsPass === false ? '<span class="badge-warn">不合格</span>' : '')}`
        : '<span class="badge-no">未巡检</span>';
      const selfCell = selfDone
        ? `<span class="badge-ok">已完成</span> <span class="${scoreClass(s.selfScore)}">${s.selfScore}</span> ${s.selfIsPass === true ? '<span class="badge-ok">合格</span>' : (s.selfIsPass === false ? '<span class="badge-warn">不合格</span>' : '')}`
        : '<span class="badge-no">未完成</span>';
      return `<tr><td>${html(s.storeName || s.storeCode || '-')}</td><td>${regCell}</td><td>${selfCell}</td></tr>`;
    }).join('');
  }else{
    const doneLabel = typeName === 'self' ? '已完成' : '已巡检';
    const noLabel = typeName === 'self' ? '未完成' : '未巡检';
    thead = `<th>门店</th><th>状态</th><th>得分</th><th>是否合格</th><th>不合格项</th>`;
    tbody = stores.map(s=>{
      const done = s.score != null;
      const score = s.score != null ? `<span class="${scoreClass(s.score)}">${s.score}</span>` : '-';
      const pass = s.isPass === true ? '<span class="badge-ok">合格</span>' : (s.isPass === false ? '<span class="badge-warn">不合格</span>' : '-');
      const unq = s.unRectifyNum || 0;
      return `<tr><td>${html(s.storeName || s.storeCode || '-')}</td><td>${done ? `<span class="badge-ok">${doneLabel}</span>` : `<span class="badge-no">${noLabel}</span>`}</td><td>${score}</td><td>${pass}</td><td>${unq}</td></tr>`;
    }).join('');
  }
  if(stores.length === 0){
    tbody = `<tr><td colspan="${typeName==='all'?3:5}" class="empty">本区域暂无门店数据</td></tr>`;
  }
  $('regionModalTable').innerHTML = `<thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody>`;
  $('regionModal').classList.add('active');
}

function regionTypeFromSub(subId){
  const map = {regionRankAll:'all', regionRankRegular:'regular', regionRankSelf:'self', regionRankVideo:'video'};
  return map[subId];
}

// Main tabs
document.querySelectorAll('#mainTabs .tab').forEach(b=>{
  b.onclick = ()=>{
    document.querySelectorAll('#mainTabs .tab').forEach(x=>x.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(x=>x.classList.remove('active'));
    b.classList.add('active');
    activeMainTab = b.dataset.t;
    $(activeMainTab).classList.add('active');
    const sub = activeSubTab[activeMainTab];
    if(sub) switchSubTab(sub);
    else if(activeMainTab === 'unqualifiedDetail') switchSubTab('unqSummary2'); // fix118：问题高发默认进入 v2 汇总
  };
});

function switchSubTab(subId){
  activeSubTab[activeMainTab] = subId;
  document.querySelectorAll('.subtabs .subtab').forEach(b=>b.classList.remove('active'));
  document.querySelectorAll('.module-panel').forEach(p=>p.classList.remove('active'));
  const btn = document.querySelector(`.subtab[data-sub="${subId}"]`);
  if(btn) btn.classList.add('active');
  const panel = $(subId);
  if(panel) panel.classList.add('active');

  // fix28：问题高发顶层 tab 的 7 个子面板，首次激活时按需加载 unqData
  if(subId.startsWith('unq')){
    // v2 汇总面板独立加载，不依赖旧 unqData
    if (subId === 'unqSummary2'){ renderUnqSummary(); return; }
    const ensure = unqData ? Promise.resolve() : loadUnqualified();
    ensure.then(()=>renderUnqualified());
  }
}

// Sub tabs
document.querySelectorAll('.subtab').forEach(b=>{
  b.onclick = ()=>switchSubTab(b.dataset.sub);
});

// fix134：分享本视图按钮 —— 页内弹层展示链接（不依赖 alert/prompt/剪贴板权限，内嵌 iframe 也可用）
// fix136：抽成全局函数，弹窗内「🔗 分享」按钮也调用它
window.openShareOverlay = function(urlOverride){
  const url = urlOverride || buildShareUrl();
  const isReport = url.indexOf('#r=') === 0 || url.includes('%22m%22%3A%22report%22') || url.includes('"m":"report"');
  let ov = document.getElementById('shareOverlay');
  if(!ov){
    ov = document.createElement('div');
    ov.id = 'shareOverlay';
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:99999;display:flex;align-items:center;justify-content:center;padding:24px';
    ov.onclick = (e)=>{ if(e.target===ov) ov.remove(); };
    document.body.appendChild(ov);
  }
  ov.innerHTML = `
    <div style="background:#fff;border-radius:12px;max-width:560px;width:100%;padding:18px 20px" onclick="event.stopPropagation()">
      <div style="font-size:15px;font-weight:700;color:#1A2A4A;margin-bottom:6px">🔗 分享链接已生成</div>
      <div style="font-size:12px;color:#7a8399;margin-bottom:10px">${isReport ? '对方打开后仅能看到这一份报告详情（只读，无任何操作按钮）' : '对方打开后仅能看到当前板块的只读视图'}</div>
      <textarea id="shareUrlBox" readonly style="width:100%;height:72px;border:1px solid #e3e6ee;border-radius:8px;padding:8px;font-size:12px;color:#1A2A4A;resize:none">${url}</textarea>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px">
        <button id="shareCopyBtn" style="background:#2f6fed;color:#fff;border:none;border-radius:8px;padding:8px 18px;cursor:pointer;font-size:13px">复制链接</button>
        <button onclick="document.getElementById('shareOverlay').remove()" style="background:#f0f2f7;color:#1A2A4A;border:none;border-radius:8px;padding:8px 18px;cursor:pointer;font-size:13px">关闭</button>
      </div>
    </div>`;
  const box = ov.querySelector('#shareUrlBox');
  box.onclick = ()=>{ box.select(); };
  ov.querySelector('#shareCopyBtn').onclick = ()=>{
    box.select(); box.setSelectionRange(0, url.length);
    let done = false;
    try{ done = document.execCommand('copy'); }catch(e){}
    if(!done && navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(url).then(()=>{ /* ok */ }, ()=>{});
      done = true; // 不阻塞提示
    }
    const btn = ov.querySelector('#shareCopyBtn');
    btn.textContent = done ? '✅ 已复制' : '请手动 Ctrl+C 复制';
    setTimeout(()=>{ btn.textContent = '复制链接'; }, 2000);
  };
  setTimeout(()=>{ box.select(); }, 50);
};
$('shareViewBtn').onclick = ()=>window.openShareOverlay();

// fix136：shareOverlay 层级高于所有弹窗（99999 > 99998/弹窗），在任何弹窗内都能弹出

// Search bindings (v2: 三类巡检 5 subtab 对应的新 search id)
$('selfRegionSearch').oninput = ()=>renderSelfInspection(appData);
$('selfStoreRankSearch').oninput = ()=>renderSelfInspection(appData);
$('regionSearch').oninput = ()=>renderRegularInspection(appData);
$('regularStoreRankSearch').oninput = ()=>renderRegularInspection(appData);
$('storeQuerySearch').oninput = ()=>renderRegularInspection(appData);
$('storeQueryScoreFilter').onchange = ()=>renderRegularInspection(appData);
$('videoRegionSearch').oninput = ()=>renderVideoInspection(appData);
$('videoStoreRankSearch').oninput = ()=>renderVideoInspection(appData);
$('aiRegionSearch').oninput = ()=>renderAiInspection(appData);
$('aiStoreRankSearch').oninput = ()=>renderAiInspection(appData);

// fix28：问题高发 tab 的搜索框绑定
$('unqCmpSearch').oninput = ()=>renderUnqCompare();
$('unqRfSearch').oninput = ()=>renderUnqRectify();

// Chart resize on window resize
window.addEventListener('resize', ()=>{
  if(selfTrendChart) selfTrendChart.resize();
  if(videoTrendChart) videoTrendChart.resize();
  document.querySelectorAll('.rank-chart').forEach(el=>{ if(el._chart) el._chart.resize(); });
});

// Initial load：默认按「本月 1 号 ~ 今天」走 raw 实时聚合，门店数用 data.json baseline（7/46/341）
// 右上角的「全部数据」按钮切换回 data.json 预生成快照；「上月/选择日期」走 raw。
initDates();
loadUnq2().catch(()=>{});   // fix191：预载整改明细（unqualified_v2.json），门店清单整改列按报告类型拆分用
// fix195+fix250：预载自检标记（selfCheckMarks.json）+ 自动自检 rid 集（selfCheckAuto.json），聚合前就位避免首屏分数闪变
const __scMarksReady = Promise.all([loadSelfCheckMarks().catch(()=>{}), loadSelfCheckAuto().catch(()=>{}), loadSelfCompletion().catch(()=>{})]);
// fix253：完成率文件到位后补刷一次整改追踪表，避免首屏先显示「-」
__scMarksReady.then(()=>{ try{ renderUnqRectify(); }catch(e){} });
(async function boot(){
  $('loading').style.display = 'block';
  if(typeof aggregateRange === 'function'){
    const dataReady = await preloadAllRawMonths();
    if(dataReady){
      await __scMarksReady;   // fix195：标记先于聚合就位
      await tryAggregateRange(currentStart, currentEnd);
    } else {
      await __scMarksReady;
      await loadData(false);
      showStaticBanner(currentStart, currentEnd, toBeijing(appData.generatedAt));
    }
  } else {
    await __scMarksReady;
    await loadData(false);
  }
  // fix53：无论走聚合路径还是 loadData，明细均已改为弹窗按需读取单报告小文件（fix89）
  $('loading').style.display = 'none';
  await applyShareView(); // fix134：只读分享链接命中时，切到对应视图并锁定
})();

/* ============================================================================
   fix134：分享本视图 —— 把当前页签+子页签+日期区间编码进链接 hash，
   对方打开后直接落到该视图并进入只读模式（隐藏顶部页签和日期筛选）
============================================================================ */
function b64uEnc(s){ return btoa(unescape(encodeURIComponent(s))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); }
function b64uDec(s){ s = String(s).replace(/-/g,'+').replace(/_/g,'/'); while(s.length % 4) s += '='; try{ return decodeURIComponent(escape(atob(s))); }catch(e){ return ''; } }
// fix144：包装所有「门店清单」弹窗函数——打开时把函数名+参数记到 #regionModal dataset，供分享链接还原
(function(){
  ['showRegionStores','showSelfRegionStores','showVideoRegionStores','showAiRegionStores','showRankRegionStores','showRegionStoresByName','showStoreSelfReports','showStoreInspReports'].forEach(fn=>{
    const orig = window[fn];
    if(typeof orig !== 'function') return;
    window[fn] = function(...a){
      const r = orig.apply(this, a);
      try{
        const m = $('regionModal');
        if(m) m.dataset.share = JSON.stringify({ m:'rstores', fn, a, s: currentStart, e: currentEnd });
      }catch(e){}
      return r;
    };
  });
})();
function buildShareUrl(){
  // fix144：门店清单弹窗打开时，优先分享弹窗内容（弹窗级 #u= 链接）
  const rm = $('regionModal');
  if(rm && rm.classList.contains('active') && rm.dataset.share){
    try{ return location.origin + location.pathname + '#u=' + b64uEnc(rm.dataset.share); }catch(e){}
  }
  // fix138：「查看更多」弹窗打开时，优先分享弹窗内容（弹窗级 #u= 链接）
  const uov = document.getElementById('unq2DetailOverlay');
  if(uov && document.body.contains(uov) && uov.dataset.share){
    try{
      return location.origin + location.pathname + '#u=' + b64uEnc(uov.dataset.share);
    }catch(e){}
  }
  // fix137：报告详情弹窗打开时，分享「这一份报告」——对方打开只看到该报告内容，无任何按钮
  const rmodal = $('reportDetailModal');
  if(rmodal && rmodal.classList.contains('active') && rmodal.dataset.share){
    try{
      const st = JSON.parse(rmodal.dataset.share);
      return location.origin + location.pathname + '#r=' + b64uEnc(JSON.stringify(st));
    }catch(e){}
  }
  // fix142b：把组别/区域筛选状态一并存入分享链接（同作用域直接读 let 变量）
  let rf = '__all__';
  try{
    rf = { regularInspection: regularRankRegionFilter, selfInspection: selfRankRegionFilter, videoInspection: videoRankRegionFilter }[activeMainTab] || '__all__';
  }catch(e){}
  const st = { t: activeMainTab, sub: activeSubTab[activeMainTab] || '', s: currentStart, e: currentEnd, ro: 1 };
  if(activePosFilter && activePosFilter !== '__all__'){
    st.g = activePosFilter;
    if(rf && rf !== '__all__') st.rf = rf;
  }
  return location.origin + location.pathname + '#s=' + b64uEnc(JSON.stringify(st));
}
function readShareHash(){
  // fix138：弹窗级分享（#u=）——「查看更多」记录表
  const mu = (location.hash || '').match(/[#&]u=([A-Za-z0-9\-_]+)/);
  if(mu){
    try{ const o = JSON.parse(b64uDec(mu[1])); return (o && (o.m==='unq2' || o.m==='rstores')) ? o : null; }catch(e){ return null; }
  }
  const m = (location.hash || '').match(/[#&]r=([A-Za-z0-9\-_]+)/);
  if(m){
    const raw = b64uDec(m[1]);
    try{ const o = JSON.parse(raw); return (o && o.m==='report') ? o : null; }catch(e){ return null; }
  }
  const m2 = (location.hash || '').match(/[#&]s=([A-Za-z0-9\-_]+)/);
  if(!m2) return null;
  const raw = b64uDec(m2[1]);
  try{ const o = JSON.parse(raw); return (o && o.t) ? o : null; }catch(e){ return null; }
}
// fix138：分享独占模式——隐藏页面全部背景内容（头部/页签/板块），只留分享目标本身
function enterShareSolo(){
  if(document.getElementById('shareSoloStyle')) return;
  const st2 = document.createElement('style');
  st2.id = 'shareSoloStyle';
  st2.textContent = 'body.share-solo>header,body.share-solo #mainTabs,body.share-solo section.panel,body.share-solo #loading,body.share-solo #error{display:none!important}body.share-solo{overflow:hidden;background:#f2f4f8}';
  document.head.appendChild(st2);
  document.body.classList.add('share-solo');
}
// fix138：让弹窗独占整屏（不透明全屏，看不到/点不到弹窗以外的任何内容）
function makeOverlaySolo(ov){
  if(!ov) return;
  ov.style.background = '#f2f4f8';
  ov.style.padding = '0';
  ov.onclick = null;
  const box = ov.firstElementChild;
  if(box){
    box.style.maxWidth = '100%';
    box.style.width = '100%';
    box.style.maxHeight = '100vh';
    box.style.minHeight = '100vh';
    box.style.height = '100vh';
    box.style.borderRadius = '0';
    box.style.margin = '0';
    box.style.overflow = 'auto';
  }
}
async function applyShareView(){
  const st = readShareHash();
  if(!st) return;
  // fix140：只有弹窗/报告级分享才进独占模式；#s= 板块级分享要显示 panel 本身，绝不能隐藏
  if(st.m === 'unq2' || st.m === 'report' || st.m === 'rstores') enterShareSolo();
  // fix147：门店清单/报告明细弹窗分享还原——重放记录的函数，弹窗独占全屏只读
  if(st.m === 'rstores'){
    const showRoBar3 = ()=>{
      if(!document.getElementById('shareRoBar')){
        document.body.insertAdjacentHTML('beforeend',
          '<div id="shareRoBar" style="position:fixed;left:0;right:0;bottom:0;background:#1A2A4A;color:#fff;padding:7px 16px;font-size:12px;text-align:center;z-index:99998">📖 只读分享 · 门店报告明细</div>');
      }
    };
    try{
      const fn = window[st.fn];
      const a = st.a || [];
      if(typeof fn !== 'function') throw new Error('fn missing');
      let n = 0;
      const iv = setInterval(async ()=>{
        n++;
        const ready = (typeof appData !== 'undefined' && appData && (appData.selfInspection || appData.positions));
        if(ready){
          clearInterval(iv);
          try{
            // fix149：先还原分享时的日期区间，再重放（否则对方打开落到默认区间，月份不一致）
            if(st.s && st.e && typeof applyDateRange === 'function'){
              $('startDate').value = st.s; $('endDate').value = st.e;
              await applyDateRange();
            }
            fn.apply(null, a);
          }catch(e){ console.warn('rstores replay failed', e); }
          setTimeout(()=>{
            const ov = $('regionModal');
            makeOverlaySolo(ov);
            try{ ov.querySelectorAll('button').forEach(b=>b.style.display='none'); }catch(e){}
            try{ ov.querySelectorAll('a').forEach(el=>el.style.display='none'); }catch(e){}
            showRoBar3();
          }, 300);
        } else if(n > 60){ clearInterval(iv); }
      }, 500);
    }catch(e){ console.warn('rstores share apply failed', e); }
    showRoBar3();
    return;
  }
  // fix138：弹窗级分享——「查看更多」不合格记录表，对方打开只见这张表，无任何按钮
  if(st.m === 'unq2'){
    const showRoBar = ()=>{
      if(!document.getElementById('shareRoBar')){
        document.body.insertAdjacentHTML('beforeend',
          '<div id="shareRoBar" style="position:fixed;left:0;right:0;bottom:0;background:#1A2A4A;color:#fff;padding:7px 16px;font-size:12px;text-align:center;z-index:99998">📖 只读分享 · 不合格记录（' + String(st.key||'').replace(/</g,'&lt;') + '）</div>');
      }
    };
    try{
      if(st.s && st.e){
        $('startDate').value = st.s; $('endDate').value = st.e;
        if(typeof applyDateRange === 'function') await applyDateRange();
      }
      const tb = document.querySelector('#mainTabs .tab[data-t="unqualifiedDetail"]');
      if(tb) tb.click();
      setTimeout(()=>{
        unq2State.type = st.type || 'CG';
        unq2State.dim = st.dim || 'cat';
        const sb = document.querySelector('.subtab[data-sub="unqSummary2"]');
        if(sb) sb.click();
        const targetId = (st.type||'CG') + '|' + (st.dim||'cat') + '|' + st.key;
        let tries = 0;
        const timer = setInterval(()=>{
          tries++;
          if(UNQ2_GROUP_ENTS[targetId]){
            clearInterval(timer);
            unq2ShowDetail(targetId);
            const ov2 = document.getElementById('unq2DetailOverlay');
            makeOverlaySolo(ov2);
            if(ov2) ov2.querySelectorAll('button').forEach(b=>b.style.display='none');
            showRoBar();
          } else if(tries > 40){
            clearInterval(timer);
          }
        }, 300);
      }, 600);
    }catch(e){ console.warn('unq2 share apply failed', e); }
    showRoBar();
    return;
  }
  // fix137/fix138：报告级分享——独占整屏只渲染这一份报告，无页签/筛选/返回/关闭等任何按钮
  if(st.m === 'report'){
    try{
      const a = st.a || [];
      if(typeof showReportDetail === 'function') showReportDetail(a[0]||'', a[1]||'', a[2]||'', a[3]||'', a[4]||'', a[5]||'', a[6]===''?null:a[6], a[7]===''?null:a[7]);
    }catch(e){ console.warn('report share apply failed', e); }
    // fix138：独占显示——背景全部隐藏，弹窗全屏不透明
    makeOverlaySolo($('reportDetailModal'));
    // 弹窗头部按钮全部隐藏（返回上一页/关闭/分享），只留标题
    try{
      const hd = document.querySelector('#reportDetailModal .modal-header');
      if(hd) hd.querySelectorAll('button').forEach(b=>b.style.display='none');
    }catch(e){}
    // 弹窗内容里的操作按钮/外链也隐藏（照片仍可点击放大）
    try{
      document.querySelectorAll('#reportDetailBody button, #reportDetailBody a').forEach(el=>el.style.display='none');
    }catch(e){}
    if(!document.getElementById('shareRoBar')){
      document.body.insertAdjacentHTML('beforeend',
        '<div id="shareRoBar" style="position:fixed;left:0;right:0;bottom:0;background:#1A2A4A;color:#fff;padding:7px 16px;font-size:12px;text-align:center;z-index:99998">📖 只读分享 · 报告详情</div>');
    }
    return;
  }
  // fix215：巡检变化对比「可交互分享页」——组别锁死培训组（fix196 同款机制），
  //   结论芯片/区域/搜索可点；无任何自刷新（fix210 口径：纯只读快照）
  if (st.solo === 'cmp'){
    // fix229：带 sn（单店分享）时不锁培训组，仅按门店过滤；无 sn 保持 fix215 培训组锁
    window.__soloCmp = !st.sn;
    window.__soloStore = st.sn || '';
    if (!document.getElementById('shareCmpSoloStyle')){
      const cst2 = document.createElement('style');
      cst2.id = 'shareCmpSoloStyle';
      cst2.textContent = 'body.share-cmp-solo>header .datebar,body.share-cmp-solo>header #updateBtn,body.share-cmp-solo #mainTabs,body.share-cmp-solo .range-banner,body.share-cmp-solo #unqSnapshotBar,body.share-cmp-solo #unqSubTabs,body.share-cmp-solo>header .subtitle{display:none!important}body.share-cmp-solo #unqCompare .filterbar{top:var(--soloStickyTop,105px)!important}';
      document.head.appendChild(cst2);
    }
    document.body.classList.add('share-cmp-solo');
    // fix214 同款：吸附线按页头实际高度运行时重算（写死值必留缝隙）
    try{
      const __cmpStickyFix = () => {
        const hd6 = document.querySelector('body>header');
        if (hd6) document.documentElement.style.setProperty('--soloStickyTop', hd6.offsetHeight + 'px');
      };
      __cmpStickyFix();
      window.addEventListener('resize', __cmpStickyFix);
      setTimeout(__cmpStickyFix, 500);
      setTimeout(__cmpStickyFix, 1500);
    }catch(e){ console.warn('cmp solo sticky fix failed', e); }
    try{
      const tbC = document.querySelector('#mainTabs .tab[data-t="unqualifiedDetail"]');
      if (tbC) tbC.click();
      setTimeout(()=>{
        const sbC = document.querySelector('.subtab[data-sub="unqCompare"]');
        if (sbC) sbC.click();
        // fix229：单店分享——把搜索框锁定到该门店，渲染前设置即生效
        if (st.sn){
          const inp = $('unqCmpSearch');
          if (inp){ inp.value = st.sn; inp.disabled = true; inp.style.opacity = '.7'; }
        }
        // unq2 晚到时 onUnq2Ready 会因 unqCompare 已 active 而自动重绘
      }, 400);
    }catch(e){ console.warn('cmp solo share apply failed', e); }
    const dbC = document.querySelector('.datebar'); if(dbC) dbC.style.display = 'none';
    const svC = $('shareViewBtn'); if(svC) svC.style.display = 'none';
    const spC = document.getElementById('sharePngBtn'); if(spC) spC.style.display = 'none';
    if(!document.getElementById('shareRoBar')){
      document.body.insertAdjacentHTML('beforeend',
        '<div id="shareRoBar" style="position:fixed;left:0;right:0;bottom:0;background:#1A2A4A;color:#fff;padding:7px 16px;font-size:12px;text-align:center;z-index:99998">📖 ' + (st.sn ? ('巡检变化对比 · ' + String(st.sn).replace(/</g,'&lt;')) : '巡检变化对比 · 培训组') + '（分享视图 · 只读快照）</div>');
    }
    // fix217：数据跟随——同 rect，每 10 分钟比对时间戳，变了整页 reload
    startSoloDataWatch();
    return;
  }
  // fix196：整改追踪「可交互分享页」——组别锁死培训组、其他筛选可点、
  //   新增本月/上月时段按钮（仅此页生效，不还原 st.s/st.e 全局区间、不加只读锁）
  if (st.solo === 'rect'){
    window.__soloRect = true;
    window.__soloMonth = (st.mo === 'last') ? 'last' : 'this';
    // CSS 隐藏：顶部页签/日期栏/全局区间横幅(range-banner 是 boot 异步创建，用类选择器兜底)/快照提示条/板块子页签
    if (!document.getElementById('shareRectSoloStyle')){
      const sst = document.createElement('style');
      sst.id = 'shareRectSoloStyle';
      sst.textContent = 'body.share-rect-solo>header .datebar,body.share-rect-solo>header #updateBtn,body.share-rect-solo #mainTabs,body.share-rect-solo .range-banner,body.share-rect-solo #unqSnapshotBar,body.share-rect-solo #unqSubTabs,body.share-rect-solo #unqRfRgSel,body.share-rect-solo #unqRectify h2.pt,body.share-rect-solo #unqRfSummary,body.share-rect-solo>header .subtitle{display:none!important}body.share-rect-solo #unqRfSoloMonthBar{position:static!important}body.share-rect-solo #unqRectify .filterbar{top:var(--soloStickyTop,70px)!important}';
      document.head.appendChild(sst);
    }
    document.body.classList.add('share-rect-solo');
    // fix213：吸附线不再写死——运行时按页头实际高度重算（页头隐藏日期条/副标题后高度≠105/70，
    //   写死值必留缝隙、滚动时表格行从页头与筛选条之间露出）；resize 与延迟各补测一次防 late reflow
    try{
      const __rectStickyFix = () => {
        const hd4 = document.querySelector('body>header');
        if (hd4) document.documentElement.style.setProperty('--soloStickyTop', hd4.offsetHeight + 'px');
      };
      __rectStickyFix();
      window.addEventListener('resize', __rectStickyFix);
      setTimeout(__rectStickyFix, 500);
      setTimeout(__rectStickyFix, 1500);
    }catch(e){ console.warn('rect solo sticky fix failed', e); }
    try{
      const tb = document.querySelector('#mainTabs .tab[data-t="unqualifiedDetail"]');
      if (tb) tb.click();
      setTimeout(()=>{
        const sb = document.querySelector('.subtab[data-sub="unqRectify"]');
        if (sb) sb.click();
        // unq2 晚到时 onUnq2Ready 会因 unqRectify 已 active 而自动重绘
      }, 400);
    }catch(e){ console.warn('rect solo share apply failed', e); }
    // 隐藏日期栏 / 分享按钮（datebar 可能在 header 内，直接找）
    const db3 = document.querySelector('.datebar'); if(db3) db3.style.display = 'none';
    const sbv3 = $('shareViewBtn'); if(sbv3) sbv3.style.display = 'none';
    const spv3 = document.getElementById('sharePngBtn'); if(spv3) spv3.style.display = 'none';
    if(!document.getElementById('shareRoBar')){
      document.body.insertAdjacentHTML('beforeend',
        '<div id="shareRoBar" style="position:fixed;left:0;right:0;bottom:0;background:#1A2A4A;color:#fff;padding:7px 16px;font-size:12px;text-align:center;z-index:99998">📖 整改追踪 · 培训组（分享视图 · 只读快照）</div>');
    }
    // fix217：数据跟随——每 10 分钟比对 data.json/unqualified_v2.json 时间戳，变了整页 reload
    //   （fix210 的纯只读快照升级为自动跟随原看板数据更新）
    startSoloDataWatch();
    return;
  }
  // fix209：门店分数排名「可交互分享页」——锁死 常规巡检(QSC)→门店分数排名及明细→培训组（直营组），
  //   「巡检报告」查看保留（报告/门店清单弹窗不受限，弹窗内可继续看报告）；
  //   顶部页签/日期栏/板块子页签隐藏，组别按钮禁点只读；
  //   fix210：禁用一切自动更新（自身 10 分钟比对重载已移除，全局 10 分钟刷新对本页豁免）——纯只读快照
  if(st.solo === 'rank'){
    // fix142 同款：组别须在渲染前设置，子页签渲染时即生效
    if(st.g) activePosFilter = st.g;
    if(!document.getElementById('shareRankSoloStyle')){
      const rst = document.createElement('style');
      rst.id = 'shareRankSoloStyle';
      rst.textContent = 'body.share-rank-solo>header #updateBtn,body.share-rank-solo>header #statusPill,body.share-rank-solo>header .datebar input[type=date],body.share-rank-solo>header .datebar label,body.share-rank-solo>header #applyDateBtn,body.share-rank-solo #mainTabs,body.share-rank-solo .range-banner,body.share-rank-solo #regularSubTabs{display:none!important}body.share-rank-solo #regularStoreRankPosFilter{pointer-events:none!important;opacity:.55}body.share-rank-solo #regularStoreRank .filterbar{top:var(--soloStickyTop,105px)!important}';
      document.head.appendChild(rst);
    }
    document.body.classList.add('share-rank-solo');
    // fix214：与 fix213 同款——rank solo 吸附线按页头实际高度运行时重算
    //   （页头=标题行+日期条「上月/本月」按钮，高度≠全局写死的 105，缝隙会漏表格行/标题）
    try{
      const __rankStickyFix = () => {
        const hd5 = document.querySelector('body>header');
        if (hd5) document.documentElement.style.setProperty('--soloStickyTop', hd5.offsetHeight + 'px');
      };
      __rankStickyFix();
      window.addEventListener('resize', __rankStickyFix);
      setTimeout(__rankStickyFix, 500);
      setTimeout(__rankStickyFix, 1500);
    }catch(e){ console.warn('rank solo sticky fix failed', e); }
    try{
      const tbR = document.querySelector('#mainTabs .tab[data-t="regularInspection"]');
      if(tbR) tbR.click();
      setTimeout(()=>{
        const sbR = document.querySelector('.subtab[data-sub="regularStoreRank"]');
        if(sbR) sbR.click();
        // 组别锁死还原：模拟点击「培训组」按钮（与手点完全等价：选中态+过滤+区域chip 同时生效；
        //   默认页签在 boot 时已按 __all__ 渲染过，仅设 activePosFilter 不会重绘，必须补一次点击）
        if(st.g){
          let nR = 0;
          const ivR = setInterval(()=>{
            nR++;
            const gb = document.querySelector('#regularStoreRankPosFilter .fbtn[data-pos="'+CSS.escape(st.g)+'"]');
            if(gb){
              if(!gb.classList.contains('active')) gb.click();
              clearInterval(ivR);
            } else if(nR > 40){ clearInterval(ivR); }
          }, 250);
        }
      }, 400);
    }catch(e){ console.warn('rank solo share apply failed', e); }
    // fix210：datebar 恢复显示（只留「上月数据/本月数据」快捷按钮，日期输入/应用按钮由 CSS 隐藏）
    const svR = $('shareViewBtn'); if(svR) svR.style.display = 'none';
    const spR = document.getElementById('sharePngBtn'); if(spR) spR.style.display = 'none';
    if(!document.getElementById('shareRoBar')){
      document.body.insertAdjacentHTML('beforeend',
        '<div id="shareRoBar" style="position:fixed;left:0;right:0;bottom:0;background:#1A2A4A;color:#fff;padding:7px 16px;font-size:12px;text-align:center;z-index:99998">📖 门店分数排名及明细 · 培训组（直营组）（分享视图 · 只读快照）</div>');
    }
    // fix217：数据跟随——同 rect，每 10 分钟比对时间戳，变了整页 reload（恢复 fix209 机制）
    startSoloDataWatch();
    return;
  }
  try{
    if(st.s && st.e){
      $('startDate').value = st.s; $('endDate').value = st.e;
      if(typeof applyDateRange === 'function') await applyDateRange();
    }
    const tb = document.querySelector(`#mainTabs .tab[data-t="${st.t}"]`);
    // fix142：还原组别筛选（须在渲染前设置，子页签渲染时即生效；区域筛选由下方模拟点击还原）
    if(st.g) activePosFilter = st.g;
    if(tb) tb.click();
    if(st.sub){
      setTimeout(()=>{
        const sb = document.querySelector(`.subtab[data-sub="${st.sub}"]`);
        if(sb) sb.click();
        // fix142b：还原组别/区域筛选——直接模拟点击对应按钮（与手点完全等价，选中态+过滤同时生效）
        const ttype = { regularInspection:'regular', selfInspection:'self', videoInspection:'video', aiInspection:'ai' }[st.t];
        if(st.g && ttype){
          let n = 0;
          const iv = setInterval(()=>{
            n++;
            const gb = document.querySelector(`#${ttype}StoreRankPosFilter .fbtn[data-pos="${CSS.escape(st.g)}"]`) ||
                       document.querySelector(`#${ttype}RegionPosFilter .fbtn[data-pos="${CSS.escape(st.g)}"]`);
            if(gb){
              if(!gb.classList.contains('active')) gb.click();
              if(st.rf && st.rf !== '__all__'){
                const rb = document.querySelector(`#${ttype}StoreRankRegionFilter .fbtn[data-region="${CSS.escape(st.rf)}"]`);
                if(rb && !rb.classList.contains('active')) rb.click();
              }
              clearInterval(iv);
            } else if(n > 40){ clearInterval(iv); }
          }, 250);
        }
      }, 500);
    }
  }catch(e){ console.warn('share view apply failed', e); }
  // fix141：只读锁定——点过的按钮保持蓝色选中（active），但所有可交互元素一律禁点
  if(!document.getElementById('shareLockStyle')){
    const ls = document.createElement('style');
    ls.id = 'shareLockStyle';
    ls.textContent = 'body.share-ro section.panel button:not(.keep-ro),body.share-ro section.panel a,body.share-ro section.panel input,body.share-ro section.panel select,body.share-ro section.panel .chip,body.share-ro section.panel [onclick],body.share-ro section.panel .subtab{pointer-events:none!important;cursor:default!important}body.share-ro section.panel input,body.share-ro section.panel select{opacity:.7}body.share-ro .filterbar{position:static!important}';
    document.head.appendChild(ls);
  }
  document.body.classList.add('share-ro');
  // 只读模式：隐藏顶部页签 + 日期筛选，底部挂提示条
  document.getElementById('mainTabs').style.display = 'none';
  const db = document.querySelector('.datebar'); if(db) db.style.display = 'none';
  const sb2 = $('shareViewBtn'); if(sb2) sb2.style.display = 'none';
  const sp2 = document.getElementById('sharePngBtn'); if(sp2) sp2.style.display = 'none';
  // fix210：只读版本禁用更新功能——fix201「更新【巡店看板】数据」按钮在 header 上、
  //   不在 section.panel 内（fix141 的 pointer-events 锁罩不住它），必须显式隐藏
  const ub2 = document.getElementById('updateBtn'); if(ub2) ub2.style.display = 'none';
  if(!document.getElementById('shareRoBar')){
    document.body.insertAdjacentHTML('beforeend',
      '<div id="shareRoBar" style="position:fixed;left:0;right:0;bottom:0;background:#1A2A4A;color:#fff;padding:7px 16px;font-size:12px;text-align:center;z-index:99998">📖 只读分享视图（' + (st.t==='unqualifiedDetail'?'巡检问题汇总及整改跟进':st.t) + (st.s&&st.e? ' · ' + st.s + ' ~ ' + st.e : '') + '）</div>');
  }
}

// fix217：solo 分享页数据跟随——每 10 分钟拉 data.json/unqualified_v2.json 比对时间戳，
//   变了整页 reload（恢复 fix209 曾有、fix210 移除的机制）。门户页签开着也跟随原看板数据更新，
//   节奏与主看板 10 分钟刷新一致；直营学习页签（study solo direct）自身已有 5 分钟热替换。
function startSoloDataWatch(){
  if (window.__soloWatchActive) return;
  window.__soloWatchActive = true;
  const urls = [cb(DATA_BASE + '/data.json'), DATA_BASE + '/unqualified_v2.json?v=' + Date.now()];
  const gen = j => String((j && (j.publishedAt || j.generatedAt || j.cachedAt)) || '');
  const snap = async () => {
    const out = {};
    for (const u of urls){
      try{
        const r = await fetch(u, {cache:'no-store'});
        if (r.ok) out[u] = gen(await r.json());
      }catch(e){}
    }
    return out;
  };
  window.__soloBootGens = {};
  snap().then(s => { Object.assign(window.__soloBootGens, s); }).catch(()=>{});
  window.__soloWatchCheck = async () => {
    const boot = window.__soloBootGens || {};
    if (!Object.keys(boot).length) return;
    const cur = await snap();
    for (const u of Object.keys(boot)){
      if (boot[u] && cur[u] && cur[u] !== boot[u]){ location.reload(); return; }
    }
  };
  setInterval(() => { window.__soloWatchCheck(); }, 10*60*1000);
}

// 每 10 分钟刷新：按当前所处模式刷新
// fix210：只读版本禁用就地更新——通用只读(share-ro)/整改追踪(share-rect-solo)/
//   门店排名(share-rank-solo) 三类只读分享视图一律跳过就地重绘；
//   fix217：solo 页改由 startSoloDataWatch 每 10 分钟比对时间戳、变了整页 reload 跟随
setInterval(async ()=>{
  if(document.body.classList.contains('share-ro') ||
     document.body.classList.contains('share-rect-solo') ||
     document.body.classList.contains('share-rank-solo') ||
     document.body.classList.contains('share-cmp-solo')) return;
  if(appData && appData._rawMonths){
    await tryAggregateRange(currentStart, currentEnd);
  } else {
    loadData(false);
  }
}, 10*60*1000);

/* ============================================================================
   v2 新增：组别组织（type: self/regular/video）、高发问题汇总（type: self/regular/video）
   - 组别组织：在四个明细 tab 内各画四张组别大卡（直营组/新店运营组/加盟营运组/新店筹建组），
     数据从对应类型的 regions 按 position 分组聚合
   - 高发问题汇总：按区域分块 + @image#1 那种门店卡片（不合格项数 + Top3 问题 + 查看全部）
     数据从 unqData 按 type 取（self→selfStoreRank / regular→byStore / video→appData.videoInspection.stores）
   ============================================================================ */

const POSITION_LABEL = {self:'门店自检', regular:'常规巡检（QSC）', video:'视频巡检', ai:'AI慧检'};
const POSITION_SCOPE = {self:'scope-zj', regular:'scope-cg', video:'scope-sp'};

// fix262：门店合格率达标线（加盟营运 85 分，培训组/新店运营组 90 分；新店筹建不适用 → null 不标注）
function passLineOf(pos){
  const s = String(pos || '');
  if(s.indexOf('加盟') >= 0) return 80;
  if(s.indexOf('筹建') >= 0) return null;
  return 90;
}
// fix262：卡片数字从小到大滚动的动态效果（只动纯数字/百分比，'-' 等跳过）
function animateCountUp(scopeEl){
  const els = (scopeEl || document).querySelectorAll('.pos-card .pv');
  els.forEach(el => {
    const txt = String(el.textContent || '').trim();
    const m = txt.match(/^(\d+(?:\.\d+)?)(%)?$/);
    if(!m) return;
    const target = parseFloat(m[1]);
    const suffix = m[2] || '';
    if(!isFinite(target) || target <= 0) return;  // 0/'0%' 直接显示，不做动画
    const dec = (m[1].split('.')[1] || '').length;
    const dur = 700, t0 = performance.now();
    el.textContent = (0).toFixed(dec) + suffix;
    function step(t){
      const k = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);  // ease-out cubic
      el.textContent = (target * e).toFixed(dec) + suffix;
      if(k < 1) requestAnimationFrame(step);
      else el.textContent = txt;  // 结束还原原始文本，避免格式漂移
    }
    requestAnimationFrame(step);
  });
}

function renderPositionCards(type, d){
  const containerId = type + 'PositionsCards';
  const el = $(containerId);
  if(!el) return;

  // fix8：完全照搬 V1 做法——按 type 直接读对应 positions 数组的字段
  //   type='regular' → d.positions[i]
  //   type='self'    → d.selfInspection.positions[i]
  //   type='video'   → d.videoInspection.positions[i]
  // 不再用 storePool 实时聚合、不再用 baseline 兜底。门店数等所有字段以 data.json 快照为准，
  // 与 V1 根目录原版完全一致。
  let positions = [];
  if(type === 'self'){
    const si = (d||{}).selfInspection || {};
    positions = si.positions || [];
  } else if(type === 'regular'){
    positions = (d||{}).positions || [];
  } else if(type === 'video'){
    const vi = (d||{}).videoInspection || {};
    positions = vi.positions || [];
  } else if(type === 'ai'){
    const ai = (d||{}).aiInspection || {};
    positions = ai.positions || [];
  }

  if(!positions.length){
    el.innerHTML = '<div class="empty" style="grid-column:1/-1">暂无组别数据</div>';
    return;
  }

  const label = POSITION_LABEL[type] || '';
  const scopeCls = POSITION_SCOPE[type] || '';
  el.innerHTML = positions.map(p=>{
    const sc = p.storeCount || 0;
    const ic = p.inspectedCount || 0;
    // 完成率优先取 data.json 自带的 submitRate，否则按 ic/sc 重算
    const submitRate = (p.submitRate != null) ? p.submitRate : ((sc > 0) ? Math.round(ic / sc * 1000) / 10 : 0);
    const avgScore = p.avgScore || 0;
    const unq = p.unqualifiedItems != null ? p.unqualifiedItems : 0;
    const qRate = p.qualifiedRate != null ? p.qualifiedRate : 0;
    const regionList = p.regions || [];
    const visible = regionList.slice(0, 8);
    const more = regionList.length > 8 ? `<span class="reg-tag">+${regionList.length - 8}</span>` : '';
    // fix42：门店自检·组别大卡——按用户要求显示 6 字段（数据与区域汇总同源）
    if (type === 'self') {
      const completionRate = (p.completionRate != null) ? p.completionRate : 0;
      const reviewRate = (p.reviewRate != null) ? p.reviewRate : 0;
      const qualifiedRate = (p.qualifiedRate != null) ? p.qualifiedRate : 0;
      const avgScoreDisplay = avgScore > 0 ? avgScore : '-';
      const avgScoreCls = avgScore > 0 ? scoreClass(avgScore) : '';
      const rectifyRate = (p.rectifyRate != null) ? p.rectifyRate : 0;
      const rectifyTotal = (p.rectified || 0) + (p.needRectify || 0);
      return `
        <div class="pos-card">
          <div class="pos-title">${html(p.position)}<span class="scope-tag ${scopeCls}">${label}</span></div>
          <div class="pos-subtitle">${label} · 按组别汇总</div>
          <div class="pos-meta">
            <div><span class="pv">${sc}</span><span class="pl">门店数</span></div>
            <div><span class="pv ${avgScoreCls}">${avgScoreDisplay}</span><span class="pl">平均分</span></div>
            <div><span class="pv ${rateClass(completionRate)}">${completionRate}%</span><span class="pl">自检完成率</span></div>
            <div><span class="pv ${rateClass(reviewRate)}">${reviewRate}%</span><span class="pl">点评率</span></div>
            <div><span class="pv ${rateClass(qualifiedRate)}">${(qualifiedRate > 0 || (p.qualified + p.unqualified) > 0) ? qualifiedRate + '%' : '-'}</span><span class="pl">合格率</span></div>
            <div><span class="pv ${rateClass(rectifyRate)}">${rectifyTotal > 0 ? rectifyRate + '%' : '-'}</span><span class="pl">整改率</span></div>
          </div>
          <div class="reg-tags">${visible.map(r=>`<span class="reg-tag">${html(r)}</span>`).join('')}${more}</div>
        </div>
      `;
    }
    return `
      <div class="pos-card">
        <div class="pos-title">${html(p.position)}<span class="scope-tag ${scopeCls}">${label}</span></div>
        <div class="pos-subtitle">${label} · 按组别汇总</div>
        <div class="pos-meta">
          <div><span class="pv">${sc}</span><span class="pl">门店数</span></div>
          <div><span class="pv">${ic}</span><span class="pl">已巡检</span></div>
          <div><span class="pv">${submitRate}%</span><span class="pl">完成率</span></div>
          <div><span class="pv">${avgScore || '-'}</span><span class="pl">平均分</span></div>
          <div><span class="pv">${unq}</span><span class="pl">不合格项</span></div>
          <div><span class="pv">${qRate}%</span><span class="pl" title="${type === 'regular' ? '合格店数 ÷ 已巡检店数（按门店分数达标）' : ''}">${type === 'regular' ? '门店合格率' : '合格率'}${type === 'regular' && passLineOf(p.position) != null ? `<span class="pass-line-tag" title="单店达标 ${passLineOf(p.position)} 分">≥${passLineOf(p.position)}分</span>` : ''}</span></div>
          ${type === 'regular' ? (() => {
            // fix263：整改率=按组别下属区域汇总（positions 层无整改字段，区域层有）
            const rs = (d.regions || []).filter(rr => rr.position === p.position);
            const yzg = rs.reduce((a, rr) => a + (rr.rectified || 0), 0);
            const tot = yzg + rs.reduce((a, rr) => a + (rr.needRectify || 0), 0);
            const rr2 = tot > 0 ? Math.round(yzg / tot * 1000) / 10 : 0;
            return `<div><span class="pv ${tot > 0 ? rateClass(rr2) : ''}">${tot > 0 ? rr2 + '%' : '-'}</span><span class="pl" title="已整改 ÷ 应整改（整改单累计口径）">整改率</span></div>`;
          })() : ''}
          ${type === 'regular' ? (() => {
            // fix294：卡片小数据——整改闭环率 + 待审核/待整改条数（区域汇总口径）
            const rs = (d.regions || []).filter(rr => rr.position === p.position);
            const yzg = rs.reduce((a, rr) => a + (rr.rectified || 0), 0);
            const undone = rs.reduce((a, rr) => a + (rr.needRectify || 0), 0);
            const dsh = rs.reduce((a, rr) => a + (rr.pendingAudit || 0), 0);
            const dzg = Math.max(0, undone - dsh);
            const tot = yzg + undone;
            const rate = tot > 0 ? Math.round(yzg / tot * 1000) / 10 : null;
            return `<div class="pos-closure" style="grid-column:1/-1;font-size:12px;color:#5f6b7a;padding:0 2px 2px">整改闭环率 <b style="color:${rate == null ? '#5f6b7a' : (rate >= 90 ? '#1a7f37' : rate >= 60 ? '#B26A00' : '#c0392b')}">${rate == null ? '-' : rate + '%'}</b><span style="margin-left:10px">待审核 ${dsh} 条 · 待整改 ${dzg} 条</span></div>`;
          })() : ''}
          <div><span class="pv">${regionList.length}</span><span class="pl">区域数</span></div>
        </div>
        <div class="reg-tags">${visible.map(r=>`<span class="reg-tag">${html(r)}</span>`).join('')}${more}</div>
      </div>
    `;
  }).join('');
  animateCountUp(el);
}

// 高发问题汇总：严格按 V1 不合格明细「按门店分类」卡片样式渲染，三类型自适应数据源
//   type='self'    → unqData.selfStoreRank                          (简化卡片)
//   type='regular' → unqData.byStore                                (含 Top3 问题明细)
//   type='video'   → appData.videoInspection.stores                 (简化卡片)
function renderTypeProblems(type){
  const containerId = type + 'ProblemsCards';
  const el = $(containerId);
  if(!el) return;
  if(!unqData){
    el.innerHTML = '<div class="empty">不合格数据加载中…</div>';
    return;
  }

  // === 数据源按类型 ===
  let stores = [];
  let planTypeForLink = 'CG';
  if(type === 'self'){
    stores = unqData.selfStoreRank || [];
    planTypeForLink = 'ZJ';
  } else if(type === 'regular'){
    stores = unqData.byStore || [];
    planTypeForLink = 'CG';
  } else if(type === 'video'){
    stores = ((appData||{}).videoInspection && (appData.videoInspection).stores || []).map(v=>({
      store: v.storeName, region: v.region, position: v.position,
      avgScore: v.score, reportCount: v.reportCount,
      reportId: v.reportId, signId: v.signId, unqualifiedItems: v.unqualifiedItems,
    }));
    planTypeForLink = 'SP';
  }

  // === 搜索（店名 / 区域） ===
  const searchEl = $(type + 'ProblemsSearch');
  const search = searchEl ? (searchEl.value || '').trim().toLowerCase() : '';
  const filtered = stores.filter(s=>
    (s.store||'').toLowerCase().includes(search) ||
    (s.region||'').toLowerCase().includes(search)
  );

  // === 渲染：常规巡检（CG）走 V1 标准 Top3 卡片，其他走简化卡片 ===
  const rows = filtered;
  let cardsHtml;
  if(type === 'regular'){
    cardsHtml = rows.map(s=>`
      <div class="unq-card">
        <div class="unq-card-head">
          <div>
            <div class="unq-card-title">${html(s.store)}</div>
            <div class="unq-card-meta">${html(s.region)} · ${html(s.position)}</div>
          </div>
          <span class="unq-card-badge">不合格 ${s.unqCount || 0} 项</span>
        </div>
        <div class="unq-card-stats">
          <span>涉及问题项 <b>${s.itemCount || 0}</b></span>
          <span>${(s.topItems||[]).length ? `高发问题 Top${Math.min(s.topItems.length,3)}` : '无高发问题'}</span>
        </div>
        <div class="unq-card-items">
          ${(s.topItems||[]).slice(0,3).map(t=>unqItemRow(t)).join('')}
        </div>
      </div>
    `).join('') || '<div class="empty">无数据</div>';
  } else {
    // 自检 / 视频巡检：V1 简化卡片样式（无 Top3 问题明细）
    cardsHtml = rows.map(s=>`
      <div class="unq-card">
        <div class="unq-card-head">
          <div>
            <div class="unq-card-title">${html(s.store)}</div>
            <div class="unq-card-meta">${html(s.region)} · ${html(s.position)}</div>
          </div>
          <span class="unq-card-badge">${s.avgScore != null ? s.avgScore + ' 分' : '无分'}</span>
        </div>
        <div class="unq-card-stats">
          <span>报告数 <b>${s.reportCount != null ? s.reportCount : '-'}</b></span>
          ${s.unqualifiedItems != null ? `<span>不合格 <b>${s.unqualifiedItems}</b></span>` : ''}
          ${s.lastDate ? `<span>最近 <b>${html(s.lastDate)}</b></span>` : ''}
        </div>
        <div class="unq-card-actions">
          ${type === 'video' ? (s.reportId ? reportLink(s, '查看报告', 'SP') : '<span style="color:#999">暂无视频报告编号</span>') : reportLink(s, '查看报告', s.planType || planTypeForLink)}
        </div>
      </div>
    `).join('') || '<div class="empty">无数据</div>';
  }

  el.innerHTML = cardsHtml;
  refreshUnqPhotos(el);
}

/* fix153：报表输出（隐藏模块）——仅 URL 带 ?key=888 时动态加载 export.js，
   普通访问/分享链接不加载该文件，页面无任何痕迹 */
(function(){
  try{
    if(new URLSearchParams(location.search).get('key') === '888'){
      const s = document.createElement('script');
      s.src = 'export.js?v=20261221fix279';
      document.head.appendChild(s);
    }
  }catch(e){ console.warn('export load skipped', e); }
})();

/* ---------- 分享PNG图片：渲染当前页面/弹窗为图片，复制到剪贴板直接粘贴发送 ---------- */
window._loadHtml2canvas = function () {
  if (window.html2canvas) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js";
    s.onload = res; s.onerror = () => rej(new Error("html2canvas 加载失败"));
    document.head.appendChild(s);
  });
};
window.sharePng = async function (mode) {
  const escHtml = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const showTip = (html, sticky) => {
    let ov = document.getElementById("pngShareTip");
    if (!ov) { ov = document.createElement("div"); ov.id = "pngShareTip"; ov.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:100000;display:flex;align-items:center;justify-content:center;padding:24px"; document.body.appendChild(ov); }
    ov.onclick = e => { if (e.target === ov && !sticky) ov.remove(); };
    ov.innerHTML = `<div style="background:#fff;border-radius:12px;max-width:640px;width:100%;padding:18px 20px;max-height:90vh;overflow:auto" onclick="event.stopPropagation()">${html}</div>`;
    return ov;
  };
  showTip('<div style="font-size:14px;color:#1A2A4A">⏳ 正在生成图片，请稍候…</div>');
  try {
    await window._loadHtml2canvas();
    // 弹窗级：优先当前显示的报告详情/门店清单弹窗，「查看更多」覆盖层也支持
    let modal = null;
    ["reportDetailModal", "regionModal"].forEach(id => {
      const m = document.getElementById(id);
      if (m && m.classList && m.classList.contains("active")) modal = m;
    });
    if (!modal) { const u = document.getElementById("unq2DetailOverlay"); if (u) modal = u; }
    const isModal = mode === "modal" && modal;
    let target = isModal ? modal : document.body;
    let restoreBox = null;
    /* fix165：长图模式（参照学习看板）——解除弹窗限高与滚动、遮罩改 static（html2canvas 对 fixed 祖先按视口裁剪），
       整份内容（含滚动区外的照片）全部渲染进一张长图 */
    if (isModal && window._pngLongMode) {
      const box = modal.querySelector(".modal-box") || modal.querySelector("div[style*='background: #fff'], div[style*='background:#fff']") || modal;
      target = box;
      /* 关键：真正限高滚动的是 .modal-body（max-height:calc(92vh-70px)），必须连同外层盒子一起展开，
         否则长图只截到视口高度就断了（fix166） */
      const inner = box.querySelector(".modal-body");
      const saved = [];
      [box, inner].forEach(el => {
        if (!el) return;
        saved.push([el, el.style.maxHeight, el.style.overflow, el.style.height]);
        el.style.maxHeight = "none"; el.style.overflow = "visible"; el.style.height = "auto";
      });
      const oldPos = modal.style.position, oldPad = modal.style.padding, oldOv2 = modal.style.overflow;
      modal.style.position = "static"; modal.style.padding = "0"; modal.style.overflow = "visible";
      restoreBox = () => { saved.forEach(([el, a, b, c]) => { el.style.maxHeight = a; el.style.overflow = b; el.style.height = c; }); modal.style.position = oldPos; modal.style.padding = oldPad; modal.style.overflow = oldOv2; };
      /* 照片补挂 crossorigin，尽量让 html2canvas 能把 OSS 图画进画布 */
      box.querySelectorAll("img").forEach(im => { try { im.crossOrigin = "anonymous"; } catch(e){} });
    }
    /* fix261：照片用 loading=lazy + 跨域 OSS，html2canvas 克隆文档时重新加载跨域图常失败 →
       长图里照片位置留白。截图前把每张 img 用 fetch 转成 dataURL(内联) 再替换 src，
       彻底绕开跨域/懒加载，确保照片进画布。OSS 已返回 CORS:*，fetch 可行。 */
    const _imgs = Array.from(target.querySelectorAll("img"));
    await Promise.all(_imgs.map(async im => {
      const src = im.getAttribute("src") || "";
      if (!src || src.startsWith("data:")) return;
      try {
        // 加随机 query 绕过浏览器里已缓存的非 CORS 版本（否则命中旧缓存被 CORS 拒）
        const bust = src + (src.includes("?") ? "&" : "?") + "_cb=" + Date.now();
        const resp = await fetch(bust, { mode: "cors", cache: "no-store" });
        if (!resp.ok) return;
        const blob = await resp.blob();
        const dataUrl = await new Promise((res, rej) => {
          const fr = new FileReader();
          fr.onload = () => res(fr.result);
          fr.onerror = rej;
          fr.readAsDataURL(blob);
        });
        im.src = dataUrl;
        try { im.removeAttribute("crossorigin"); } catch (e) {}
        try { im.loading = "eager"; } catch (e) {}
      } catch (e) { /* 单张失败不影响其它，保留原 src */ }
    }));
    const tabEl = document.querySelector("#mainTabs .tab.active");
    const title = isModal ? ((modal.querySelector(".modal-header h2, .modal-header h3, h2, h3") || {}).textContent || "巡检报告明细") : ((tabEl && tabEl.textContent.trim()) || "慧运营巡店看板");
    let canvas;
    try {
      canvas = await html2canvas(target, {
        useCORS: true, backgroundColor: "#f2f4f8", scale: 2, logging: false,
        width: target.scrollWidth || undefined, height: target.scrollHeight || undefined,
        windowWidth: target.scrollWidth || undefined, windowHeight: target.scrollHeight || undefined,
        scrollX: 0, scrollY: 0,
        ignoreElements: el => ["shareOverlay", "pngShareTip", "shareRoBar"].includes(el.id) || (el.classList && el.classList.contains("no-png-btn"))
      });
    } finally { if (restoreBox) restoreBox(); }
    const blob = await new Promise(r => canvas.toBlob(r, "image/png"));
    let copied = false;
    try { await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]); copied = true; } catch (e) {}
    const dataUrl = canvas.toDataURL("image/png");
    const fname = title.replace(/[\\/:*?"<>|]/g, "").trim() + ".png";
    if (copied) {
      showTip(`<div style="font-size:15px;font-weight:700;color:#1A2A4A;margin-bottom:6px">✅ 图片已复制</div>
        <div style="font-size:12px;color:#7a8399;margin-bottom:10px">直接到微信/企微聊天窗口 <b>Ctrl+V 粘贴</b>即可发送，无需保存文件。</div>
        <img src="${dataUrl}" style="width:100%;border:1px solid #e3e6ee;border-radius:8px">
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px">
          <a download="${fname}" href="${dataUrl}" style="background:#f0f2f7;color:#1A2A4A;border-radius:8px;padding:8px 18px;cursor:pointer;font-size:13px;text-decoration:none">下载文件</a>
          <button onclick="document.getElementById('pngShareTip').remove()" style="background:#2f6fed;color:#fff;border:none;border-radius:8px;padding:8px 18px;cursor:pointer;font-size:13px">完成</button>
        </div>`, true);
    } else {
      showTip(`<div style="font-size:15px;font-weight:700;color:#1A2A4A;margin-bottom:6px">🖼 图片已生成</div>
        <div style="font-size:12px;color:#7a8399;margin-bottom:10px">浏览器未授权剪贴板，可「下载文件」（文件名：${escHtml(fname)}）后直接发送，或在图片上右键复制。</div>
        <img src="${dataUrl}" style="width:100%;border:1px solid #e3e6ee;border-radius:8px">
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px">
          <a download="${fname}" href="${dataUrl}" style="background:#2f6fed;color:#fff;border-radius:8px;padding:8px 18px;cursor:pointer;font-size:13px;text-decoration:none">下载文件</a>
          <button onclick="document.getElementById('pngShareTip').remove()" style="background:#f0f2f7;color:#1A2A4A;border:none;border-radius:8px;padding:8px 18px;cursor:pointer;font-size:13px">关闭</button>
        </div>`, true);
    }
  } catch (e) {
    showTip(`<div style="font-size:15px;font-weight:700;color:#e64340;margin-bottom:6px">生成失败</div><div style="font-size:12px;color:#7a8399">${escHtml(String(e && e.message || e))}<br>可改用「🔗 分享本视图」按钮发链接。</div>
      <div style="display:flex;justify-content:flex-end;margin-top:10px"><button onclick="document.getElementById('pngShareTip').remove()" style="background:#f0f2f7;color:#1A2A4A;border:none;border-radius:8px;padding:8px 18px;cursor:pointer;font-size:13px">关闭</button></div>`, true);
  }
};
/* fix164：弹窗长图模式入口 —— 报告详情等弹窗整份内容渲染成一张长图（含滚动区外的照片） */
window.sharePngModal = async function () {
  window._pngLongMode = true;
  try { await window.sharePng("modal"); }
  finally { window._pngLongMode = false; }
};
