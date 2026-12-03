/* 慧运营员工接口探针：登录后台 → 找员工菜单 → 抓 /web/ 请求与响应 */
const path = require('path');
const fs = require('fs');
const { chromium } = require('E:/Rain/WB/WorkBuddy/加盟部/junchao_pos_report/node_modules/playwright');

const exeCandidates = [
  process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ms-playwright', 'chromium-1228', 'chrome-win64', 'chrome.exe') : null,
].filter(Boolean);
const EXE = exeCandidates.find((p) => fs.existsSync(p));

(async () => {
  const OUT = path.join(__dirname, '_hyy_probe_out.txt');
  const log = (m) => { fs.appendFileSync(OUT, m + '\n'); };
  fs.writeFileSync(OUT, '');

  const browser = await chromium.launch({ headless: true, executablePath: EXE || undefined });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 } });
  const page = await ctx.newPage();

  // 抓所有 /web/ 与 /auth/ 请求
  const reqLog = [];
  page.on('request', (r) => {
    const u = r.url();
    if (u.includes('/web/') || u.includes('/auth/') || u.includes('/emp') || u.includes('/staff') || u.includes('/user')) {
      reqLog.push({ url: u, method: r.method(), body: (r.postData() || '').slice(0, 300) });
    }
  });
  const respBodies = [];
  page.on('response', async (r) => {
    const u = r.url();
    if (u.includes('/web/') && (u.includes('emp') || u.includes('staff') || u.includes('user') || u.includes('person'))) {
      try { const t = await r.text(); respBodies.push({ url: u, head: t.slice(0, 600) }); } catch (_) {}
    }
  });

  await page.goto('https://zhyy.ruipos.com', { waitUntil: 'load', timeout: 60000 });
  await page.waitForTimeout(4000);

  // 登录
  const setv = (i, v) => {
    const el = page.locator('input').nth(i);
    return el.evaluate((e, val) => {
      const d = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
      d.set.call(e, val);
      e.dispatchEvent(new Event('input', { bubbles: true }));
      e.dispatchEvent(new Event('change', { bubbles: true }));
    }, v);
  };
  await setv(0, 'cjss');
  await setv(1, '888');
  await setv(2, 'Aa123456');
  await page.locator('button', { hasText: '登' }).first().click();
  await page.waitForTimeout(8000);
  log('[after-login] url=' + page.url());

  // 展开侧边菜单找「员工」
  const menuTexts = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.el-menu-item, .el-submenu__title, [class*=menu]')).map(e => e.innerText.trim()).filter(t => t && t.length < 20)
  );
  log('[menus] ' + JSON.stringify(menuTexts.slice(0, 60)));

  // 点击包含「员工」的菜单（先展开父级）
  const empMenu = page.locator('text=员工').first();
  if (await empMenu.count()) {
    try {
      await empMenu.click({ timeout: 5000 });
      await page.waitForTimeout(6000);
      log('[clicked] 员工菜单, url=' + page.url());
    } catch (e) { log('[menu-click-err] ' + e.message); }
  } else {
    log('[no-emp-menu]');
  }

  // 兜底：把所有含「员工」文字的元素逐个点一遍
  const cands = await page.evaluate(() =>
    Array.from(document.querySelectorAll('*')).filter(e => e.children.length === 0 && e.innerText && e.innerText.trim() === '员工').length
  );
  log('[emp-leaf-count] ' + cands);

  log('--- REQUESTS (' + reqLog.length + ') ---');
  reqLog.forEach(r => log(r.method + ' ' + r.url + ' body=' + r.body));
  log('--- RESP BODIES (' + respBodies.length + ') ---');
  respBodies.forEach(r => log(r.url + '\n  ' + r.head.replace(/\n/g, ' ')));

  await page.screenshot({ path: path.join(__dirname, '_hyy_after.png') });
  await browser.close();
  log('[done]');
})().catch(e => { require('fs').appendFileSync(__dirname + '/_hyy_probe_out.txt', '[fatal] ' + e.message + '\n'); process.exit(1); });
