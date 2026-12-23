// 網頁後台 API（/api/admin/*）：綁定核准、主檔、出貨單匯入、查詢、統計、匯出、作廢、設定
const express = require('express');
const multer = require('multer');
const ExcelJS = require('exceljs');
const db = require('../db');
const line = require('../line');
const audit = require('../audit');
const settings = require('../settings');
const { requireUser, httpError } = require('../auth');
const { asyncH, ymd, ROLE_NAMES } = require('../util');
const { shipmentBundle } = require('./api');
const { getShipment } = require('../services/common');
const reports = require('../services/reports');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const viewer = requireUser('qc_manager', 'executive', 'admin');
const manager = requireUser('qc_manager', 'admin');
const admin = requireUser('admin');

// ── 綁定核准 ──
router.get('/api/admin/bindings', admin, asyncH(async (req, res) => {
  res.json(await db.many(
    `SELECT b.*, e.name, e.role FROM line_binding b LEFT JOIN employee e ON e.emp_no = b.emp_no
      ORDER BY (b.status = 'pending') DESC, b.requested_at DESC LIMIT 500`));
}));
router.post('/api/admin/bindings/:uid/:action', admin, asyncH(async (req, res) => {
  const { uid, action } = req.params;
  const b = await db.one(`SELECT b.*, e.name, e.role FROM line_binding b JOIN employee e ON e.emp_no = b.emp_no
    WHERE b.line_user_id = $1`, [uid]);
  if (!b) throw httpError(404, '查無綁定申請');
  if (action === 'approve') {
    await db.tx(async (q) => {
      // 同一員工只能有一個有效綁定（換手機時舊綁定自動解除）
      await q.query(`UPDATE line_binding SET status = 'revoked' WHERE emp_no = $1 AND status = 'active' AND line_user_id <> $2`, [b.emp_no, uid]);
      await q.query(`UPDATE line_binding SET status = 'active', approved_by = $2, approved_at = now() WHERE line_user_id = $1`, [uid, req.user.emp_no]);
      await audit.log(q, { table: 'line_binding', id: uid, action: 'approve', actor: req.user.emp_no, after: { emp_no: b.emp_no } });
    });
    await line.linkRoleMenu(uid, b.role);
    await line.push(uid, { type: 'text', text: `${b.name} 您好，您的身分是「${ROLE_NAMES[b.role]}」。請點下方選單開始作業。` }, { event: 'bind_approved' });
  } else if (action === 'reject' || action === 'revoke') {
    await db.query(`UPDATE line_binding SET status = $2 WHERE line_user_id = $1`, [uid, action === 'reject' ? 'rejected' : 'revoked']);
    await audit.log(null, { table: 'line_binding', id: uid, action, actor: req.user.emp_no, before: { status: b.status } });
    await line.richMenu.unlink(uid).catch(() => {});
  } else throw httpError(400, '未知的操作');
  res.json({ ok: true });
}));

