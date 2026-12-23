// 產生網頁後台管理者手冊的圖片：node tools/admin-shots.js（需 Playwright）
// 1. 在示意資料庫補上近 30 天的歷史資料（統計圖表才有內容）；2. 擷取網頁後台各分頁。
// 只可用於開發用的示意資料庫（DATABASE_URL），先執行過 seed-demo.sql 與 tools/user-shots.js。
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'assets/shots');
const APP = process.env.APP || 'http://localhost:8096';
const DB = process.env.DATABASE_URL || 'postgres://postgres@localhost:5433/qc_user?host=/tmp';
const { Client } = require(path.join(root, 'system/node_modules/pg'));
const ExcelJS = require(path.join(root, 'system/node_modules/exceljs'));
const { judgeInspection, DEFAULT_STANDARDS } = require(path.join(root, 'system/public/shared/rules.js'));

async function api(user, method, url, body) {
  const res = await fetch(APP + url, { method, headers: { 'X-Dev-User': user, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(`${user} ${method} ${url}：${data.error}`);
  return data;
}

// 固定亂數種子，每次產生相同的示意資料
let seed = 20261220;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const gauss = () => (rnd() + rnd() + rnd() - 1.5) / 1.5;

async function history(db) {
  const today = new Date(new Date().toLocaleDateString('en-CA') + 'T00:00:00+08:00');
  const ymd = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Taipei' });
  const prev = ymd(new Date(today.getTime() - 86400_000));
  if ((await db.query('SELECT 1 FROM shipment WHERE ship_date = $1', [prev])).rowCount) return console.log('歷史資料已存在，略過');
  const mixes = Object.fromEntries((await db.query('SELECT * FROM mix_design')).rows.map((m) => [m.code, m]));
  const trucks = [['KLA-1234', 'V001'], ['KLA-5678', 'V002'], ['KLB-2468', 'V001']];
  const sites = [['C001', 'W001'], ['C002', 'W002']];
  const mixPool = ['280-15', '280-15', '280-15', '210-08', '210-08', '350-SCC', '140-04'];
  const inspectors = ['Q001', 'Q002', 'T001'];
  const at = (d, h, m) => new Date(d.getTime() + (h * 60 + m) * 60_000);
  let fails = 0;
  for (let back = 29; back >= 1; back--) {
    const day = new Date(today.getTime() - back * 86400_000);
    if (day.getUTCDay() === 6 && rnd() < 0.7) continue;                  // 週日多半停工（台灣時間 00:00 為 UTC 週六）
    const n = 10 + Math.floor(rnd() * 9);
    for (let k = 0; k < n; k++) {
      const no = `S-${ymd(day).slice(5).replace('-', '')}-0${101 + k}`;
      const [truck, driver] = trucks[k % 3]; const [cust, site] = pick(sites); const mix = mixes[pick(mixPool)];
      await db.query(`INSERT INTO shipment(ship_no, ship_date, order_no, mix_code, customer_code, site_code, volume_m3, strength, slump_design, agg_size, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'20','D001')`, [no, ymd(day), `OR${ymd(day).slice(2).replace(/-/g, '')}001`, mix.code, cust, site, pick([50, 60, 60, 70]), String(mix.strength), mix.slump_design]);
      const hr = 6 + Math.floor(k * 14 / n); const mm = Math.floor(rnd() * 50);
      const t = at(day, hr, mm);
      // 午後溫度較高；年底氣溫約 18～26 °C
      const temp = +(19 + (hr >= 11 && hr <= 15 ? 4 : 1.5) + rnd() * 3 + (back < 8 ? 1.5 : 0)).toFixed(1);
      const cl = +(0.03 + rnd() * 0.05).toFixed(3);
      const tol = mix.slump_design <= 5 ? 1.5 : mix.slump_design <= 10 ? 2.5 : 4;
      let dev = gauss() * tol * 0.75; if (rnd() < 0.035) dev = (tol + 0.5 + rnd() * 2) * (rnd() < 0.7 ? 1 : -1);
      const m = { isScc: mix.is_scc, isRc: mix.is_rc, slumpDesign: mix.slump_design, slumpActual: mix.is_scc ? null : +(+mix.slump_design + dev).toFixed(1),
        flowDesign: mix.flow_design, flowActual: mix.is_scc ? Math.round(600 + gauss() * 50) : null, tempC: temp, chloride: cl };
      const j = judgeInspection(m, DEFAULT_STANDARDS);
      const insp = pick(inspectors);
      const result = j.pass ? '合格' : (fails++ % 3 === 0 ? '放行' : '退回');
      const r = await db.query(`INSERT INTO qc_inspection(ship_no, truck_no, mix_code, slump_design, slump_actual, flow_design, flow_actual, temp_c, chloride, judge_detail, result,
          decided_by, decided_at, adjust_note, adjusted_by, adjusted_at, dispatch_note, dispatch_by, dispatch_at, inspector, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id`,
        [no, truck, mix.code, mix.slump_design, m.slumpActual, mix.flow_design, m.flowActual, temp, cl, j, result,
          j.pass ? null : 'M001', j.pass ? null : at(day, hr, mm + 4),
          result === '退回' ? (dev > 0 ? '用水量 −5 L/m³' : '強塑劑 +0.2%') : null, result === '退回' ? 'X001' : null, result === '退回' ? at(day, hr, mm + 10) : null,
          result === '退回' ? '已安排補車' : null, result === '退回' ? 'D001' : null, result === '退回' ? at(day, hr, mm + 8) : null, insp, t]);
      if (result === '退回') {
        const m2 = { ...m, slumpActual: m.slumpActual != null ? +(+mix.slump_design + gauss()).toFixed(1) : null, flowActual: m.flowActual != null ? 610 : null };
        await db.query(`INSERT INTO qc_inspection(ship_no, truck_no, mix_code, slump_design, slump_actual, flow_design, flow_actual, temp_c, chloride, judge_detail, result, retest_of, inspector, created_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'合格',$11,$12,$13)`,
          [no, truck, mix.code, mix.slump_design, m2.slumpActual, mix.flow_design, m2.flowActual, temp, cl, judgeInspection(m2, DEFAULT_STANDARDS), r.rows[0].id, insp, at(day, hr, mm + 25)]);
      }
      if (rnd() < 0.6) {
        const cat = rnd() < 0.86 ? '正常' : pick(['等候過久', '等候過久', '坍度不符', '泵送問題', '要求加水', '其他']);
        await db.query(`INSERT INTO site_report(ship_no, truck_no, pour_location, category, field_slump, water_requester, description, reporter, occurred_at, created_at, gps_lat, gps_lng)
          VALUES ($1,$11,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10)`,
          [no, pick(['1F 柱', '2F 樓板', '3F 樓板', 'B1 筏基', '屋頂']), cat, cat === '坍度不符' ? +mix.slump_design - 4 : null, cat === '要求加水' ? '工地 領班' : null,
            cat === '正常' ? null : { 等候過久: '到場等候 50 分鐘', 坍度不符: '坍度偏低', 泵送問題: '泵浦車堵管', 要求加水: '工地要求加水約 15 L', 其他: '工地入口改道' }[cat],
            driver, at(day, hr + 1, mm), 24.17 + rnd() * 0.05, 120.68 + rnd() * 0.05, truck]);
      }
    }
  }
  // 歷史客訴
  const C = [[25, '裂縫', 'C001', 4, '3F 樓板出現細微收縮裂縫'], [19, '送貨延遲', 'C002', 1, '預定 8:00 到場，實際 9:10'], [14, '坍度不符', 'C001', 2, '工地反映到場坍度偏低'],
    [9, '服務態度', 'C002', 1, '司機與工地人員口角'], [5, '強度不足', 'C001', null, '7 天試體強度偏低，工地要求說明']];
  let seq = 0;
  for (const [back, cat, cust, days, desc] of C) {
    const d = new Date(today.getTime() - back * 86400_000); const no = `C-${ymd(d).replace(/-/g, '')}-00${++seq}`;
    const ship = (await db.query('SELECT ship_no FROM shipment WHERE ship_date = $1 AND customer_code = $2 LIMIT 1', [ymd(d), cust])).rows[0] || (await db.query('SELECT ship_no FROM shipment WHERE customer_code = $1 LIMIT 1', [cust])).rows[0];
    const closed = days != null ? new Date(d.getTime() + days * 86400_000) : null;
    const c = await db.query(`INSERT INTO complaint(complaint_no, complainant, customer_code, category, description, status, handler, assigned_at, last_update_at, closed_by, closed_date, registered_by, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'S001',$12) RETURNING id`,
      [no, cust === 'C001' ? '大成營造 工務所' : '永福建設 工地主任', cust, cat, desc, closed ? '結案' : '處理中', pick(['Q002', 'T001']), at(d, 10, 0),
        closed ? at(closed, 15, 0) : at(d, 16, 0), closed ? 'M001' : null, closed ? ymd(closed) : null, at(d, 9, 30)]);
    await db.query('INSERT INTO complaint_ship VALUES ($1,$2)', [c.rows[0].id, ship.ship_no]);
    await db.query(`INSERT INTO complaint_note(complaint_id, note, author, created_at) VALUES ($1,'已至工地了解狀況並拍照紀錄。','Q002',$2)`, [c.rows[0].id, at(d, 16, 0)]);
  }
  // 推播紀錄（本月）
  const ev = [['daily_summary', 2], ['inspection_fail', 5], ['inspection_result', 1], ['mixer_adjust', 1], ['resupply', 2], ['site_report', 5], ['adjust_request', 5], ['adjust_decided', 1],
    ['adjust_exec_request', 1], ['adjust_executed', 7], ['complaint_new', 2], ['complaint_assign', 1], ['complaint_closed', 1], ['weekly_report', 2], ['bind_request', 1], ['bind_approved', 1]];
  for (let back = 19; back >= 1; back--) {
    const d = new Date(today.getTime() - back * 86400_000);
    for (const [e, n] of ev) {
      const times = e === 'daily_summary' ? 1 : e === 'weekly_report' ? (d.getUTCDay() === 0 ? 1 : 0) : e.startsWith('bind') ? (back > 15 ? 3 : 0) : rnd() < 0.35 ? 1 : 0;
      for (let i = 0; i < times; i++) await db.query('INSERT INTO push_log(target, event, msg_count, ok, created_at) VALUES ($1,$2,$3,true,$4)', ['demo', e, n, at(d, 12, 0)]);
    }
  }
  // LINE 綁定
  const B = [['Q001', '陳志明', 'active'], ['M001', '王經理', 'active'], ['M002', '林副理', 'active'], ['X001', '李師傅', 'active'], ['D001', '張調度 Chang', 'active'],
    ['V001', '吳大明', 'active'], ['E001', '周廠長', 'active'], ['S001', '怡君 Liu', 'active'], ['T001', '明哲', 'revoked'],
    ['Q002', '黃建宏', 'pending'], ['V002', '阿強', 'pending'], ['E002', 'Hsu', 'rejected']];
  for (const [i, [emp, name, st]] of B.entries()) {
    await db.query(`INSERT INTO line_binding(line_user_id, emp_no, display_name, status, requested_at, approved_by, approved_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [`Udemo${String(i).padStart(28, '0')}`, emp, name, st, new Date(today.getTime() - (st === 'pending' ? 0.3 : 20 - i) * 86400_000),
        st === 'active' ? 'M001' : null, st === 'active' ? new Date(today.getTime() - (19.9 - i) * 86400_000) : null]);
  }
  await db.query(`INSERT INTO setting(key, value, updated_by) VALUES ('alertGroupId','"Cdemo0000000000000000000000000000"','M001'), ('alertGroupSize','5','M001')
    ON CONFLICT (key) DO NOTHING`);
  console.log('已補上歷史資料');
}

(async () => {
  const db = new Client({ connectionString: DB }); await db.connect();
  await history(db);
  await db.end();
  // 透過 API 做幾項會留下操作紀錄的動作
  if (!(await api('M001', 'GET', '/api/admin/settings')).deputies.length) try {
    await api('M001', 'PUT', '/api/admin/settings/deputies', { value: ['M002'] });
    await api('M001', 'PUT', '/api/admin/settings/doseLimitL', { value: 3 });
    await api('M001', 'PUT', '/api/admin/master/truck', { truck_no: 'KLB-2468', driver_emp_no: 'V002', active: true });
    const sr = (await api('M001', 'GET', '/api/admin/query/site_report?from=2000-01-01&ship_no=0156'))[0];
    if (sr && !sr.voided) await api('M001', 'POST', '/api/admin/void', { table: 'site_report', id: sr.id, reason: '司機選錯出貨單，已重新回報' });
  } catch (e) { console.log('略過：', e.message); }

  // 出貨清單匯入用的 Excel（ERP 匯出格式；第 4 列故意用主檔沒有的配比、第 5 列缺送貨地址）
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Sheet1');
  ws.addRow(['單號', '日期', '客戶代號', '客戶簡稱', '訂單單號', '配比代號', '強度代號', '送貨地址', '坍度', '骨材', '數量']);
  const td = new Date().toLocaleDateString('en-CA').replace(/-/g, '/'); const p = `SH${td.slice(2).replace(/\//g, '')}`;
  ws.addRow([`${p}001`, td, 'C001', '大成營造', 'OR261201001', '280-15', '280', '台中市北屯區 大成 A 案 2F 樓板', '15', '20', 0]);
  ws.addRow([`${p}002`, td, '12345678', '範例營造', 'OR261205002', '210-08', '210', '台中市西屯區 範例路 地坪', '8', '20', 0]);
  ws.addRow([`${p}003`, td, 'C002', '永福建設', 'OR261203001', '245-18', '245', '台中市大雅區 永福 B 案', '18', '20', 0]);
  ws.addRow([`${p}004`, td, 'C002', '永福建設', 'OR261203001', '280-15', '280', '', '15', '20', 0]);
  const xlsx = path.join(require('os').tmpdir(), 'ship-import-demo.xlsx'); await wb.xlsx.writeFile(xlsx);

  const b = await chromium.launch();
  const ctx = async (user, w = 1280, hgt = 820, dsf = 1.5) => {
    const c = await b.newContext({ viewport: { width: w, height: hgt }, deviceScaleFactor: dsf, timezoneId: 'Asia/Taipei', locale: 'zh-TW' });
    await c.route(/line-scdn/, (r) => r.abort());
    await c.addInitScript((u) => localStorage.setItem('devUser', u), user);
    const pg = await c.newPage();
    pg.on('dialog', (d) => d.accept(d.defaultValue()));
    return pg;
  };
  const shot = async (pg, name, opt = {}) => { await pg.waitForTimeout(600); await pg.screenshot({ path: `${out}/${name}.png`, ...opt }); };
  const go = async (pg, q, sel = 'table') => {
    await pg.goto(APP + '/app/admin?' + q); await pg.waitForSelector(sel); await pg.waitForTimeout(400);
    await pg.evaluate(() => { const w = document.querySelector('#who'); if (w) w.textContent = w.textContent.replace('（開發模式）', ''); });
  };
  const x = await ctx('M001');

  await go(x, 'tab=query', 'tbody tr'); await shot(x, 'ad-query');
  await x.selectOption('.filters select >> nth=0', 'site_report'); await x.waitForTimeout(300);
  await x.check('.filters input[type=checkbox]'); await x.click('button.pri'); await x.waitForSelector('tr.void'); await shot(x, 'ad-query-void');
  const ship = (await api('M001', 'GET', '/api/admin/query/inspection?from=2000-01-01&result=退回'))[0].ship_no;
  await go(x, `tab=print&ship=${encodeURIComponent(ship)}`, '.card h2'); await shot(x, 'ad-print', { fullPage: true });
  await go(x, 'tab=stats', 'svg.chart'); await shot(x, 'ad-stats', { fullPage: true });
  const bar = x.locator('svg.chart rect.hit').nth(2); await bar.scrollIntoViewIfNeeded(); await bar.hover(); await shot(x, 'ad-stats-tip');
  await go(x, 'tab=import', '.card'); await x.setInputFiles('input[type=file]', xlsx); await x.click('.card button.pri >> nth=0'); await x.waitForSelector('.card table'); await shot(x, 'ad-import');
  await go(x, 'tab=master&m=truck', 'tbody tr'); await x.click('tbody tr:nth-child(3) button'); await shot(x, 'ad-master');
  await go(x, 'tab=master&m=mix_design', 'tbody tr'); await shot(x, 'ad-master-mix');
  await go(x, 'tab=bindings', 'tbody tr'); await shot(x, 'ad-bindings');
  await go(x, 'tab=settings', '.card'); await shot(x, 'ad-settings', { fullPage: true });
  await go(x, 'tab=audit', 'tbody tr'); await shot(x, 'ad-audit');
  await go(x, 'tab=usage', 'svg.chart'); await shot(x, 'ad-usage', { fullPage: true });
  const e = await ctx('E001');
  await go(e, 'tab=master', 'tbody tr'); await shot(e, 'ad-exec-master');
  const d = await ctx('D001');
  await go(d, 'tab=import', '.card'); await shot(d, 'ad-dispatch', { clip: { x: 0, y: 0, width: 1280, height: 420 } });
  const ph = await ctx('M001', 390, 844, 2);
  await go(ph, 'tab=stats', 'svg.chart'); await shot(ph, 'ad-phone');
  await b.close();

  execFileSync('python3', ['-c', `
import glob,os
from PIL import Image
for f in glob.glob('${out}/ad-*.png'):
  n=os.path.basename(f); im=Image.open(f).convert('RGB')
  w=540 if n.startswith('ad-phone') else 1100
  if im.width>w: im=im.resize((w,round(im.height*w/im.width)),Image.LANCZOS)
  im.save(f[:-4]+'.webp',quality=82,method=6); os.remove(f)
`]);
  console.log('完成');
})().catch((e) => { console.error(e); process.exit(1); });
