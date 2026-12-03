/* 慧运营员工列表纯API探针：登录→分页拉 pageList-new→筛门店名含「君超」 */
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');

const OUT = 'E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard/_hyy_api_out.txt';
const log = (m) => fs.appendFileSync(OUT, m + '\n');
fs.writeFileSync(OUT, '');

function md5(s) { return crypto.createHash('md5').update(s).digest('hex'); }
function post(host, url, body, token) {
  return new Promise((resolve, reject) => {
    const t = Date.now().toString();
    const nonce = crypto.randomBytes(8).toString('hex');
    const sign = crypto.createHash('sha256').update(nonce + t + 'hyy&&123456').digest('hex');
    const payload = JSON.stringify(Object.assign({
      sign, nonce, timestamp: Number(t), phoneModel: 'Mozilla/5.0', platform: 'browser',
      clientVersion: '4.0.0', loginType: 'W', ent: 'cjss',
    }, body || {}));
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0',
      'Accept': 'application/json, text/plain, */*',
      'Content-Type': 'application/json',
      'ent': 'cjss',
      'Origin': 'https://zhyy.ruipos.com',
      'Referer': 'https://zhyy.ruipos.com/',
    };
    if (token) headers.token = token;
    const req = https.request({ host, path: url, method: 'POST', headers, timeout: 30000 }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => resolve(buf));
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.write(payload);
    req.end();
  });
}

(async () => {
  // ① 登录（主/灰度双主机探测）
  let data = null, host = null;
  for (const h of ['zhyyapp.ruipos.com', 'zhyyapp-en.ruipos.com', 'hyygrayapi.ruipos.com']) {
    try {
      const raw = await post(h, '/auth/login?version=1', { username: '888', password: md5('Aa123456') });
      const j = JSON.parse(raw);
      if ((j.code === 200 || j.status === 0) && j.data && j.data.token) { data = j.data; host = h; break; }
      log('[login-fail] ' + h + ' ' + raw.slice(0, 200));
    } catch (e) { log('[login-err] ' + h + ' ' + e.message); }
  }
  if (!data) { log('[fatal] login failed'); return; }
  log('[login-ok] host=' + host + ' isGrey=' + data.isGrey + ' token=' + data.token.slice(0, 12) + '...');
  const apiHost = data.isGrey ? 'hyygrayapi.ruipos.com' : host;

  // ② 分页拉员工（pageSize 500）
  const all = [];
  for (let p = 1; p <= 10; p++) {
    const raw = await post(apiHost, '/masterData/web/md/emp/pageList-new?version=1', { pageNumber: p, pageSize: 500, isDing: '' }, data.token);
    let j;
    try { j = JSON.parse(raw); } catch (e) { log('[parse-err] p' + p + ' ' + raw.slice(0, 150)); break; }
    const rows = (j.data && j.data.data) || [];
    all.push(...rows);
    log('[page] ' + p + ' rows=' + rows.length + ' total=' + (j.data && j.data.totalRow) + ' totalPage=' + (j.data && j.data.totalPage));
    if (!rows.length || (j.data && p >= j.data.totalPage)) break;
  }
  log('[total-fetched] ' + all.length);

  // ③ 筛门店名含「君超」
  const stores = {};
  all.forEach(r => { const s = r.fullName || r.organizeName || ''; (stores[s] = stores[s] || []).push(r); });
  const hitNames = Object.keys(stores).filter(s => /君超|苍井食堂/.test(s));
  log('[hit-stores] ' + JSON.stringify(hitNames));
  hitNames.forEach(s => {
    log('=== ' + s + ' (' + stores[s].length + '人) ===');
    stores[s].forEach(r => log([r.employeeName, r.employeeCode, r.workStatus, r.roleName, r.sex, r.phone, r.entryDate, r.organizeName].join(' | ')));
  });

  // ④ 也打印含「苍井食堂」的门店名（防门店名不同）
  const cjNames = Object.keys(stores).filter(s => /苍井/.test(s) && !/君超/.test(s)).slice(0, 30);
  log('[cj-stores-sample] ' + JSON.stringify(cjNames));
  // ⑤ 全量门店名分布（叶子=fullName 非空的）
  const leafStores = {};
  all.forEach(r => { const s = r.fullName; if (s) leafStores[s] = (leafStores[s] || 0) + 1; });
  log('[leaf-store-count] ' + Object.keys(leafStores).length);
  Object.keys(leafStores).forEach(s => log('  ' + s + ' x' + leafStores[s]));
  log('[done]');
})().catch(e => { log('[fatal] ' + e.message); });