// ── 主檔維護（停用而不刪除） ──
const MASTERS = {
  employee: { pk: 'emp_no', cols: ['emp_no', 'name', 'role', 'is_admin', 'phone', 'active'], order: 'role, emp_no' },
  customer: { pk: 'code', cols: ['code', 'name', 'sales_emp_no', 'active'], order: 'code' },
  site: { pk: 'code', cols: ['code', 'name', 'customer_code', 'address', 'temp_max', 'active'], order: 'code' },
  truck: { pk: 'truck_no', cols: ['truck_no', 'driver_emp_no', 'active'], order: 'truck_no' },
  mix_design: { pk: 'code', cols: ['code', 'strength', 'slump_design', 'is_scc', 'flow_design', 'is_rc', 'note', 'active'], order: 'code' },
};
router.get('/api/admin/master/:type', viewer, asyncH(async (req, res) => {
  const m = MASTERS[req.params.type];
  if (!m) throw httpError(404, '未知主檔');
  res.json(await db.many(`SELECT * FROM ${req.params.type} ORDER BY ${m.order}`));
}));
router.put('/api/admin/master/:type', admin, asyncH(async (req, res) => {
  const t = req.params.type; const m = MASTERS[t];
  if (!m) throw httpError(404, '未知主檔');
  const row = {};
  for (const c of m.cols) if (c in req.body) row[c] = req.body[c] === '' ? null : req.body[c];
  if (!row[m.pk]) throw httpError(400, `請填寫 ${m.pk}`);
  if (t === 'employee' && row.role && !ROLE_NAMES[row.role]) throw httpError(400, '身分不正確');
  const before = await db.one(`SELECT * FROM ${t} WHERE ${m.pk} = $1`, [row[m.pk]]);
  const cols = Object.keys(row);
  const r = await db.one(
    `INSERT INTO ${t}(${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')})
     ON CONFLICT (${m.pk}) DO UPDATE SET ${cols.filter((c) => c !== m.pk).map((c) => `${c} = EXCLUDED.${c}`).join(', ') || `${m.pk} = EXCLUDED.${m.pk}`}
     RETURNING *`, cols.map((c) => row[c]));
  await audit.log(null, { table: t, id: row[m.pk], action: before ? 'update' : 'insert', actor: req.user.emp_no, before, after: r });
  // 員工身分變更時，重新連結圖文選單
  if (t === 'employee' && before && (before.role !== r.role || before.active !== r.active)) {
    const b = await db.one(`SELECT line_user_id FROM line_binding WHERE emp_no = $1 AND status = 'active'`, [r.emp_no]);
    if (b) {
      if (!r.active) {
        await db.query(`UPDATE line_binding SET status = 'revoked' WHERE line_user_id = $1`, [b.line_user_id]);
        await line.richMenu.unlink(b.line_user_id).catch(() => {});
      } else await line.linkRoleMenu(b.line_user_id, r.role);
    }
  }
  res.json(r);
}));

// ── 出貨單：匯入 Excel／逐筆建立 ──
// 欄位依 ERP 匯出的出貨清單；一張單號可出多車，車號於檢測、回報時選擇
const SHIP_COLS = [
  ['ship_no', '單號', 1], ['ship_date', '日期', 1], ['customer_code', '客戶代號', 1], ['customer_name', '客戶簡稱'],
  ['order_no', '訂單單號'], ['mix_code', '配比代號', 1], ['strength', '強度代號'], ['address', '送貨地址', 1],
  ['slump_design', '坍度'], ['agg_size', '骨材'], ['volume_m3', '數量'],
];
const SHIP_WIDTHS = { ship_no: 15, customer_name: 16, order_no: 15, address: 50 };
router.get('/api/admin/shipments/template.xlsx', viewer, asyncH(async (req, res) => {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('出貨清單');
  // 除數量外都設為文字格式，避免 Excel 把配比代號 8404-2 變成日期、吃掉代號前面的 0
  ws.columns = SHIP_COLS.map(([k, h]) => ({ header: h, key: k, width: SHIP_WIDTHS[k] || 12,
    style: { numFmt: k === 'volume_m3' ? '#,##0' : '@' } }));
  ws.addRow({ ship_no: `SH${ymd().slice(2).replace(/-/g, '')}001`, ship_date: ymd().replace(/-/g, '/'), customer_code: '12345678',
    customer_name: '範例營造', order_no: 'OR260101001', mix_code: '1302', strength: '210', address: '範例工地 地樑 0900000000',
    slump_design: '17', agg_size: '20', volume_m3: 0 });
  sendXlsx(res, wb, '出貨清單範本.xlsx');
}));

function cellVal(v) {
  if (v == null) return null;
  if (v instanceof Date) return ymd(v);
  if (typeof v === 'object' && 'richText' in v) return v.richText.map((x) => x.text).join('').trim();
  if (typeof v === 'object' && 'text' in v) return String(v.text).trim();
  if (typeof v === 'object' && 'result' in v) return v.result;
  return String(v).trim();
}

