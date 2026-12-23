// 端對端測試：依企劃書附錄「示範腳本」十三個步驟走完整流程
// 執行：TEST_DATABASE_URL=postgres://... npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DB = process.env.TEST_DATABASE_URL;
if (!DB) {
  test('flow（略過：未設定 TEST_DATABASE_URL）', { skip: true }, () => {});
  return;
}
Object.assign(process.env, {
  DATABASE_URL: DB, DEV_MODE: '1', LINE_DRY_RUN: '1', LINE_CHANNEL_SECRET: 'test-secret',
  CRON_SECRET: 'cron-secret', UPLOAD_DIR: fs.mkdtempSync(path.join(require('os').tmpdir(), 'qc-up-')),
});

const psql = (args) => execFileSync('psql', [DB, '-q', '-v', 'ON_ERROR_STOP=1', ...args], { stdio: 'pipe' });
const root = path.join(__dirname, '..');
psql(['-c', 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;']);
psql(['-f', path.join(root, 'db/schema.sql')]);
psql(['-f', path.join(root, 'db/seed-demo.sql')]);

const app = require('../src/server');
const db = require('../src/db');
const line = require('../src/line');
const settings = require('../src/settings');
const { ymd } = require('../src/util');

let server, base;
const PHOTO = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
const day = ymd().slice(5).replace('-', '');
const SHIP = (n) => `S-${day}-0${n}`;
// 出貨單沒有車號，檢測、回報、調整時由填表人選擇
const TRUCK = (n) => ['KLA-1234', 'KLA-5678', 'KLB-2468'][n % 3];
const LOAD = (n) => ({ ship_no: SHIP(n), truck_no: TRUCK(n) });

async function api(user, method, url, body) {
  const res = await fetch(base + url, {
    method, headers: { 'X-Dev-User': user, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  return { status: res.status, data };
}
async function photo(user, type, tag) {
  const fd = new FormData();
  fd.append('photo', new Blob([PHOTO], { type: 'image/jpeg' }), 'a.jpg');
  fd.append('record_type', type); if (tag) fd.append('tag', tag);
  const r = await fetch(base + '/api/photos', { method: 'POST', headers: { 'X-Dev-User': user }, body: fd });
  assert.equal(r.status, 200);
  return (await r.json()).id;
}
async function webhook(events) {
  const body = JSON.stringify({ destination: 'x', events });
  const sig = crypto.createHmac('sha256', 'test-secret').update(body).digest('base64');
  const r = await fetch(base + '/webhook/line', { method: 'POST', headers: { 'X-Line-Signature': sig, 'Content-Type': 'application/json' }, body });
  await new Promise((ok) => setTimeout(ok, 150)); // 事件在回應後處理
  return r.status;
}
const postback = (uid, data, src = { type: 'group', groupId: 'G1', userId: uid }) =>
  webhook([{ type: 'postback', replyToken: 'rt', source: src, postback: { data } }]);
const lastSent = (pred) => [...line.sent].reverse().find(pred);
const sentTo = (to) => line.sent.filter((m) => m.body?.to === to);

test.before(async () => {
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  // 綁定所有示意員工（LINE userId = U-員工編號）
  await db.query(`INSERT INTO line_binding(line_user_id, emp_no, status) SELECT 'U-' || emp_no, emp_no, 'active' FROM employee`);
  await settings.set('alertGroupId', 'G1', 'M001');
});
test.after(async () => { server.close(); await db.pool.end(); });

test('判定規則', () => {
  const { judgeInspection, slumpTolerance } = require('../public/shared/rules');
  assert.equal(slumpTolerance(4), 1.5); assert.equal(slumpTolerance(5), 1.5);
  assert.equal(slumpTolerance(8), 2.5); assert.equal(slumpTolerance(15), 4);
  assert.equal(judgeInspection({ slumpDesign: 15, slumpActual: 19, tempC: 30, chloride: 0.1 }).pass, true);
  assert.equal(judgeInspection({ slumpDesign: 15, slumpActual: 19.5, tempC: 30, chloride: 0.1 }).pass, false);
  assert.equal(judgeInspection({ slumpDesign: 15, slumpActual: 15, tempC: 32.5, chloride: 0.1 }).pass, false);
  assert.equal(judgeInspection({ slumpDesign: 15, slumpActual: 15, tempC: 30, chloride: 0.16 }).pass, false);
  assert.equal(judgeInspection({ isRc: false, slumpDesign: 4, slumpActual: 4, tempC: 30, chloride: 0.2 }).pass, true);
  assert.equal(judgeInspection({ isScc: true, flowDesign: 600, flowActual: 680, tempC: 30, chloride: 0.1 }).pass, false);
  assert.equal(judgeInspection({ isScc: true, flowDesign: 600, flowActual: 670, tempC: 30, chloride: 0.1 }).pass, true);
});

test('身分綁定：加入好友 → 輸入員工編號 → 後台核准', async () => {
  await db.query(`INSERT INTO employee(emp_no, name, role) VALUES ('Q099', '新進品管', 'qc')`);
  await webhook([{ type: 'follow', replyToken: 'r1', source: { type: 'user', userId: 'U-new' } }]);
  assert.match(lastSent((m) => m.url.endsWith('/reply')).body.messages[0].text, /員工編號/);
  let me = await fetch(base + '/api/me', { headers: { 'X-Dev-User': 'nobody' } });
  assert.equal((await me.json()).bound, false);

  await webhook([{ type: 'message', replyToken: 'r2', source: { type: 'user', userId: 'U-new' }, message: { type: 'text', text: 'q099' } }]);
  assert.match(lastSent((m) => m.url.endsWith('/reply')).body.messages[0].text, /待後台核准/);
  const b = await db.one(`SELECT * FROM line_binding WHERE line_user_id = 'U-new'`);
  assert.equal(b.status, 'pending');
  // 非管理者不可核准
  assert.equal((await api('Q001', 'POST', '/api/admin/bindings/U-new/approve')).status, 403);
  assert.equal((await api('M001', 'POST', '/api/admin/bindings/U-new/approve')).status, 200);
  assert.equal((await db.one(`SELECT status FROM line_binding WHERE line_user_id = 'U-new'`)).status, 'active');
  assert.ok(sentTo('U-new').length, '核准後通知員工');
});

test('Webhook 簽章錯誤時拒絕', async () => {
  const r = await fetch(base + '/webhook/line', { method: 'POST', headers: { 'X-Line-Signature': 'bad' }, body: '{}' });
  assert.equal(r.status, 401);
});

let insp1, report2, adj, comp;

test('步驟 1：品管出廠檢測，實測坍度超出允差 → 待決定並通知群組', async () => {
  const p1 = await photo('Q001', 'inspection', '坍度試驗');
  // 未附照片不可送出
  let r = await api('Q001', 'POST', '/api/inspections', { ...LOAD(150), slump_actual: 21, temp_c: 28, chloride: 0.05 });
  assert.equal(r.status, 400);
  // 司機不能做出廠檢測
  r = await api('V001', 'POST', '/api/inspections', { ...LOAD(150), slump_actual: 21, temp_c: 28, chloride: 0.05, photo_ids: [p1] });
  assert.equal(r.status, 403);
  r = await api('Q001', 'POST', '/api/inspections', { ...LOAD(150), slump_actual: 21, temp_c: 28, chloride: 0.05, photo_ids: [p1] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  insp1 = r.data;
  assert.equal(insp1.result, '待決定');
  assert.equal(insp1.slump_design, 15); // 由配比 280-15 帶入
  const card = lastSent((m) => m.body?.to === 'G1');
  assert.match(card.body.messages[0].altText, /不合格/);
  // 送出確認：liff.sendMessages → 回覆訊息（不計費）
  await webhook([{ type: 'message', replyToken: 'r3', source: { type: 'user', userId: 'U-Q001' },
    message: { type: 'text', text: `已送出出廠檢測 ${SHIP(150)}（#${insp1.id}）` } }]);
  assert.match(lastSent((m) => m.url.endsWith('/reply')).body.messages[0].text, /不合格.*不得出車/s);
});

test('步驟 2：品管主管在群組按「退回」（非主管按下無效、不可重複決定）', async () => {
  await postback('U-D001', `a=decide&id=${insp1.id}&v=退回`);
  assert.match(lastSent((m) => m.url.endsWith('/reply')).body.messages[0].text, /只有品管主管/);
  await postback('U-M001', `a=decide&id=${insp1.id}&v=退回`);
  const r = await db.one('SELECT * FROM qc_inspection WHERE id = $1', [insp1.id]);
  assert.equal(r.result, '退回'); assert.equal(r.decided_by, 'M001');
  assert.ok(sentTo('U-Q001').length, '通知送檢品管人員');
  assert.ok(sentTo('U-X001').length, '通知拌合人員');
  await postback('U-M002', `a=decide&id=${insp1.id}&v=放行`);
  assert.match(lastSent((m) => m.url.endsWith('/reply')).body.messages[0].text, /已由 王經理 決定為「退回」/);
});

test('步驟 3：調度按「已安排補車」→ 通知品管人員與司機', async () => {
  const before = sentTo('U-V001').length;
  await postback('U-D001', `a=resupply&id=${insp1.id}`);
  assert.equal((await db.one('SELECT dispatch_by FROM qc_inspection WHERE id=$1', [insp1.id])).dispatch_by, 'D001');
  assert.ok(sentTo('U-V001').length > before, '通知司機');
});

test('步驟 4、5：拌合人員登錄調整 → 品管重新檢測合格', async () => {
  let r = await api('X001', 'POST', `/api/inspections/${insp1.id}/mixer-adjust`, { note: '減少用水量 5 L/m³' });
  assert.equal(r.status, 200);
  const p = await photo('Q001', 'inspection');
  r = await api('Q001', 'POST', '/api/inspections', { ...LOAD(150), retest_of: insp1.id, slump_actual: 16, temp_c: 28, chloride: 0.05, photo_ids: [p] });
  assert.equal(r.status, 200); assert.equal(r.data.result, '合格'); assert.equal(r.data.retest_of, insp1.id);
});

test('同一車不可重複檢測；退回只能重新檢測一次；他人無法查到判定數據', async () => {
  const p = await photo('Q001', 'inspection');
  // 已有紀錄的出貨單不可再送一筆首次檢測
  let r = await api('Q001', 'POST', '/api/inspections', { ...LOAD(150), slump_actual: 15, temp_c: 28, chloride: 0.05, photo_ids: [p] });
  assert.equal(r.status, 409); assert.match(r.data.error, /重新檢測|不可重複/);
  // 同一筆退回不可重新檢測兩次
  r = await api('Q002', 'POST', '/api/inspections', { ...LOAD(150), retest_of: insp1.id, slump_actual: 15, temp_c: 28, chloride: 0.05, photo_ids: [p] });
  assert.equal(r.status, 409);
  // 別人輸入「已送出出廠檢測 #編號」不會取得判定內容
  await webhook([{ type: 'message', replyToken: 'r9', source: { type: 'user', userId: 'U-V001' },
    message: { type: 'text', text: `已送出出廠檢測 X（#${insp1.id}）` } }]);
  assert.equal(lastSent((m) => m.url.endsWith('/reply')).body.messages[0].text, '查無紀錄');
});

test('司機看得到今日所有出貨單；設定值須通過檢查', async () => {
  const mine = await api('V001', 'GET', '/api/shipments?date=2000-01-01');
  assert.equal(mine.status, 200); assert.ok(mine.data.length > 0, '司機不能改查其他日期');
  assert.equal(mine.data.length, 16, '出貨單沒有車號，列出當日全部'); assert.ok(mine.data.every((s) => s.ship_date === ymd()));
  const bad = await api('M001', 'PUT', '/api/admin/settings/standards', { value: { slumpTiers: [], flowTol: 75, tempMax: 32, chlorideMaxRC: 0.15, chlorideMaxPlain: 0.3 } });
  assert.equal(bad.status, 400);
  assert.equal((await api('M001', 'PUT', '/api/admin/settings/majorFailCount', { value: 0 })).status, 400);
  assert.equal((await api('M001', 'PUT', '/api/admin/settings/deputies', { value: ['NOPE'] })).status, 400);
});

test('步驟 6：司機回報工地要求加水（須附照片與要求人）', async () => {
  let r = await api('V001', 'POST', '/api/site-reports', { ...LOAD(150), pour_location: '3F 樓板', category: '要求加水', description: '工地要求加水' });
  assert.equal(r.status, 400);
  const p = await photo('V001', 'site_report');
  r = await api('V001', 'POST', '/api/site-reports', { ...LOAD(150), pour_location: '3F 樓板', category: '要求加水', water_requester: '工地主任 林先生', description: '工地要求加水', photo_ids: [p] });
  assert.equal(r.status, 200);
  // 司機只能回報自己的車輛（KLA-5678 為 V002），且必須選車號
  r = await api('V001', 'POST', '/api/site-reports', { ...LOAD(151), pour_location: '1F', category: '正常' });
  assert.equal(r.status, 403);
  r = await api('V001', 'POST', '/api/site-reports', { ship_no: SHIP(151), pour_location: '1F', category: '正常' });
  assert.equal(r.status, 400); assert.match(r.data.error, /請選擇車號/);
  // 同一張出貨單：司機看不到別台車的檢測
  assert.equal((await api('V002', 'GET', `/api/shipments/${SHIP(150)}`)).data.inspections.length, 0);
  assert.equal((await api('V002', 'GET', `/api/inspections/${insp1.id}`)).status, 403);
  assert.equal((await api('V001', 'GET', `/api/shipments/${SHIP(150)}`)).data.inspections.length, 2);
});

test('步驟 7：司機回報到場坍度不符', async () => {
  const r = await api('V001', 'POST', '/api/site-reports', { ...LOAD(153), pour_location: 'B1 筏基', category: '坍度不符', field_slump: 9, description: '到場坍度偏低' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  report2 = r.data;
  assert.match(lastSent((m) => m.body?.to === 'G1').body.messages[0].altText, /坍度不符/);
});

test('步驟 8：業務提出坍度調整申請（買方要求須改走客訴）', async () => {
  let r = await api('S001', 'POST', '/api/adjusts', { ...LOAD(153), site_report_id: report2.id, field_slump: 9, source: '監造', reason: '坍度損失', target_slump: 15, note: 'x' });
  assert.equal(r.status, 422);
  r = await api('V001', 'POST', '/api/adjusts', { ...LOAD(153), field_slump: 9, source: '司機回報', reason: '坍度損失', target_slump: 15, note: 'x' });
  assert.equal(r.status, 403);
  r = await api('S001', 'POST', '/api/adjusts', { ...LOAD(153), site_report_id: report2.id, field_slump: 9, source: '業務判斷', reason: '坍度損失', target_slump: 15, suggest_method: '現場加強塑劑', note: '等候 40 分鐘坍度損失' });
  assert.equal(r.status, 200); adj = r.data; assert.equal(adj.status, '待認可');
  // 未認可前不得執行
  r = await api('X001', 'POST', `/api/adjusts/${adj.id}/execute`, { method: '現場加強塑劑', dose_l: 1, after_slump: 15 });
  assert.equal(r.status, 409);
});

test('步驟 9：品管主管認可；代理人名單外不可認可', async () => {
  await postback('U-Q002', `a=adjust&id=${adj.id}&v=認可`);
  assert.equal((await db.one('SELECT status FROM slump_adjust WHERE id=$1', [adj.id])).status, '待認可');
  await settings.set('deputies', ['Q002'], 'M001');
  await postback('U-Q002', `a=adjust&id=${adj.id}&v=認可`);
  const a = await db.one('SELECT * FROM slump_adjust WHERE id=$1', [adj.id]);
  assert.equal(a.status, '已認可'); assert.equal(a.approved_by, 'Q002');
});

test('步驟 10：拌合人員執行調整（藥劑上限、至少填坍度或照片）', async () => {
  let r = await api('X001', 'POST', `/api/adjusts/${adj.id}/execute`, { method: '現場加強塑劑', dose_l: 9, after_slump: 15 });
  assert.equal(r.status, 400); assert.match(r.data.error, /上限/);
  r = await api('X001', 'POST', `/api/adjusts/${adj.id}/execute`, { method: '現場加強塑劑', dose_l: 1.5 });
  assert.equal(r.status, 400);
  r = await api('X001', 'POST', `/api/adjusts/${adj.id}/execute`, { method: '現場加強塑劑', dose_l: 1.5, after_slump: 14.5 });
  assert.equal(r.status, 200); assert.equal(r.data.status, '已執行');
  assert.ok(sentTo('U-S001').length, '通知申請人');
});

test('步驟 11、12：業務把現場回報轉成客訴 → 主管指派 → 處理 → 覆核結案', async () => {
  const sr = await db.one(`SELECT id FROM site_report WHERE category = '要求加水'`);
  let r = await api('S001', 'POST', '/api/complaints', { from_site_report: sr.id, complainant: '林主任', category: '現場加水', description: '業主質疑強度' });
  assert.equal(r.status, 200, JSON.stringify(r.data)); comp = r.data;
  assert.match(comp.complaint_no, /^C-\d{8}-001$/);
  assert.ok(sentTo('U-E001').length, '重大異常通知高層');
  const detail = await api('S001', 'GET', `/api/complaints/${comp.id}`);
  assert.equal(detail.data.outgoing.length, 2, '帶出出廠檢測數據');
  assert.ok(detail.data.photos.length >= 1, '沿用現場照片');

  assert.equal((await api('Q001', 'POST', `/api/complaints/${comp.id}/assign`, { handler: 'Q002' })).status, 403);
  assert.equal((await api('M001', 'POST', `/api/complaints/${comp.id}/assign`, { handler: 'Q002' })).status, 200);
  assert.equal((await api('M001', 'POST', `/api/complaints/${comp.id}/close`)).status, 409);
  assert.equal((await api('Q002', 'POST', `/api/complaints/${comp.id}/note`, { note: '已至現場鑽心取樣' })).data.status, '處理中');
  assert.equal((await api('Q002', 'POST', `/api/complaints/${comp.id}/review`, { note: '試體強度合格' })).data.status, '待覆核');
  r = await api('M001', 'POST', `/api/complaints/${comp.id}/close`);
  assert.equal(r.data.status, '結案'); assert.ok(r.data.closed_date);
});

test('步驟 13：高層主管查看經營彙總；每日不合格達 2 車通知高層', async () => {
  const p = await photo('Q001', 'inspection');
  await api('Q001', 'POST', '/api/inspections', { ...LOAD(154), slump_actual: 15, temp_c: 35, chloride: 0.05, photo_ids: [p] });
  assert.ok(line.sent.some((m) => m.body?.to === 'U-E001' && /不合格達 2 車/.test(m.body.messages[0].altText)));
  const r = await api('E001', 'GET', '/api/summary');
  assert.equal(r.status, 200); assert.equal(r.data.daily.fails, 2);
  assert.equal((await api('V001', 'GET', '/api/summary')).status, 403);
});

test('紀錄不可刪除，只能作廢；作廢留紀錄', async () => {
  await assert.rejects(db.query('DELETE FROM qc_inspection WHERE id = $1', [insp1.id]), /不可刪除/);
  assert.equal((await api('M001', 'POST', '/api/admin/void', { table: 'qc_inspection', id: insp1.id })).status, 400);
  assert.equal((await api('M001', 'POST', '/api/admin/void', { table: 'qc_inspection', id: insp1.id, reason: '登錄錯誤' })).status, 200);
  const log = await api('M001', 'GET', `/api/admin/audit?table=qc_inspection&id=${insp1.id}`);
  assert.deepEqual(log.data.map((l) => l.action).sort(), ['decide', 'insert', 'mixer_adjust', 'resupply', 'void']);
});

async function importXlsx(rows, header = ['單號', '日期', '客戶代號', '客戶簡稱', '訂單單號', '配比代號', '強度代號', '送貨地址', '坍度', '骨材', '數量']) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Sheet1');
  ws.addRow(header); rows.forEach((x) => ws.addRow(x));
  const fd = new FormData(); fd.append('file', new Blob([await wb.xlsx.writeBuffer()]), 'a.xlsx');
  return (await fetch(base + '/api/admin/shipments/import', { method: 'POST', headers: { 'X-Dev-User': 'D001' }, body: fd })).json();
}

test('後台：查詢、統計、Excel 匯出、出貨單匯入、推播用量', async () => {
  const q = await api('M001', 'GET', '/api/admin/query/inspection');
  assert.equal(q.status, 200); assert.ok(q.data.length >= 2);
  assert.equal((await api('V001', 'GET', '/api/admin/query/inspection')).status, 403);
  const st = await api('E001', 'GET', '/api/admin/stats');
  assert.equal(st.status, 200); assert.ok(st.data.byMix.length);
  const x = await fetch(base + '/api/admin/export/complaint', { headers: { 'X-Dev-User': 'M001' } });
  assert.equal(x.status, 200); assert.ok((await x.arrayBuffer()).byteLength > 1000);

  const imp = await importXlsx([
    ['SHT001', '2026/12/23', '99900001 ', '測試營造', 'OR001', '280-15', '280  II', '測試工地 0900000000', '17', '20', 0],
    ['SHT002', '2026/12/23', '99900001', '測試營造', 'OR001', 'NO-MIX', '210', '測試工地', '17', '20', 0],
    ['SHT003', '12/23', '99900001', '測試營造', 'OR001', '280-15', '280', '測試工地', '17', '20', 0],
    ['SHT004', '2026/12/23', '99900002', '', 'OR001', '280-15', '280', '測試工地', '17', '20', 0],
    ['SHT005', '2026/12/23', '99900003', '不應建立', 'OR001', '280-15', '280', '測試工地', '99', '20', 0],
    ['SHT006', '2026/12/23', 'C001', '別的名稱', 'OR001', '350-SCC', '350', '台中市北屯區', '60', '20', 12],
    // Excel 會把配比代號 8404-2 轉成日期（8404 年 2 月）
    ['SHT007', '2026/12/23', '99900001', '測試營造', 'OR001', new Date(Date.UTC(8404, 1, 1)), '280', '測試工地', '20', '19', 0],
  ]);
  assert.equal(imp.ok, 2, JSON.stringify(imp));
  assert.deepEqual(imp.customers, [{ code: '99900001', name: '測試營造' }]);
  const err = Object.fromEntries(imp.errors.map((e) => [e.ship_no, e.error]));
  assert.match(err.SHT002, /配比代號 NO-MIX 不在主檔中/);
  assert.match(err.SHT003, /日期「12\/23」格式不正確/);
  assert.match(err.SHT004, /請填客戶簡稱/);
  assert.match(err.SHT005, /坍度「99」不正確/);
  assert.match(err.SHT007, /配比代號 8404-2 不在主檔中/);
  assert.equal(await db.one(`SELECT 1 FROM customer WHERE code = '99900003'`), null, '失敗的列不留下新客戶');
  assert.equal((await db.one(`SELECT name FROM customer WHERE code = 'C001'`)).name, '大成營造', '不覆寫既有客戶名稱');
  const s1 = (await api('M001', 'GET', '/api/shipments/SHT001')).data.shipment;
  assert.equal(s1.slump_design, 17, '訂單坍度優先於配比主檔'); assert.equal(s1.strength, '280 II');
  assert.equal(s1.customer_code, '99900001'); assert.equal(s1.site_name, '測試工地 0900000000');
  const s6 = (await api('M001', 'GET', '/api/shipments/SHT006')).data.shipment;
  assert.equal(s6.slump_design, null); assert.equal(s6.site_code, 'W001', '地址與工地主檔相同時連到該工地');
  // 舊範本缺少必要欄位時整份拒絕
  assert.match((await importXlsx([], ['出貨單號', '日期'])).error, /找不到欄位「單號」/);
  assert.equal((await fetch(base + '/api/admin/shipments/template.xlsx', { headers: { 'X-Dev-User': 'M001' } })).status, 200);

  const u = await api('M001', 'GET', '/api/admin/push-usage');
  assert.ok(u.data.total > 0);
});

test('定時工作：彙總、逾期提醒、週報（需 X-Cron-Secret）', async () => {
  assert.equal((await fetch(base + '/cron/daily-summary', { method: 'POST' })).status, 403);
  const h = { method: 'POST', headers: { 'X-Cron-Secret': 'cron-secret' } };
  assert.equal((await (await fetch(base + '/cron/daily-summary', h)).json()).sent, 2);
  // 製造一筆逾期客訴
  const r = await api('S001', 'POST', '/api/complaints', { ship_nos: [SHIP(155)], complainant: 'A', category: '裂縫', description: '裂縫' });
  await api('M001', 'POST', `/api/complaints/${r.data.id}/assign`, { handler: 'Q001' });
  await db.query(`UPDATE complaint SET last_update_at = now() - interval '4 days' WHERE id = $1`, [r.data.id]);
  assert.equal((await (await fetch(base + '/cron/complaint-overdue', h)).json()).overdue, 1);
  assert.equal((await (await fetch(base + '/cron/weekly-report', h)).json()).sent, 2);
});

test('主管電話決定：補登待決定紀錄 → 主管在 LINE 確認', async () => {
  const p = await photo('Q001', 'inspection');
  let r = await api('Q001', 'POST', '/api/inspections', { ...LOAD(158), slump_actual: 15, temp_c: 35, chloride: 0.05, photo_ids: [p] });
  assert.equal(r.status, 200); assert.equal(r.data.result, '待決定');
  const id = r.data.id;
  const t = (min) => new Date(Date.now() + min * 60_000).toISOString();
  const body = { value: '放行', decided_by: 'M001', decided_at: t(-1), reason: '網路中斷' };
  // 檢查：決定時間不可晚於現在、不可早於檢測、原因必填、決定者須為品管主管、司機不可補登
  assert.equal((await api('Q001', 'POST', `/api/inspections/${id}/phone-decision`, { ...body, decided_at: t(30) })).status, 400);
  assert.equal((await api('Q001', 'POST', `/api/inspections/${id}/phone-decision`, { ...body, decided_at: t(-60) })).status, 400);
  assert.equal((await api('Q001', 'POST', `/api/inspections/${id}/phone-decision`, { ...body, reason: '' })).status, 400);
  assert.equal((await api('Q001', 'POST', `/api/inspections/${id}/phone-decision`, { ...body, reason: '其他' })).status, 400);
  assert.equal((await api('Q001', 'POST', `/api/inspections/${id}/phone-decision`, { ...body, decided_by: 'Q002' })).status, 400);
  assert.equal((await api('V001', 'POST', `/api/inspections/${id}/phone-decision`, body)).status, 403);

  const before = sentTo('U-M001').length;
  r = await api('Q001', 'POST', `/api/inspections/${id}/phone-decision`, body);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.result, '放行'); assert.equal(r.data.decide_channel, '電話');
  assert.equal(r.data.decided_by, 'M001'); assert.equal(r.data.phone_recorded_by, 'Q001'); assert.equal(r.data.phone_confirmed_at, null);
  assert.match(lastSent((m) => m.body?.to === 'G1').body.messages[0].altText, /電話決定補登/);
  assert.ok(sentTo('U-M001').length > before, '請主管確認');
  // 已決定：LINE 按鈕與重複補登都拒絕
  await postback('U-M002', `a=decide&id=${id}&v=退回`);
  assert.match(lastSent((m) => m.url.endsWith('/reply')).body.messages[0].text, /王經理 決定為「放行」（電話）/);
  assert.equal((await api('Q001', 'POST', `/api/inspections/${id}/phone-decision`, body)).status, 409);
  // 主管待辦有這筆；只有本人可確認
  const todo = await api('M001', 'GET', '/api/todo');
  assert.ok(todo.data.some((g) => g.type === 'phone' && g.rows.some((x) => x.id === id)));
  assert.equal((await api('M002', 'POST', `/api/inspections/${id}/phone-confirm`)).status, 403);
  await postback('U-M001', `a=phoneok&id=${id}`, { type: 'user', userId: 'U-M001' });
  assert.match(lastSent((m) => m.url.endsWith('/reply')).body.messages[0].text, /已確認/);
  const row = await db.one('SELECT phone_confirmed_by FROM qc_inspection WHERE id = $1', [id]);
  assert.equal(row.phone_confirmed_by, 'M001');
  const log = await api('M001', 'GET', `/api/admin/audit?table=qc_inspection&id=${id}`);
  assert.ok(['phone_decide', 'phone_confirm'].every((a) => log.data.some((l) => l.action === a)));
});

test('出廠檢測事後補登：實際檢測時間、隨附電話決定、主管本人補登即確認', async () => {
  const p1 = await photo('Q001', 'inspection');
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  const base = { slump_actual: 15, temp_c: 35, chloride: 0.05, late_entry: true };
  // 電話決定只能隨補登送出；補登超過 7 天不收
  assert.equal((await api('Q001', 'POST', '/api/inspections', { ...base, late_entry: false, ...LOAD(160), photo_ids: [p1],
    phone_decision: { value: '退回', decided_by: 'M001', decided_at: ago(1), reason: '系統故障' } })).status, 400);
  assert.equal((await api('Q001', 'POST', '/api/inspections', { ...base, ...LOAD(160), photo_ids: [p1], occurred_at: ago(8 * 1440) })).status, 400);

  const r = await api('Q001', 'POST', '/api/inspections', { ...base, ...LOAD(160), photo_ids: [p1], occurred_at: ago(120),
    phone_decision: { value: '退回', decided_by: 'M001', decided_at: ago(110), reason: '系統故障' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.late_entry, true); assert.equal(r.data.result, '退回'); assert.equal(r.data.decide_channel, '電話');
  assert.ok(Math.abs(new Date(r.data.created_at) - new Date(ago(120))) < 5000, 'created_at 為實際檢測時間');
  assert.ok(r.data.entered_at);
  assert.ok(sentTo('U-X001').some((m) => /退回調整/.test(m.body.messages[0].altText)), '退回仍通知拌合人員');
  // 查詢可篩出電話決定待確認
  const q = await api('M001', 'GET', '/api/admin/query/inspection?phone=pending');
  assert.ok(q.data.some((x) => x.id === r.data.id && x.decide_channel === '電話（待確認）'));

  // 品管主管本人補登：直接完成確認、不再推播確認請求
  const pending = await api('Q001', 'POST', '/api/inspections', { slump_actual: 8, temp_c: 35, chloride: 0.05, ...LOAD(157), photo_ids: [await photo('Q001', 'inspection')] });
  const before = line.sent.length;
  const self = await api('M001', 'POST', `/api/inspections/${pending.data.id}/phone-decision`,
    { value: '放行', decided_by: 'M001', decided_at: new Date().toISOString(), reason: '主管無法使用 LINE' });
  assert.equal(self.status, 200); assert.equal(self.data.phone_confirmed_by, 'M001');
  assert.ok(!line.sent.slice(before).some((m) => /請確認電話決定/.test(m.body?.messages?.[0]?.altText || '')));
});

test('一張出貨單多車：不同車可各自檢測，同車再載須勾選下一車次', async () => {
  const body = async (truck, extra = {}) => ({ ship_no: SHIP(165), truck_no: truck, slump_actual: 15, temp_c: 28, chloride: 0.05, photo_ids: [await photo('Q001', 'inspection')], ...extra });
  const send = (b) => api('Q001', 'POST', '/api/inspections', b);
  assert.equal((await send(await body(''))).status, 400);
  assert.match((await send(await body('NO-SUCH'))).data.error, /車號 NO-SUCH 不在主檔中/);
  const before = (await api('M001', 'GET', '/api/summary')).data.daily;
  const a = await send(await body('KLA-1234')); assert.equal(a.status, 200, JSON.stringify(a.data)); assert.equal(a.data.trip_no, 1);
  const b = await send(await body('KLA-5678')); assert.equal(b.status, 200, JSON.stringify(b.data));
  const again = await send(await body('KLA-1234')); assert.equal(again.status, 409); assert.match(again.data.error, /下一車次/);
  const trip2 = await body('KLA-1234', { new_trip: true });
  const c = await send(trip2); assert.equal(c.status, 200); assert.equal(c.data.trip_no, 2);
  // 離線補送重複送出同一筆（照片相同）不可變成第 3 車次
  const dup = await send(trip2); assert.equal(dup.status, 409); assert.match(dup.data.error, /已送出過/);
  // 待決定時不可用下一車次略過；重新檢測沿用車號與車次
  const d = await send(await body('KLA-1234', { new_trip: true, temp_c: 35 })); assert.equal(d.data.result, '待決定');
  assert.equal((await send(await body('KLA-1234', { new_trip: true }))).status, 409);
  await api('M001', 'POST', `/api/inspections/${d.data.id}/decide`, { value: '退回' });
  const e = await send(await body('KLA-5678', { retest_of: d.data.id }));
  assert.equal(e.status, 200, JSON.stringify(e.data)); assert.equal(e.data.truck_no, 'KLA-1234'); assert.equal(e.data.trip_no, 3);
  const s = (await api('M001', 'GET', '/api/summary')).data.daily;
  assert.equal(s.trucks - before.trucks, 4); assert.equal(s.inspections - before.inspections, 5); assert.equal(s.fails - before.fails, 1);
  const q = await api('M001', 'GET', `/api/admin/query/inspection?ship_no=${SHIP(165)}&truck_no=KLA-5678&site=${encodeURIComponent('永福')}`);
  assert.equal(q.data.length, 1);
});
