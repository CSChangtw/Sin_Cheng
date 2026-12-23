// 產生使用者操作手冊的圖片：node tools/user-shots.js（需 Playwright）
// 系統畫面取自本機開發模式的伺服器（APP，預設 http://localhost:8096，須為剛匯入 seed-demo.sql 的空資料庫）。
// 聊天畫面以系統實際的 Flex 卡片內容（system/src/flex.js）繪製。輸出 assets/shots/u*-*.webp
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'assets/shots');
const APP = process.env.APP || 'http://localhost:8096';
const IMG = process.env.IMG || path.join(root, 'tools/sample.jpg');
process.env.BASE_URL = process.env.BASE_URL || 'https://example.com';
const flex = require(path.join(root, 'system/src/flex.js'));
const { MENUS } = require(path.join(root, 'system/public/shared/menus.js'));

const today = new Date().toLocaleDateString('en-CA');
const shipNo = (n) => `S-${today.slice(5).replace('-', '')}-0${n}`;
// 出貨單沒有車號，檢測與回報時選擇；示意資料以單號尾數對應車輛
const truckOf = (n) => ['KLA-1234', 'KLA-5678', 'KLB-2468'][n % 3];

// ── API（開發模式以 X-Dev-User 模擬身分）──
async function api(user, method, url, body) {
  const res = await fetch(APP + url, { method, headers: { 'X-Dev-User': user, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(`${user} ${method} ${url}：${data.error}`);
  return data;
}
async function photo(user, type) {
  const fd = new FormData();
  fd.append('photo', new Blob([fs.readFileSync(IMG)], { type: 'image/jpeg' }), 'p.jpg');
  fd.append('record_type', type);
  const res = await fetch(APP + '/api/photos', { method: 'POST', headers: { 'X-Dev-User': user }, body: fd });
  return (await res.json()).id;
}

// ── Flex 卡片轉 HTML ──
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function fx(node) {
  if (node.type === 'separator') return '<hr>';
  if (node.type === 'text') return `<div class="tx ${node.size || ''}" style="${node.color && node.color !== '#333333' ? `color:${node.color.slice(0, 7)};` : ''}${node.weight === 'bold' ? 'font-weight:700;' : ''}${node.align === 'center' ? 'text-align:center;' : ''}">${esc(node.text)}</div>`;
  if (node.type === 'button') {
    const st = node.style === 'primary' ? `background:${node.color || '#1A73E8'};color:#fff` : 'background:#eef0f2;color:#333';
    return `<div class="fb" style="${st}">${esc(node.action.label)}</div>`;
  }
  if (node.type === 'box' && node.layout === 'baseline') return `<div class="kv">${fx(node.contents[0])}${fx(node.contents[1])}</div>`;
  if (node.type === 'box') return `<div class="${node.layout === 'horizontal' ? 'hz' : 'vt'}">${node.contents.map(fx).join('')}</div>`;
  return '';
}
const card = (m) => {
  const b = m.contents;
  return `<div class="fc"><div class="fh" style="background:${b.header.backgroundColor}">${b.header.contents.map((t, i) => i ? `<small>${esc(t.text)}</small>` : `<b>${esc(t.text)}</b>`).join('')}</div>
  <div class="fbd">${b.body.contents.map(fx).join('')}</div>${b.footer ? `<div class="ff">${b.footer.contents.map(fx).join('')}</div>` : ''}</div>`;
};
// 聊天畫面：items = [['in'|'me'|'sys'|'card', 內容, 時間, 發言者]]
function phone(id, { title, sub, avatar = 'R', avBg = '#e8861e', items, menu, h = 760 }) {
  const body = items.map(([t, c, time, who]) => {
    if (t === 'sys') return `<div class="sysn">${esc(c)}</div>`;
    if (t === 'card') return `<div class="row">${card(c)}<time>${time || ''}</time></div>`;
    return `<div class="msg ${t}">${who ? `<i>${esc(who)}</i>` : ''}${esc(c).replace(/\n/g, '<br>')}<time>${time || ''}</time></div>`;
  }).join('');
  const rm = menu ? `<div class="rm">${MENUS[menu].map((b) => `<div class="${b.primary ? 'p' : ''}"><i>${b.icon}</i>${esc(b.label)}</div>`).join('')}</div>` : '<div class="inp">輸入訊息</div>';
  return `<div class="ph" id="${id}" style="height:${h}px"><div class="scr"><div class="bar"><div class="av" style="background:${avBg}">${avatar}</div><div><b>${esc(title)}</b><small>${esc(sub || '')}</small></div></div><div class="chat">${body}</div>${rm}</div></div>`;
}
const CHAT_CSS = `
body{margin:0;padding:24px;background:#e9e8e4;font:14px/1.55 "Noto Sans CJK TC","Noto Sans TC",sans-serif;color:#1b1d20}
.ph{width:380px;border-radius:34px;background:#0c0d0e;padding:9px;display:inline-block;vertical-align:top;margin:0 24px 24px 0}
.scr{width:100%;height:100%;border-radius:26px;overflow:hidden;background:#8fa6c4;display:flex;flex-direction:column}
.bar{background:#2b3442;color:#fff;padding:12px 14px;display:flex;gap:10px;align-items:center;flex:none}
.bar .av{width:34px;height:34px;border-radius:50%;display:grid;place-items:center;font-weight:900;font-size:13px}
.bar b{font-size:14px}.bar small{display:block;font-size:11px;color:#c7cbd1}
.chat{flex:1;padding:12px 10px;display:flex;flex-direction:column;justify-content:flex-end;gap:9px;overflow:hidden;font-size:13.5px}
.msg{max-width:80%;background:#fff;border-radius:14px;padding:8px 11px;line-height:1.5;align-self:flex-start}
.msg.me{align-self:flex-end;background:#8de055}
.msg i{display:block;font-style:normal;font-size:11px;color:#777}
.msg time,.row time{display:block;font-size:10px;color:#555;text-align:right;margin-top:2px}
.row{align-self:flex-start;width:84%}
.sysn{align-self:center;background:rgba(0,0,0,.25);color:#fff;font-size:11.5px;border-radius:10px;padding:2px 10px}
.fc{background:#fff;border-radius:14px;overflow:hidden;font-size:12.5px}
.fh{color:#fff;padding:9px 11px}.fh b{display:block;font-size:14px}.fh small{display:block;font-size:11px;opacity:.85}
.fbd{padding:9px 11px;display:flex;flex-direction:column;gap:3px}
.kv{display:grid;grid-template-columns:3fr 7fr;gap:6px}.kv .tx:first-child{color:#888}
.tx.xs{font-size:11.5px}.tx.xxs{font-size:10.5px}
hr{border:0;border-top:1px solid #e5e5e5;margin:5px 0}
.ff{padding:0 11px 10px;display:flex;flex-direction:column;gap:6px}.hz{display:flex;gap:6px}.hz .fb{flex:1}
.fb{border-radius:7px;text-align:center;padding:6px;font-weight:700}
.inp{background:#fff;padding:10px 12px;color:#999;font-size:13px;border-top:1px solid #ddd;flex:none}
.rm{display:grid;grid-template-columns:repeat(3,1fr);background:#f1f3f5;gap:3px;padding:3px;flex:none}
.rm div{background:#fff;border-radius:6px;text-align:center;padding:8px 2px;font-size:12px;font-weight:700}
.rm div.p{background:#06c755;color:#fff}.rm div i{display:block;font-style:normal;font-size:17px}
/* 流程圖 */
.dg{background:#fff;padding:26px 28px;width:1040px;display:inline-block}
.dg h4{margin:0 0 18px;font-size:18px}
.ln{display:flex;align-items:center;gap:10px;margin-bottom:14px}
.bx{border:2px solid #c9c6bf;border-radius:10px;background:#f4f4f2;padding:10px 12px;text-align:center;min-width:150px}
.bx b{display:block;font-size:15.5px}.bx small{display:block;font-size:12.5px;color:#5b6068;line-height:1.45}
.bx.o{border-color:#e8861e;background:#fff6ec}.bx.r{border-color:#d9400f;background:#fff1ea}.bx.g{border-color:#06c755;background:#ecfaf1}.bx.d{background:#24272b;border-color:#24272b;color:#fff}.bx.d small{color:#c9cbce}
.ar{font-size:20px;color:#77746d}
.lab{font-weight:700;width:76px;font-size:14px}.lab.r{color:#d9400f}.lab.g{color:#079a43}
.note{border:1.5px dashed #b9b6af;border-radius:8px;padding:7px 12px;font-size:13px;color:#5b6068;margin-left:86px;display:inline-block}
`;

(async () => {
  const b = await chromium.launch();

  // ── 1. 建立情境資料（不需截圖的步驟以 API 完成）──
  const pass = async (no, body) => api('Q001', 'POST', '/api/inspections', { ship_no: shipNo(no), truck_no: truckOf(no), temp_c: 27, chloride: 0.04, photo_ids: [await photo('Q001', 'inspection')], ...body });
  await pass(152, { mix_code: '210-08', slump_design: 8, slump_actual: 9 });
  await pass(151, { mix_code: '350-SCC', flow_actual: 620 });
  await pass(155, { mix_code: '280-15', slump_design: 15, slump_actual: 16 });
  const fail = await api('Q001', 'POST', '/api/inspections', { ship_no: shipNo(150), truck_no: truckOf(150), mix_code: '280-15', slump_design: 15, slump_actual: 21, temp_c: 28, chloride: 0.05, photo_ids: [await photo('Q001', 'inspection')] });
  const sr = await api('V001', 'POST', '/api/site-reports', { ship_no: shipNo(153), truck_no: truckOf(153), pour_location: '2F 樓板', category: '坍度不符', field_slump: 10, description: '到場坍度偏低，泵送困難', photo_ids: [await photo('V001', 'site_report')] });

  // ── 2. 系統畫面 ──
  const ctx = async (user, w = 390, hgt = 844) => {
    const c = await b.newContext({ viewport: { width: w, height: hgt }, deviceScaleFactor: 2 });
    await c.route(/line-scdn/, (r) => r.abort());
    await c.addInitScript((u) => localStorage.setItem('devUser', u), user);
    const pg = await c.newPage();
    pg.on('dialog', (d) => d.accept(d.defaultValue()));
    pg.on('load', () => pg.addStyleTag({ content: '.devbar{display:none!important}' }).catch(() => {}));
    return pg;
  };
  const shot = async (pg, name, full = false) => { if (full) await pg.evaluate(() => window.scrollTo(0, 0)); await pg.waitForTimeout(500); await pg.screenshot({ path: `${out}/${name}.png`, fullPage: full }); };
  const go = async (pg, p, sel) => { await pg.goto(APP + '/app/' + p); await pg.waitForSelector(sel || '#view > *:not(p)'); await pg.waitForTimeout(300); };

  const q = await ctx('Q001');
  await go(q, '', '.menu'); await shot(q, 'ua-home');

  // 業務：出貨單紀錄（現場回報坍度不符）→ 坍度調整申請
  const s = await ctx('S001');
  await go(s, `ship?no=${shipNo(153)}`, '.btn.blue'); await shot(s, 'ua-ship-site');
  await go(s, `adjust?report=${sr.id}`, 'select[name=source]');
  await s.fill('textarea[name=note]', '工地反映坍度損失，泵送困難');
  await shot(s, 'ua-adjust', true);
  await s.selectOption('select[name=source]', '監造'); await s.waitForTimeout(200);
  await s.locator('.banner.warn').scrollIntoViewIfNeeded(); await s.evaluate(() => window.scrollBy(0, 120)); await shot(s, 'ua-adjust-buyer');
  await s.selectOption('select[name=source]', '司機回報');
  await s.click('button[type=submit]'); await s.waitForSelector('.banner.ok');

  // 品管主管：待決定清單、坍度調整認可
  const m = await ctx('M001');
  await go(m, 'todo', '.list'); await shot(m, 'ua-todo-mgr');
  const adj = (await api('M001', 'GET', '/api/todo')).find((g) => g.type === 'adjust').rows[0];
  await go(m, `approve?id=${adj.id}`, '.btns'); await shot(m, 'ua-approve', true);
  await m.click('.btns .btn:not(.red)'); await m.waitForSelector('.banner.ok');
  await api('M001', 'POST', `/api/inspections/${fail.id}/decide`, { value: '退回' });

  // 拌合人員：待調整、退回調整登錄、坍度調整執行
  const x = await ctx('X001');
  await go(x, 'todo', '.list'); await shot(x, 'ua-todo-mixer');
  await go(x, `mixer?insp=${fail.id}`, 'textarea');
  await x.fill('textarea', '用水量 −5 L/m³，強塑劑 +0.2%'); await shot(x, 'ua-mixer', true);
  await x.click('.btn.org'); await x.waitForSelector('.banner.ok');
  await go(x, `adjust-exec?id=${adj.id}`, 'input[name=dose_l]');
  await x.fill('input[name=dose_l]', '2.5'); await x.fill('input[name=after_slump]', '15'); await x.fill('textarea[name=exec_note]', '加藥後轉鼓 3 分鐘再量測');
  await x.setInputFiles('.ph-add input', IMG); await x.waitForTimeout(900);
  await shot(x, 'ua-adjust-exec', true);
  await x.click('button[type=submit]'); await x.waitForSelector('.banner.ok');

  // 調度：異常待辦（安排補車）
  const d = await ctx('D001');
  await go(d, 'todo', '.list'); await shot(d, 'ua-todo-dispatch');
  await api('D001', 'POST', `/api/inspections/${fail.id}/resupply`, { note: '改派 KLB-2468 補車' });
  await go(d, 'shipments', '.list'); await shot(d, 'ua-shipments');

  // 品管人員：重新檢測
  await go(q, `inspection?retest=${fail.id}`, 'input[name=slump_actual]');
  await q.fill('input[name=slump_actual]', '16'); await q.fill('input[name=temp_c]', '28'); await q.fill('input[name=chloride]', '0.05');
  await q.setInputFiles('.ph-add input', IMG); await q.waitForTimeout(900);
  await q.evaluate(() => window.scrollTo(0, 0)); await shot(q, 'ua-retest');
  await q.click('button[type=submit]'); await q.waitForSelector('.banner.ok');
  await go(q, `ship?no=${shipNo(150)}`, '.card h2'); await shot(q, 'ua-ship-chain', true);
  await go(q, 'records', '.list'); await shot(q, 'ua-records');

  // 司機：今日出貨、要求加水回報
  const v = await ctx('V001');
  await go(v, 'shipments', '.list'); await shot(v, 'ua-driver-ships');
  const water = await api('V001', 'POST', '/api/site-reports', { ship_no: shipNo(156), truck_no: truckOf(156), pour_location: '3F 樓板', category: '要求加水', water_requester: '工地主任 林先生', description: '工地要求加水約 20 L', photo_ids: [await photo('V001', 'site_report')] });

  // 業務：由現場回報轉成客訴
  await go(s, `complaint?from_report=${water.id}`, 'input[name=complainant]');
  await s.fill('input[name=complainant]', '大成營造 工務所 陳主任'); await s.fill('input[name=phone]', '04-2241-0000');
  await s.waitForTimeout(800); await shot(s, 'ua-complaint', true);
  await s.click('button[type=submit]'); await s.waitForURL(/complaint\?id=/);
  const cid = new URL(s.url()).searchParams.get('id');
  await api('M001', 'POST', `/api/complaints/${cid}/assign`, { handler: 'Q002' });
  await api('Q002', 'POST', `/api/complaints/${cid}/note`, { note: '已會同業務至工地鑽心取樣 3 支，送驗中。' });
  const h2 = await ctx('Q002');
  await go(h2, `complaint?id=${cid}`, '.btn.org'); await shot(h2, 'ua-complaint-handler', true);
  await api('Q002', 'POST', `/api/complaints/${cid}/review`, { note: '鑽心試體平均 292 kgf/cm²，符合設計強度；已向工地說明現場加水的影響。' });
  await go(m, `complaint?id=${cid}`, '.btns'); await shot(m, 'ua-complaint-review', true);
  await go(s, 'complaints', '.list li'); await shot(s, 'ua-complaints');

  // 高層主管：經營彙總；查詢；未綁定
  const e = await ctx('E001');
  await go(e, 'summary', '.stat'); await shot(e, 'ua-summary');
  await go(m, 'search', 'input[type=search]'); await m.fill('input[type=search]', 'KLA'); await m.waitForSelector('.list li'); await shot(m, 'ua-search');
  const n = await ctx('Z999');
  await go(n, '', '.banner'); await shot(n, 'ua-unbound');

  // ── 3. 聊天畫面（Flex 卡片取自系統程式）──
  const t = (hh, mm) => new Date(`${today}T${hh}:${mm}:00+08:00`).toISOString();
  const ship150 = { ship_no: shipNo(150), truck_no: 'KLA-1234', mix_code: '280-15', customer_name: '大成營造', site_name: '大成 A 案（北屯）' };
  const ship153 = { ship_no: shipNo(153), truck_no: 'KLA-1234', mix_code: '280-15', customer_name: '永福建設', site_name: '永福 B 案（大雅）', slump_design: 15 };
  const judge = { items: [{ label: '坍度', value: 21, unit: 'cm', limit: '15 ± 4 cm', pass: false }, { label: '溫度', value: 28, unit: '°C', limit: '≤ 32 °C', pass: true }, { label: '氯離子', value: 0.05, unit: 'kg/m³', limit: '≤ 0.15 kg/m³', pass: true }] };
  const insp = { id: 1, ...ship150, trip_no: 1, created_at: t('09', '42'), judge_detail: judge };
  const back = { ...insp, result: '退回', decided_at: t('09', '45') };
  const adjA = { id: 1, ship_no: shipNo(153), truck_no: truckOf(153), created_at: t('10', '20'), field_slump: 10, reason: '坍度損失', target_slump: 15, source: '司機回報', suggest_method: '現場加強塑劑', note: '工地反映坍度損失，泵送困難', status: '已認可', approved_at: t('10', '23'), method: '現場加強塑劑', dose_l: 2.5, after_slump: 15, executed_at: t('10', '41'), exec_note: '加藥後轉鼓 3 分鐘再量測' };
  const siteR = { id: 1, ship_no: shipNo(153), truck_no: truckOf(153), category: '坍度不符', created_at: t('10', '12'), pour_location: '2F 樓板', field_slump: 10, description: '到場坍度偏低，泵送困難' };
  const cmp = { id: 1, complaint_no: 'C-' + today.replace(/-/g, '') + '-001', category: '現場加水', complainant: '大成營造 工務所 陳主任', customer_name: '大成營造', description: '[現場回報] 車號 KLA-1234｜3F 樓板｜工地要求加水約 20 L｜要求加水者：工地主任 林先生', handler_name: '黃建宏' };
  const lines = judge.items.map((i) => `${i.pass ? '○' : '✕'} ${i.label} ${i.value} ${i.unit}（${i.limit}）`).join('\n');
  const html = [
    phone('uc-qc', { title: 'RMC品管系統', sub: '官方帳號', menu: 'qc', items: [
      ['me', `已送出出廠檢測 ${shipNo(150)} KLA-1234（#4）`, '09:42'],
      ['in', `✕ ${shipNo(150)} 車號 KLA-1234 判定不合格，已通知品管主管決定放行或退回。\n決定前此車不得出車。\n${lines}`, '09:42'],
      ['card', flex.inspectionResultToInspector(back, '王經理'), '09:45'],
      ['card', flex.resupplyNotice(back, '張調度', '改派 KLB-2468 補車'), '09:51']] }),
    phone('uc-group-fail', { title: '品管異常通知', sub: '品管主管、調度、業務（5）', avatar: '群', avBg: '#5a6068', h: 980, items: [
      ['card', flex.inspectionFail(insp, ship150, '陳志明'), '09:42'],
      ['me', '退回', '09:45'],
      ['card', flex.inspectionDecided(back, '王經理'), '09:45'],
      ['in', '已安排補車', '09:51', '張調度'],
      ['card', flex.resupplyNotice(back, '張調度', '改派 KLB-2468 補車'), '09:51']] }),
    phone('uc-group-site', { title: '品管異常通知', sub: '品管主管、調度、業務（5）', avatar: '群', avBg: '#5a6068', h: 1290, items: [
      ['card', flex.siteReport(siteR, ship153, '吳大明'), '10:12'],
      ['card', flex.adjustRequest(adjA, ship153, '劉怡君'), '10:20'],
      ['me', '認可', '10:23'],
      ['card', flex.adjustDecided(adjA, '王經理'), '10:23']] }),
    phone('uc-mixer', { title: 'RMC品管系統', sub: '官方帳號', menu: 'mixer', items: [
      ['card', flex.mixerAdjustRequest(back), '09:45'],
      ['card', flex.adjustExecRequest(adjA), '10:23']] }),
    phone('uc-driver', { title: 'RMC品管系統', sub: '官方帳號', menu: 'driver', items: [
      ['me', `已送出現場回報 ${shipNo(153)} 坍度不符（#1）`, '10:12'],
      ['in', '✔ 已收到現場回報，相關主管已收到通知。（#1）', '10:12'],
      ['card', flex.adjustExecuted(adjA, '李師傅'), '10:41']] }),
    phone('uc-mgr', { title: 'RMC品管系統', sub: '官方帳號', menu: 'qc_manager', h: 1110, items: [
      ['card', flex.complaintCard({ ...cmp, status: '登錄', handler_name: null }, '📝 新客訴，請指派處理人'), '11:05'],
      ['card', flex.complaintCard({ ...cmp, status: '待覆核' }, '🔎 客訴待覆核'), '16:30'],
      ['card', flex.dailySummary({ date: today, ships: 16, trucks: 4, inspections: 5, fails: 1, released: 0, rejected: 1, pending: 0, siteIssues: 2, adjusts: 1, openComplaints: 1 }), '17:00']] }),
    phone('uc-exec', { title: 'RMC品管系統', sub: '官方帳號', menu: 'executive', h: 900, items: [
      ['card', flex.majorAlert('客訴（現場加水）', [['客訴編號', cmp.complaint_no], ['客戶', '大成營造'], ['出貨單', shipNo(156)], ['簡述', cmp.description]]), '11:05'],
      ['card', flex.weeklyReport({ from: '12/14', to: '12/20', ships: 58, n: 96, passRate: 97.9, fails: 2, siteIssues: 5, newComplaints: 1, closed: 2, openComplaints: 1, avgCloseDays: 2.5 }), '08:00']] }),
    phone('uc-sales', { title: 'RMC品管系統', sub: '官方帳號', menu: 'sales', items: [
      ['me', '已送出客訴（#1）', '11:05'],
      ['in', '✔ 已登錄客訴，已通知品管主管指派處理人。（#1）', '11:05'],
      ['card', flex.complaintCard({ ...cmp, status: '結案' }, '✔ 客訴已結案，請回覆客戶', flex.C.green), '17:10']] }),
  ].join('');
  const diag = `<div class="dg" id="ud-fail"><h4>出廠檢測不合格的處理流程</h4>
   <div class="ln"><span class="lab">發現</span><div class="bx"><b>品管人員</b><small>出廠檢測，系統判定不合格</small></div><span class="ar">→</span>
    <div class="bx o"><b>通知群組</b><small>「品管異常通知」群組<br>收到附按鈕的卡片</small></div><span class="ar">→</span>
    <div class="bx o"><b>品管主管決定</b><small>在群組按「放行」或「退回」<br>決定前不得出車</small></div></div>
   <div class="ln"><span class="lab g">放行</span><div class="bx g"><b>可出車</b><small>通知送檢的品管人員</small></div></div>
   <div class="ln"><span class="lab r">退回</span><div class="bx"><b>拌合人員</b><small>登錄調整內容<br>（用水量、摻料等）</small></div><span class="ar">＋</span>
    <div class="bx"><b>調度</b><small>在群組按「已安排補車」<br>通知品管人員與司機</small></div><span class="ar">→</span>
    <div class="bx r"><b>品管人員重新檢測</b><small>新紀錄連結原紀錄</small></div><span class="ar">→</span>
    <div class="bx d"><b>合格出車</b><small>仍不合格則再送主管決定</small></div></div>
   <div class="note">放行或退回只能決定一次；兩位主管同時按時，以先按者為準，後按者會看到「此車已由某某決定」。</div></div>`;
  const p = await b.newPage({ viewport: { width: 1200, height: 1000 }, deviceScaleFactor: 2 });
  await p.setContent(`<!DOCTYPE html><html><head><meta charset="utf-8"><style>${CHAT_CSS}</style></head><body>${diag}<br>${html}</body></html>`);
  await p.waitForTimeout(500);
  for (const id of ['ud-fail', 'uc-qc', 'uc-group-fail', 'uc-group-site', 'uc-mixer', 'uc-driver', 'uc-mgr', 'uc-exec', 'uc-sales']) {
    await p.locator('#' + id).screenshot({ path: `${out}/${id}.png` });
  }
  await b.close();

  // ── 4. 七種身分圖文選單（實際圖片）──
  for (const r of Object.keys(MENUS)) fs.copyFileSync(path.join(root, 'system/richmenu', r + '.png'), `${out}/ur-${r.replace('_', '-')}.png`);

  execFileSync('python3', ['-c', `
import glob,os
from PIL import Image
for f in glob.glob('${out}/u[acdr]-*.png'):
  n=os.path.basename(f); im=Image.open(f).convert('RGB')
  w={'ua':540,'uc':540,'ud':1100,'ur':720}[n[:2]]
  if im.width>w: im=im.resize((w,round(im.height*w/im.width)),Image.LANCZOS)
  im.save(f[:-4]+'.webp',quality=82,method=6); os.remove(f)
`]);
  console.log('完成');
})().catch((e) => { console.error(e); process.exit(1); });