/** 代號欄：Excel 會把 8404-2 這類代號自動轉成日期（8404 年 2 月 1 日），還原成原本的寫法 */
function codeVal(v) {
  if (v instanceof Date && v.getUTCDate() === 1) return `${v.getUTCFullYear()}-${v.getUTCMonth() + 1}`;
  return cellVal(v);
}

const FK_NAMES = { mix_code: '配比代號', customer_code: '客戶代號' };
/** 資料庫訊息改成中文，例如「配比代號 245-18 不在主檔中」 */
function shipError(e) {
  if (e.code === '23503') {
    const m = /Key \((\w+)\)=\((.*)\)/.exec(e.detail || '');
    return m ? `${FK_NAMES[m[1]] || m[1]} ${m[2]} 不在主檔中，請先建立主檔` : `主檔查無對應資料（${e.detail}）`;
  }
  if (e.code === '22001') return '單號、客戶代號、客戶簡稱或配比代號太長';
  if (e.code === '22003') return '坍度或數量超出範圍';
  return e.message;
}

/** 新增或更新一筆出貨單；客戶不在主檔時自動建立，回傳新建的客戶（沒有則為 null） */
async function upsertShipment(q, r, actor) {
  for (const [k] of SHIP_COLS) r[k] = r[k] == null ? '' : String(r[k]).replace(/\s+/g, ' ').trim();
  const missing = SHIP_COLS.filter(([k, , req]) => req && !r[k]).map(([, h]) => h);
  if (missing.length) throw new Error(`缺少 ${missing.join('、')}`);
  // 接受 2026-12-20、2026/12/20、2026/1/5；其他格式（如 12/20）回報中文錯誤，不讓資料庫訊息直接顯示
  const dm = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(r.ship_date);
  const iso = dm && `${dm[1]}-${dm[2].padStart(2, '0')}-${dm[3].padStart(2, '0')}`;
  if (!iso || isNaN(Date.parse(iso)) || new Date(iso).toISOString().slice(0, 10) !== iso) {
    throw new Error(`日期「${r.ship_date}」格式不正確，請填 YYYY/MM/DD`);
  }
  if (r.volume_m3 && !(Number(r.volume_m3) >= 0)) throw new Error(`數量「${r.volume_m3}」不是數字`);
  // 配比牽涉氯離子與自充填的判定標準，不自動建立
  const mix = (await q.query('SELECT is_scc FROM mix_design WHERE code = $1', [r.mix_code])).rows[0];
  if (!mix) throw new Error(`配比代號 ${r.mix_code} 不在主檔中，請先建立主檔`);
  // 自充填混凝土以坍流度判定，不採用坍度欄
  if (!mix.is_scc && r.slump_design && !(Number(r.slump_design) > 0 && Number(r.slump_design) <= 30)) {
    throw new Error(`坍度「${r.slump_design}」不正確，請填 30 以下的數字（cm）`);
  }
  let customer = null;
  if (!(await q.query('SELECT 1 FROM customer WHERE code = $1', [r.customer_code])).rowCount) {
    if (!r.customer_name) throw new Error(`客戶代號 ${r.customer_code} 不在主檔中，請填客戶簡稱以自動建立`);
    customer = (await q.query('INSERT INTO customer(code, name) VALUES ($1,$2) RETURNING *', [r.customer_code, r.customer_name])).rows[0];
    await audit.log(q, { table: 'customer', id: customer.code, action: 'insert', actor, after: customer });
  }
  // 送貨地址與工地主檔的名稱或地址相同時連到該工地，套用工地的溫度上限
  const site = (await q.query(
    `SELECT code FROM site WHERE active AND (address = $1 OR name = $1) AND (customer_code IS NULL OR customer_code = $2)
      ORDER BY code LIMIT 1`, [r.address, r.customer_code])).rows[0];
  await q.query(
    `INSERT INTO shipment(ship_no, ship_date, customer_code, order_no, mix_code, strength, address, slump_design, agg_size,
       volume_m3, site_code, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (ship_no) DO UPDATE SET ship_date = EXCLUDED.ship_date, customer_code = EXCLUDED.customer_code,
       order_no = EXCLUDED.order_no, mix_code = EXCLUDED.mix_code, strength = EXCLUDED.strength, address = EXCLUDED.address,
       slump_design = EXCLUDED.slump_design, agg_size = EXCLUDED.agg_size, volume_m3 = EXCLUDED.volume_m3,
       site_code = EXCLUDED.site_code`,
    [r.ship_no, iso, r.customer_code, r.order_no || null, r.mix_code, r.strength || null, r.address,
      mix.is_scc ? null : r.slump_design || null, r.agg_size || null, r.volume_m3 || null, site ? site.code : null, actor]);
  return customer && { code: customer.code, name: customer.name };
}

