// 產生七種身分的圖文選單圖片（richmenu/<身分>.png）。需要 Playwright（開發機執行一次即可）。
// 用法：node scripts/build-richmenu-images.js
const path = require('path');
const { chromium } = require('playwright');
const { MENUS } = require('../public/shared/menus');
const layout = require('./richmenu-layout');
const { ROLE_NAMES } = require('../src/util');

(async () => {
  const browser = await chromium.launch();
  for (const [role, buttons] of Object.entries(MENUS)) {
    const L = layout(buttons.length);
    const page = await browser.newPage({ viewport: { width: L.width, height: L.height } });
    const cells = buttons.map((b, i) => {
      const c = L.cells[i];
      return `<div class="cell ${b.primary ? 'pri' : ''}" style="left:${c.x}px;top:${c.y}px;width:${c.width}px;height:${c.height}px">
        <div class="ic">${b.icon}</div><div class="lb">${b.label}</div></div>`;
    }).join('');
    await page.setContent(`<html><head><style>
      body{margin:0;width:${L.width}px;height:${L.height}px;position:relative;background:#f1f3f5;
        font-family:"Noto Sans CJK TC","WenQuanYi Zen Hei","PingFang TC",sans-serif}
      .cell{position:absolute;box-sizing:border-box;border:6px solid #f1f3f5;background:#fff;border-radius:36px;
        display:flex;flex-direction:column;align-items:center;justify-content:center;color:#222}
      .cell.pri{background:#06C755;color:#fff}
      .ic{font-size:230px;line-height:1.1;font-family:"Noto Color Emoji",sans-serif}
      .lb{font-size:120px;font-weight:700;margin-top:24px;letter-spacing:4px}
      .tag{position:absolute;right:30px;bottom:14px;font-size:44px;color:#999}
    </style></head><body>${cells}<div class="tag">${ROLE_NAMES[role]}</div></body></html>`);
    await page.screenshot({ path: path.join(__dirname, '..', 'richmenu', `${role}.png`) });
    await page.close();
    console.log('✔', role);
  }
  await browser.close();
})();
