// 產生部署安裝手冊的解說圖與螢幕截圖：node tools/manual-shots.js（需 Playwright）
// 系統畫面取自本機開發模式的伺服器（APP=http://localhost:8095，示意資料）。輸出 assets/shots/m-*.webp
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'assets/shots');
const APP = process.env.APP || 'http://localhost:8095';
const IMG = process.env.IMG || path.join(root, 'tools/sample.jpg');

(async () => {
  const b = await chromium.launch();
  // 1. 示意畫面與圖表
  const p = await b.newPage({ viewport: { width: 1400, height: 1000 }, deviceScaleFactor: 2 });
  await p.goto('file://' + path.join(root, 'tools/manual-mock.html'));
  await p.waitForTimeout(800);
  for (const id of ['d-deploy-flow', 'd-deploy-arch', 'm-console', 'm-shell-run', 'm-shell-done', 'm-shell-keys',
    'm-line-webhook', 'm-line-liff', 'm-oa-response', 'm-chat-bind', 'm-chat-group']) {
    await p.locator('#' + id).screenshot({ path: `${out}/${id.replace(/^m-|^d-/, (x) => x === 'd-' ? 'md-' : 'mm-')}.png` });
  }
  // 2. 七種身分圖文選單拼圖
  const menus = ['qc', 'driver', 'mixer', 'dispatch', 'sales', 'qc_manager', 'executive'];
  const names = ['品管人員', '司機、現場人員', '拌合人員', '調度', '業務、客服', '品管主管', '高層主管'];
  const uri = (f) => 'data:image/png;base64,' + fs.readFileSync(path.join(root, 'system/richmenu', f + '.png')).toString('base64');
  await p.setContent(`<body style="margin:0;background:#fff;font-family:'Noto Sans CJK TC',sans-serif">
   <div id="g" style="display:grid;grid-template-columns:repeat(4,1fr);gap:18px;padding:20px;width:1300px">
   ${menus.map((m, i) => `<figure style="margin:0"><img src="${uri(m)}" style="width:100%;border-radius:8px;border:1px solid #ddd"><figcaption style="text-align:center;font-size:15px;margin-top:6px">${names[i]}</figcaption></figure>`).join('')}
   </div></body>`);
  await p.locator('#g').screenshot({ path: `${out}/mm-richmenus.png` });

  // 3. 系統實際畫面（開發模式，隱藏模擬身分列）
  const ctx = async (user, w, h, dsf = 2) => {
    const c = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
    await c.route(/line-scdn/, (r) => r.abort());
    await c.addInitScript((u) => localStorage.setItem('devUser', u), user);
    const pg = await c.newPage();
    pg.on('dialog', (d) => d.accept(d.defaultValue()));
    pg.on('load', () => pg.addStyleTag({ content: '.devbar{display:none!important}' }).catch(() => {}));
    return pg;
  };
  const shipNo = (n) => `S-${new Date().toLocaleDateString('en-CA').slice(5).replace('-', '')}-0${n}`;

  let q = await ctx('Q001', 390, 844);
  await q.goto(APP + '/app/inspection'); await q.waitForSelector('select[name=ship_no]');
  await q.selectOption('select[name=ship_no]', shipNo(150)); await q.selectOption('select[name=truck_no]', 'KLA-1234'); await q.waitForTimeout(400);
  await q.fill('input[name=slump_actual]', '21'); await q.fill('input[name=temp_c]', '28'); await q.fill('input[name=chloride]', '0.05');
  await q.setInputFiles('.ph-add input', IMG); await q.waitForTimeout(900);
  await q.evaluate(() => window.scrollTo(0, 0)); await q.screenshot({ path: `${out}/ma-inspection.png` });
  await q.click('button[type=submit]'); await q.waitForSelector('.banner');
  // 一筆合格紀錄
  await q.goto(APP + '/app/inspection'); await q.waitForSelector('select[name=ship_no]');
  await q.selectOption('select[name=ship_no]', shipNo(153)); await q.selectOption('select[name=truck_no]', 'KLA-1234'); await q.waitForTimeout(400);
  await q.fill('input[name=slump_actual]', '16'); await q.fill('input[name=temp_c]', '27'); await q.fill('input[name=chloride]', '0.04');
  await q.setInputFiles('.ph-add input', IMG); await q.waitForTimeout(900);
  await q.click('button[type=submit]'); await q.waitForSelector('.banner.ok'); await q.screenshot({ path: `${out}/ma-inspection-ok.png` });

  const m = await ctx('M001', 390, 844);
  await m.goto(APP + '/app/todo'); await m.waitForSelector('.list a'); await m.click('.list a'); await m.waitForSelector('.btns');
  await m.screenshot({ path: `${out}/ma-decide.png` });
  await m.click('.btn.red'); await m.waitForSelector('.banner.ok');

  const d = await ctx('V001', 390, 844);
  await d.goto(APP + '/app/site-report'); await d.waitForSelector('select[name=ship_no]');
  await d.selectOption('select[name=ship_no]', { index: 1 }); await d.waitForTimeout(300);
  await d.click('text=3F 樓板'); await d.click('.chips[data-name=category] >> text=要求加水');
  await d.fill('input[name=water_requester]', '工地主任 林先生'); await d.fill('textarea[name=description]', '工地要求加水約 20 L');
  await d.setInputFiles('.ph-add input', IMG); await d.waitForTimeout(900);
  await d.evaluate(() => window.scrollTo(0, 375)); await d.screenshot({ path: `${out}/ma-site.png` });
  await d.click('button[type=submit]'); await d.waitForSelector('.banner.ok');

  const x = await ctx('M001', 1280, 820, 1.5);
  const adm = async (tab, file, sel = 'table', full = false) => {
    await x.goto(APP + '/app/admin?tab=' + tab); await x.waitForSelector(sel); await x.waitForTimeout(500);
    await x.screenshot({ path: `${out}/${file}.png`, fullPage: full });
  };
  await adm('bindings', 'mx-bindings');
  await adm('master&m=employee', 'mx-master');
  await adm('settings', 'mx-settings', '.card');
  await adm('import', 'mx-import', '.card');
  await adm('query', 'mx-query');
  await adm('usage', 'mx-usage', 'svg.chart');
  await b.close();

  execFileSync('python3', ['-c', `
import glob,os
from PIL import Image
for f in glob.glob('${out}/m[dmax]-*.png'):
  n=os.path.basename(f); im=Image.open(f).convert('RGB')
  w=540 if n.startswith(('ma-','mm-chat')) else 1100
  if im.width>w: im=im.resize((w,round(im.height*w/im.width)),Image.LANCZOS)
  im.save(f[:-4]+'.webp',quality=82,method=6); os.remove(f)
`]);
  console.log('完成');
})().catch((e) => { console.error(e); process.exit(1); });
