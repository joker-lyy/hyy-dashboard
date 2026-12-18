const { chromium } = require('playwright-core');
const fs = require('fs');
(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const out = [];
  await page.goto('http://localhost:8807/v2/portal.html', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  out.push('tabs: ' + (await page.locator('#portalNav button[data-p]').allTextContents()).join(' | '));
  const f1 = await page.evaluate(() => document.querySelector('#pane-xundian iframe').getAttribute('src'));
  out.push('xundian iframe src: ' + f1);
  await page.click('button[data-p="xuexi"]');
  await page.waitForTimeout(6000);
  const st = await page.evaluate(() => ({
    on: document.getElementById('pane-xuexi').classList.contains('on'),
    off: !document.getElementById('pane-xundian').classList.contains('on'),
    src: document.querySelector('#pane-xuexi iframe').getAttribute('src'),
    hash: location.hash
  }));
  out.push('xuexi on=' + st.on + ' xundian hidden=' + st.off + ' hash=' + st.hash);
  const frame = page.frames().find(f => f.url().includes('study-dashboard'));
  if (frame) {
    const txt = await frame.evaluate(() => document.body.innerText.slice(0, 80));
    out.push('study body: ' + txt.replace(/\n/g, ' / '));
  } else out.push('NO study frame');
  fs.writeFileSync('E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard/_portal_out.txt', out.join('\n'));
  await browser.close();
})().catch(e => { fs.writeFileSync('E:/Rain/WB/WorkBuddy/工具制作/hyy-dashboard/_portal_out.txt', 'ERR ' + e.message); });