router.post('/api/admin/shipments/import', requireUser('dispatch', 'qc_manager', 'admin'), upload.single('file'), asyncH(async (req, res) => {
  if (!req.file) throw httpError(400, '請選擇 Excel 檔');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(req.file.buffer);
  const ws = wb.worksheets[0];
  const header = ws.getRow(1).values.map((v) => cellVal(v));
  const idx = {};
  for (const [k, h, required] of SHIP_COLS) {
    const i = header.findIndex((x) => x === h || x === k);
    if (i < 0 && required) throw httpError(400, `找不到欄位「${h}」，請使用 ERP 匯出的出貨清單或下載範本`);
    idx[k] = i;
  }
  const rows = []; ws.eachRow((row, n) => {
    if (n === 1) return;
    const r = {}; for (const [k] of SHIP_COLS) r[k] = idx[k] > 0 ? (k === 'ship_date' ? cellVal : codeVal)(row.getCell(idx[k]).value) : null;
    if (Object.values(r).some(Boolean)) rows.push({ n, r });
  });
  let ok = 0; const errors = []; const customers = [];
  for (const { n, r } of rows) {
    try {
      const created = await db.tx(async (q) => upsertShipment(q, r, req.user.emp_no));
      if (created) customers.push(created);
      ok++;
    } catch (e) {
      errors.push({ row: n, ship_no: r.ship_no, error: shipError(e) });
    }
  }
  await audit.log(null, { table: 'shipment', id: 'import', action: 'import', actor: req.user.emp_no, after: { ok, errors: errors.length, customers: customers.length } });
  res.json({ ok, errors, customers });
}));
router.post('/api/admin/shipments', requireUser('dispatch', 'qc_manager', 'admin'), asyncH(async (req, res) => {
  try { await db.tx((q) => upsertShipment(q, { ...req.body }, req.user.emp_no)); } catch (e) {
    throw httpError(400, shipError(e));
  }
  res.json(await getShipment(String(req.body.ship_no).trim()));
}));

