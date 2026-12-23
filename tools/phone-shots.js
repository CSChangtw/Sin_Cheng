// 使用者操作手冊「主管電話決定的事後補登」畫面截圖（開發環境 + 示意資料）。
// 先以 DEV_MODE=1 啟動 system 伺服器，再執行：APP=http://localhost:8096 node tools/phone-shots.js
// 輸出 assets/shots/ua-late.webp、ua-phone.webp、ua-phone-confirm.webp
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const path = require('path');
const APP = process.env.APP || 'http://localhost:8096';
const out = path.join(__dirname, '..', 'assets', 'shots');
const SAMPLE = path.join(__dirname, 'sample.jpg');

(async () => {
  const b = await chromium.launch();
  const ctx = async (user) => {
    const c = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, timezoneId: 'Asia/Taipei' });
    await c.route(/line-scdn/, (r) => r.abort());
    await c.addInitScript((u) => localStorage.setItem('devUser', u), user);
    const pg = await c.newPage();
    pg.on('dialog', (d) => d.accept());
    pg.on('load', () => pg.addStyleTag({ content: '.devbar{display:none!important}' }).catch(() => {}));
    return pg;
  };
  const shot = async (pg, name) => {
    await pg.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
    await pg.waitForTimeout(500);
    await pg.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  };
  // 挑今日尚未檢測、配比 280-15 的出貨單（可重複執行）
  const free = async (pg) => pg.evaluate(async () => {
    const H = { headers: { 'X-Dev-User': 'Q001' } };
    for (const s of await (await fetch('/api/shipments', H)).json()) {
      if (s.mix_code !== '280-15') continue;
      const b = await (await fetch(`/api/shipments/${encodeURIComponent(s.ship_no)}`, H)).json();
      if (!b.inspections.some((i) => !i.voided)) return s.ship_no;
    }
    throw new Error('今日已無未檢測的 280-15 出貨單，請先匯入出貨清單');
  });
  // 在瀏覽器內換算 datetime-local（裝置時間）
  const setDT = (pg, nth, minAgo) => pg.evaluate(([i, m]) => {
    const el = document.querySelectorAll('input[type=datetime-local]')[i];
    const x = new Date(Date.now() - m * 60000); x.setMinutes(x.getMinutes() - x.getTimezoneOffset());
    el.value = x.toISOString().slice(0, 16);
  }, [nth, minAgo]);
  const inspect = async (pg, vals) => {
    await pg.goto(APP + '/app/inspection'); await pg.waitForSelector('select[name=ship_no]');
    const no = await free(pg);
    await pg.selectOption('select[name=ship_no]', no); await pg.waitForTimeout(400);
    await pg.selectOption('select[name=truck_no]', 'KLA-5678');
    for (const [k, v] of Object.entries(vals)) await pg.fill(`input[name=${k}]`, v);
    await pg.setInputFiles('.photos input[type=file]', SAMPLE); await pg.waitForTimeout(800);
    return no;
  };

  // 1. 出廠檢測事後補登＋電話決定
  const q = await ctx('Q001');
  await inspect(q, { slump_actual: '15', temp_c: '34.5', chloride: '0.05' });
  await q.check('text=事後補登 >> input'); await setDT(q, 0, 95);
  await q.check('text=已用電話請品管主管決定 >> input');
  await q.selectOption('select[name=decided_by]', 'M001');
  await q.click('.chips >> text=退回'); await setDT(q, 1, 88);
  await q.selectOption('select[name=reason]', '系統故障');
  await shot(q, 'ua-late');
  await q.click('button[type=submit]'); await q.waitForSelector('.banner');

  // 2. 已在系統中的待決定紀錄 → 補登電話決定
  const no = await inspect(q, { slump_actual: '20', temp_c: '28', chloride: '0.05' });
  await q.click('button[type=submit]'); await q.waitForSelector('.banner');
  await q.goto(APP + `/app/ship?no=${no}`); await q.click('text=補登主管電話決定');
  await q.waitForSelector('select[name=decided_by]');
  await q.selectOption('select[name=decided_by]', 'M001'); await q.click('.chips >> text=放行');
  await q.selectOption('select[name=reason]', '網路中斷');
  await shot(q, 'ua-phone');
  await q.click('text=送出補登'); await q.waitForSelector('.banner.ok');

  // 3. 主管確認頁
  const m = await ctx('M001');
  await m.goto(APP + '/app/todo'); await m.waitForSelector('.card');
  const id = await m.evaluate(async (no) => {
    const r = await fetch(`/api/shipments/${encodeURIComponent(no)}`, { headers: { 'X-Dev-User': 'M001' } });
    return (await r.json()).inspections.at(-1).id;
  }, no);
  await m.goto(APP + `/app/decide?id=${id}`); await m.waitForSelector('text=內容正確，確認電話決定');
  await shot(m, 'ua-phone-confirm');
  await b.close();

  execFileSync('python3', ['-c', `
import os
from PIL import Image
for n in ['ua-late','ua-phone','ua-phone-confirm']:
  f='${out}/'+n+'.png'; im=Image.open(f).convert('RGB')
  im=im.resize((540,round(im.height*540/im.width)),Image.LANCZOS)
  im.save(f[:-4]+'.webp',quality=82,method=6); os.remove(f); print(n, im.size)
`], { stdio: 'inherit' });
})().catch((e) => { console.error(e); process.exit(1); });
