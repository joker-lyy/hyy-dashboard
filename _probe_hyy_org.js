/* 查慧运营组织树，找「君超」节点及其门店ID */
const https = require('https');
const crypto = require('crypto');
const fs = require('fs');

const OUT = 'E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard/_hyy_org_out.txt';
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
      'Content-Type': 'application/json', 'ent': 'cjss',
      'Origin': 'https://zhyy.ruipos.com', 'Referer': 'https://zhyy.ruipos.com/',
    };
    if (token) headers.token = token;
    const req = https.request({ host, path: url, method: 'POST', headers, timeout: 30000 }, (res) => {
      let buf = ''; res.on('data', (c) => { buf += c; }); res.on('end', () => resolve(buf));
    });
    req.on('error', reject); req.on('timeout', () => req.destroy(new Error('timeout')));
    req.write(payload); req.end();
  });
}

(async () => {
  const raw = await post('zhyyapp.ruipos.com', '/auth/login?version=1', { username: '888', password: md5('Aa123456') });
  const j = JSON.parse(raw);
  const token = j.data.token;
  const apiHost = j.data.isGrey ? 'hyygrayapi.ruipos.com' : 'zhyyapp.ruipos.com';
  log('[login-ok] host=' + apiHost);

  const raw2 = await post(apiHost, '/web/md/organize/webOrgTree?version=1', {}, token);
  let j2;
  try { j2 = JSON.parse(raw2); } catch (e) { log('[parse-err] ' + raw2.slice(0, 300)); return; }
  const nodes = [];
  (function walk(list) {
    (list || []).forEach(n => {
      nodes.push(n);
      walk(n.children || n.childList || n.childrenList);
    });
  })(j2.data || []);
  log('[nodes] ' + nodes.length);
  const hits = nodes.filter(n => /君超/.test(JSON.stringify(n)));
  log('[junChao-hits] ' + hits.length);
  hits.forEach(n => log('  ' + JSON.stringify(n).slice(0, 400)));
  if (!hits.length) {
    // 打印「苍井」相关的顶层节点结构
    const cj = nodes.filter(n => /苍井|食堂/.test((n.organizeName || n.name || '')));
    log('[cj-nodes] ' + cj.length);
    cj.slice(0, 20).forEach(n => log('  ' + JSON.stringify({ id: n.id || n.organizeId, name: n.organizeName || n.name, type: n.type, pid: n.parentId || n.parentOrganizeId })));
    // 打印全部叶子名样本
    log('[sample-leaf] ' + JSON.stringify(nodes.slice(-20).map(n => n.organizeName || n.name)));
  }
  log('[done]');
})().catch(e => { log('[fatal] ' + e.message); });