// ── 查詢 ──
const QUERIES = {
  inspection: {
    sql: `SELECT i.id, i.created_at, i.ship_no, s.order_no, i.truck_no, i.trip_no, i.mix_code, c.name AS customer, coalesce(st.name, s.address) AS site,
            i.slump_design, i.slump_actual, i.flow_design, i.flow_actual, i.temp_c, i.chloride, i.result,
            e.name AS inspector, d.name AS decided_by, i.decided_at,
            CASE i.decide_channel WHEN '電話' THEN CASE WHEN i.phone_confirmed_at IS NULL THEN '電話（待確認）' ELSE '電話' END
                                  ELSE i.decide_channel END AS decide_channel,
            i.phone_reason, pr.name AS phone_recorded_by, i.late_entry, i.entered_at,
            i.retest_of, i.adjust_note, i.voided, i.void_reason,
            (SELECT count(*)::int FROM photo p WHERE p.record_type = 'inspection' AND p.record_id = i.id) AS photos
          FROM qc_inspection i JOIN shipment s ON s.ship_no = i.ship_no
          LEFT JOIN customer c ON c.code = s.customer_code LEFT JOIN site st ON st.code = s.site_code
          LEFT JOIN employee e ON e.emp_no = i.inspector LEFT JOIN employee d ON d.emp_no = i.decided_by
          LEFT JOIN employee pr ON pr.emp_no = i.phone_recorded_by`,
    alias: 'i', date: 'i.created_at::date',
    headers: { created_at: '時間', ship_no: '出貨單號', order_no: '訂單單號', truck_no: '車號', trip_no: '車次', mix_code: '配比', customer: '客戶', site: '工地',
      slump_design: '設計坍度', slump_actual: '實測坍度', flow_design: '設計坍流度', flow_actual: '實測坍流度',
      temp_c: '溫度', chloride: '氯離子', result: '判定', inspector: '檢測人員', decided_by: '決定者',
      decided_at: '決定時間', decide_channel: '決定方式', phone_reason: '改用電話原因', phone_recorded_by: '電話決定補登人',
      late_entry: '事後補登', entered_at: '實際輸入時間',
      retest_of: '重測自', adjust_note: '調整內容', photos: '照片數', voided: '作廢', void_reason: '作廢原因' },
  },
  site_report: {
    sql: `SELECT r.id, r.created_at, r.ship_no, r.truck_no, c.name AS customer, coalesce(st.name, s.address) AS site, r.pour_location,
            r.category, r.field_slump, r.water_requester, r.description, e.name AS reporter, r.late_entry, r.voided, r.void_reason,
            (SELECT count(*)::int FROM photo p WHERE p.record_type = 'site_report' AND p.record_id = r.id) AS photos
          FROM site_report r JOIN shipment s ON s.ship_no = r.ship_no
          LEFT JOIN customer c ON c.code = s.customer_code LEFT JOIN site st ON st.code = s.site_code
          LEFT JOIN employee e ON e.emp_no = r.reporter`,
    alias: 'r', date: 'r.created_at::date',
    headers: { created_at: '時間', ship_no: '出貨單號', truck_no: '車號', customer: '客戶', site: '工地', pour_location: '澆置位置',
      category: '狀況類別', field_slump: '現場坍度', water_requester: '要求加水者', description: '簡述', reporter: '回報人',
      late_entry: '補登', photos: '照片數', voided: '作廢', void_reason: '作廢原因' },
  },
  slump_adjust: {
    sql: `SELECT a.id, a.created_at, a.ship_no, a.truck_no, c.name AS customer, coalesce(st.name, s.address) AS site, a.field_slump, a.reason,
            a.target_slump, a.source, a.status, ap.name AS applicant, e.name AS approved_by, a.method, a.dose_l,
            a.after_slump, o.name AS operator, a.executed_at, a.voided, a.void_reason
          FROM slump_adjust a JOIN shipment s ON s.ship_no = a.ship_no
          LEFT JOIN customer c ON c.code = s.customer_code LEFT JOIN site st ON st.code = s.site_code
          LEFT JOIN employee ap ON ap.emp_no = a.applicant LEFT JOIN employee e ON e.emp_no = a.approved_by
          LEFT JOIN employee o ON o.emp_no = a.operator`,
    alias: 'a', date: 'a.created_at::date',
    headers: { created_at: '申請時間', ship_no: '出貨單號', truck_no: '車號', customer: '客戶', site: '工地',
      field_slump: '現場坍度', reason: '原因', target_slump: '目標坍度', source: '來源', status: '狀態', applicant: '申請人',
      approved_by: '核准者', method: '調整方式', dose_l: '藥劑(L)', after_slump: '調整後坍度', operator: '執行者',
      executed_at: '執行時間', voided: '作廢', void_reason: '作廢原因' },
  },
  complaint: {
    sql: `SELECT k.id, k.created_at, k.complaint_no, c.name AS customer, k.complainant, k.phone, k.category, k.description,
            (SELECT string_agg(ship_no, '、') FROM complaint_ship cs WHERE cs.complaint_id = k.id) AS ship_nos,
            k.status, h.name AS handler, k.closed_date,
            CASE WHEN k.closed_date IS NOT NULL THEN k.closed_date - k.created_at::date END AS days,
            r.name AS registered_by, k.voided, k.void_reason
          FROM complaint k LEFT JOIN customer c ON c.code = k.customer_code
          LEFT JOIN employee h ON h.emp_no = k.handler LEFT JOIN employee r ON r.emp_no = k.registered_by`,
    alias: 'k', date: 'k.created_at::date',
    headers: { created_at: '登錄時間', complaint_no: '客訴編號', customer: '客戶', complainant: '提訴人', phone: '電話',
      category: '類別', description: '簡述', ship_nos: '出貨單號', status: '狀態', handler: '處理人',
      closed_date: '結案日期', days: '結案天數', registered_by: '登錄人', voided: '作廢', void_reason: '作廢原因' },
  },
};

