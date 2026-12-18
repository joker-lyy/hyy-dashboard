const { chromium } = require('playwright-core');
const fs = require('fs');
(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const out = [];
  await page.goto('http://localhost:8807/v2/portal.html', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  out.push('tabs: ' + (await page.locator('#portalNav button[data-p]').allTextContents()).join(' | '));
  // default pane rank iframe loaded
  out.push('rank iframe loaded: ' + await page.evaluate(() => !!document.querySelector('#pane-rank iframe').getAttribute('src')));
  // click studyfull
  await page.click('button[data-p="studyfull"]');
  await page.waitForTimeout(6000);
  const st = await page.evaluate(() => {
    const p = document.getElementById('pane-studyfull');
    const f = p.querySelector('iframe');
    return { on: p.classList.contains('on'), src: f.getAttribute('src') || '', hash: location.hash };
  });
  out.push('studyfull pane on: ' + st.on + ' src: ' + st.src.slice(0, 70) + ' hash: ' + st.hash);
  // verify iframe actually rendered study site content
  const frame = page.frames().find(f => f.url().includes('study-dashboard'));
  if (frame) {
    try {
      await frame.waitForSelector('body', { timeout: 10000 });
      const txt = await frame.evaluate(() => document.body.innerText.slice(0, 120));
      out.push('study iframe body head: ' + txt.replace(/\n/g, ' / '));
    } catch (e) { out.push('study frame read err: ' + e.message); }
  } else out.push('no study frame found');
  fs.writeFileSync('E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard/_portal_out.txt', out.join('\n'));
  await browser.close();
})().catch(e => { fs.writeFileSync('E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard/_portal_out.txt', 'ERR ' + e.message); process.exit(1); });
