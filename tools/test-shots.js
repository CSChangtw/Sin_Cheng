// 產生測試環境建置與驗收手冊的示意圖與截圖：node tools/test-shots.js（需 Playwright）
// 示意畫面：tools/test-mock.html（樣式沿用 manual-mock.html）。
// 系統畫面取自本機開發模式的伺服器（APP=http://localhost:8097，示意資料），保留上方模擬身分列。
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'assets/shots');
const APP = process.env.APP || 'http://localhost:8097';

const webp = (name) => {
  const png = `${out}/${name}.png`;
  execFileSync('python3', ['-c', `from PIL import Image;im=Image.open('${png}');im.save('${out}/${name}.webp',quality=82,method=6)`]);
  fs.unlinkSync(png);
};

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2 });
  const css = fs.readFileSync(path.join(root, 'tools/manual-mock.html'), 'utf8').match(/<style>[\s\S]*?<\/style>/)[0];
  const body = fs.readFileSync(path.join(root, 'tools/test-mock.html'), 'utf8');
  await p.setContent(`<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8">${css}</head><body>${body}</body></html>`);
  await p.waitForTimeout(600);
  const map = { 'd-stages': 'tm-stages', 'd-envs': 'tm-envs', 'm-shell-dev': 'tm-shell-dev', 'm-preview': 'tm-preview',
    'm-newproject': 'tm-newproject', 'm-shell-sched': 'tm-shell-sched' };
  for (const [id, name] of Object.entries(map)) {
    await p.locator('#' + id).screenshot({ path: `${out}/${name}.png` });
    webp(name);
  }

  // 開發模式實際畫面：手機尺寸、保留模擬身分列
  const c = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, timezoneId: 'Asia/Taipei' });
  await c.route(/line-scdn/, (r) => r.abort());
  await c.addInitScript(() => localStorage.setItem('devUser', 'Q001'));
  const q = await c.newPage();
  await q.goto(APP + '/app/'); await q.waitForSelector('.devbar select'); await q.waitForTimeout(600);
  await q.screenshot({ path: `${out}/tm-devbar.png` }); webp('tm-devbar');

  // 後台（電腦尺寸，品管主管）
  const c2 = await b.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, timezoneId: 'Asia/Taipei' });
  await c2.route(/line-scdn/, (r) => r.abort());
  const a = await c2.newPage();
  await a.goto(APP + '/app/admin?dev=M001'); await a.waitForTimeout(1500);
  await a.screenshot({ path: `${out}/tm-admin-dev.png`, clip: { x: 0, y: 0, width: 1280, height: 300 } }); webp('tm-admin-dev');
  await b.close();
})();