async function runQuery(type, f) {
  const Q = QUERIES[type];
  if (!Q) throw httpError(404, '未知查詢');
  const p = []; const w = [];
  const add = (cond, v) => { p.push(v); w.push(cond.replace('?', `$${p.length}`)); };
  add(`${Q.date} >= ?`, f.from || ymd(new Date(Date.now() - 30 * 86400_000)));
  add(`${Q.date} <= ?`, f.to || ymd());
  if (f.ship_no) add(`${Q.alias}.ship_no ILIKE ?`, `%${f.ship_no}%`);
  if (f.truck_no && type !== 'complaint') add(`${Q.alias}.truck_no = ?`, f.truck_no);
  if (f.mix_code && type === 'inspection') add(`i.mix_code = ?`, f.mix_code);
  if (f.customer_code) add(type === 'complaint' ? `k.customer_code = ?` : `s.customer_code = ?`, f.customer_code);
  if (f.site && type !== 'complaint') add(`concat_ws(' ', st.name, s.address) ILIKE ?`, `%${f.site}%`);
  if (f.inspector && type === 'inspection') add(`i.inspector = ?`, f.inspector);
  if (f.result && type === 'inspection') add(`i.result = ?`, f.result);
  if (f.phone && type === 'inspection') w.push(f.phone === 'pending'
    ? `i.decide_channel = '電話' AND i.phone_confirmed_at IS NULL` : `(i.decide_channel = '電話' OR i.late_entry)`);
  if (f.category && ['site_report', 'complaint'].includes(type)) add(`${Q.alias}.category = ?`, f.category);
  if (f.status && ['slump_adjust', 'complaint'].includes(type)) add(`${Q.alias}.status = ?`, f.status);
  if (!f.include_void) w.push(`NOT ${Q.alias}.voided`);
  return db.many(`${Q.sql} WHERE ${w.join(' AND ')} ORDER BY ${Q.alias}.id DESC LIMIT 5000`, p);
}

router.get('/api/admin/query/:type', viewer, asyncH(async (req, res) => {
  res.json(await runQuery(req.params.type, req.query));
}));

const sendXlsx = async (res, wb, filename) => {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  await wb.xlsx.write(res);
  res.end();
};
const TITLES = { inspection: '出廠檢測', site_report: '現場回報', slump_adjust: '坍度調整', complaint: '客訴' };
router.get('/api/admin/export/:type', viewer, asyncH(async (req, res) => {
  const type = req.params.type;
  const rows = await runQuery(type, req.query);
  const H = QUERIES[type].headers;
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet(TITLES[type]);
  ws.columns = Object.entries(H).map(([k, h]) => ({ header: h, key: k, width: Math.max(10, h.length * 2 + 4) }));
  ws.getRow(1).font = { bold: true };
  for (const r of rows) {
    const o = {};
    for (const k of Object.keys(H)) {
      let v = r[k];
      if (v instanceof Date) v = new Date(v.getTime() + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
      if (typeof v === 'boolean') v = v ? '是' : '';
      o[k] = v;
    }
    ws.addRow(o);
  }
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: 'A1', to: { row: 1, column: Object.keys(H).length } };
  sendXlsx(res, wb, `${TITLES[type]}_${req.query.from || ''}_${req.query.to || ymd()}.xlsx`);
}));

// 出貨單完整紀錄；前端可只列印其中一台車（供列印成附照片的 PDF）
router.get('/api/admin/ship-report/:no', viewer, asyncH(async (req, res) => {
  res.json(await shipmentBundle(await getShipment(req.params.no)));
}));

router.get('/api/admin/stats', viewer, asyncH(async (req, res) => {
  const to = req.query.to || ymd();
  const from = req.query.from || ymd(new Date(new Date(to).getTime() - 29 * 86400_000));
  res.json(await reports.stats({ from, to }));
}));

// ── 作廢（不可刪除） ──
const VOIDABLE = ['qc_inspection', 'site_report', 'slump_adjust', 'complaint'];
router.post('/api/admin/void', manager, asyncH(async (req, res) => {
  const { table, id, reason } = req.body;
  if (!VOIDABLE.includes(table)) throw httpError(400, '此資料不可作廢');
  if (!reason || !reason.trim()) throw httpError(400, '請註明作廢原因');
  const r = await db.one(`UPDATE ${table} SET voided = true, void_reason = $2 WHERE id = $1 AND NOT voided RETURNING id`, [id, reason.trim()]);
  if (!r) throw httpError(404, '查無紀錄或已作廢');
  await audit.log(null, { table, id, action: 'void', actor: req.user.emp_no, after: { reason } });
  res.json({ ok: true });
}));

router.get('/api/admin/audit', viewer, asyncH(async (req, res) => {
  const p = []; const w = [];
  if (req.query.table) { p.push(req.query.table); w.push(`a.table_name = $${p.length}`); }
  if (req.query.id) { p.push(String(req.query.id)); w.push(`a.record_id = $${p.length}`); }
  res.json(await db.many(`SELECT a.*, e.name AS actor_name FROM audit_log a LEFT JOIN employee e ON e.emp_no = a.actor
    ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY a.id DESC LIMIT 300`, p));
}));

// ── 設定 ──
router.get('/api/admin/settings', viewer, asyncH(async (req, res) => res.json(await settings.all())));
router.put('/api/admin/settings/:key', manager, asyncH(async (req, res) => {
  const key = req.params.key;
  // 判定標準、代理人、藥劑上限：品管主管；其他：系統管理者
  const mgrKeys = ['standards', 'deputies', 'doseLimitL', 'complaintOverdueDays', 'majorFailCount', 'dailySummaryPush'];
  if (!mgrKeys.includes(key) && !req.user.is_admin) throw httpError(403, '僅系統管理者可修改此設定');
  await settings.set(key, req.body.value, req.user.emp_no);
  res.json(await settings.all());
}));

// 推播用量（對照 LINE 方案則數）
router.get('/api/admin/push-usage', viewer, asyncH(async (req, res) => {
  const month = req.query.month || ymd().slice(0, 7);
  res.json({
    month,
    total: (await db.one(`SELECT coalesce(sum(msg_count),0)::int AS n FROM push_log WHERE ok AND to_char(created_at,'YYYY-MM') = $1`, [month])).n,
    byEvent: await db.many(`SELECT event, sum(msg_count)::int AS n FROM push_log
      WHERE ok AND to_char(created_at,'YYYY-MM') = $1 GROUP BY event ORDER BY n DESC`, [month]),
  });
}));

module.exports = router;
