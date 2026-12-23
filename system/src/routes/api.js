// LIFF 表單使用的 API（/api/*）
const express = require('express');
const multer = require('multer');
const config = require('../config');
const db = require('../db');
const storage = require('../storage');
const settings = require('../settings');
const { identify, requireUser, httpError } = require('../auth');
const { asyncH, ymd, ROLE_NAMES } = require('../util');
const { SHIP_SELECT, getShipment, driverCanSee, trucksOf } = require('../services/common');
const inspection = require('../services/inspection');
const site = require('../services/site');
const adjust = require('../services/adjust');
const complaint = require('../services/complaint');
const reports = require('../services/reports');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });
const ALL = [];
const MANAGERS = ['qc_manager', 'executive'];

router.get('/api/config', (req, res) => res.json({ liffId: config.liffId, devMode: config.devMode, roleNames: ROLE_NAMES }));

router.get('/api/me', asyncH(async (req, res) => {
  const u = await identify(req);
  if (u) {
    return res.json({ bound: true, ...u, roleName: ROLE_NAMES[u.role],
      canApproveAdjust: await adjust.canApprove(u) });
  }
  const b = req.lineUserId && await db.one('SELECT status, emp_no FROM line_binding WHERE line_user_id = $1', [req.lineUserId]);
  res.json({ bound: false, binding: b || null });
}));

// ── 主檔（下拉選單用） ──
router.get('/api/masters', requireUser(...ALL), asyncH(async (req, res) => {
  const [mixes, customers, sites, trucks, employees] = await Promise.all([
    db.many('SELECT code, strength, slump_design, is_scc, flow_design, is_rc FROM mix_design WHERE active ORDER BY code'),
    db.many('SELECT code, name FROM customer WHERE active ORDER BY name'),
    db.many('SELECT code, name, customer_code FROM site WHERE active ORDER BY name'),
    db.many('SELECT truck_no, driver_emp_no IS NOT DISTINCT FROM $1 AS mine FROM truck WHERE active ORDER BY truck_no', [req.user.emp_no]),
    db.many(`SELECT emp_no, name, role FROM employee WHERE active AND role IN ('qc','qc_manager','sales','dispatch') ORDER BY role, name`),
  ]);
  const s = await settings.all();
  res.json({ mixes, customers, sites, trucks, employees, standards: s.standards, doseLimitL: s.doseLimitL,
    siteCategories: site.CATEGORIES, phoneReasons: inspection.PHONE_REASONS, complaintCategories: complaint.CATEGORIES,
    adjustSources: ['業務判斷', '品管判斷', '司機回報', ...adjust.BUYER_SOURCES], adjustMethods: adjust.METHODS });
}));

function canViewShipment(u, s) {
  if (u.role === 'driver') return driverCanSee(u, s);
  if (u.role === 'sales') return !s.sales_emp_no || s.sales_emp_no === u.emp_no;
  return true;
}

/** 司機只能看自己車輛的檢測與調整紀錄 */
const canViewTruck = async (u, r) => u.role !== 'driver' || (await trucksOf(u.emp_no)).includes(r.truck_no);

// 出貨單清單：司機只看得到當天的出貨單（不接受指定日期）；業務只看得到自己或未指定業務的客戶
router.get('/api/shipments', requireUser(...ALL), asyncH(async (req, res) => {
  const date = req.user.role === 'driver' ? ymd() : (req.query.date || ymd());
  const params = [date];
  let where = 's.ship_date = $1';
  if (req.user.role === 'sales' && req.query.mine) { params.push(req.user.emp_no); where += ` AND c.sales_emp_no = $2`; }
  const rows = await db.many(`${SHIP_SELECT} WHERE ${where} ORDER BY s.ship_no DESC LIMIT 500`, params);
  res.json(rows.filter((s) => canViewShipment(req.user, s)));
}));

// 單一出貨單：串接出廠檢測、現場回報、坍度調整、客訴（司機只看得到自己車輛的檢測與調整、自己的回報）
router.get('/api/shipments/:no', requireUser(...ALL), asyncH(async (req, res) => {
  const s = await getShipment(req.params.no);
  if (!canViewShipment(req.user, s)) throw httpError(403, '沒有查看此出貨單的權限');
  res.json(await shipmentBundle(s, req.user.role === 'driver' ? req.user.emp_no : null));
}));

async function photosOf(type, ids) {
  if (!ids.length) return {};
  const rows = await db.many('SELECT id, record_id, path, tag FROM photo WHERE record_type = $1 AND record_id = ANY($2) ORDER BY id', [type, ids]);
  const out = {};
  for (const r of rows) (out[r.record_id] ||= []).push({ id: r.id, tag: r.tag, url: await storage.signedUrl(r.path) });
  return out;
}
async function withPhotos(type, rows) {
  const p = await photosOf(type, rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, photos: p[r.id] || [] }));
}

async function shipmentBundle(s, onlyReporter) {
  const own = onlyReporter ? await trucksOf(onlyReporter) : null;
  const ownSql = own ? 'AND x.truck_no = ANY($2)' : '';
  const ownParams = own ? [s.ship_no, own] : [s.ship_no];
  const names = `LEFT JOIN employee e1 ON e1.emp_no = x.%s`;
  const inspections = await withPhotos('inspection', await db.many(
    `SELECT x.*, e1.name AS inspector_name, e2.name AS decided_name, e3.name AS adjusted_name, e4.name AS dispatch_name,
            e5.name AS phone_recorded_name
       FROM qc_inspection x ${names.replace('%s', 'inspector')}
       LEFT JOIN employee e2 ON e2.emp_no = x.decided_by LEFT JOIN employee e3 ON e3.emp_no = x.adjusted_by
       LEFT JOIN employee e4 ON e4.emp_no = x.dispatch_by LEFT JOIN employee e5 ON e5.emp_no = x.phone_recorded_by
      WHERE x.ship_no = $1 ${ownSql} ORDER BY x.id`, ownParams));
  const reportsRows = await withPhotos('site_report', await db.many(
    `SELECT x.*, e1.name AS reporter_name FROM site_report x ${names.replace('%s', 'reporter')}
      WHERE x.ship_no = $1 ${onlyReporter ? 'AND x.reporter = $2' : ''} ORDER BY x.id`,
    onlyReporter ? [s.ship_no, onlyReporter] : [s.ship_no]));
  const adjusts = await withPhotos('slump_adjust', await db.many(
    `SELECT x.*, e1.name AS applicant_name, e2.name AS approved_name, e3.name AS operator_name
       FROM slump_adjust x ${names.replace('%s', 'applicant')}
       LEFT JOIN employee e2 ON e2.emp_no = x.approved_by LEFT JOIN employee e3 ON e3.emp_no = x.operator
      WHERE x.ship_no = $1 ${ownSql} ORDER BY x.id`, ownParams));
  const complaints = onlyReporter ? [] : await db.many(
    `SELECT c.id, c.complaint_no, c.category, c.status, c.description FROM complaint c
       JOIN complaint_ship cs ON cs.complaint_id = c.id WHERE cs.ship_no = $1 ORDER BY c.id`, [s.ship_no]);
  return { shipment: s, inspections, siteReports: reportsRows, adjusts, complaints };
}

// ── 照片（先上傳，送出表單時綁定） ──
const PHOTO_TYPES = ['inspection', 'site_report', 'slump_adjust', 'complaint'];
router.post('/api/photos', requireUser(...ALL), upload.single('photo'), asyncH(async (req, res) => {
  if (!req.file) throw httpError(400, '沒有收到照片');
  if (!/^image\//.test(req.file.mimetype)) throw httpError(400, '只接受圖片');
  const type = req.body.record_type;
  if (!PHOTO_TYPES.includes(type)) throw httpError(400, '照片類型不正確');
  const path = await storage.save(req.file.buffer, req.file.mimetype, type);
  const r = await db.one(
    'INSERT INTO photo(record_type, path, tag, uploaded_by) VALUES ($1,$2,$3,$4) RETURNING id',
    [type, path, req.body.tag || null, req.user.emp_no]);
  res.json({ id: r.id, url: await storage.signedUrl(path) });
}));

// ── 出廠檢測 ──
router.post('/api/inspections', requireUser('qc'), asyncH(async (req, res) => {
  res.json(await inspection.create(req.user, req.body));
}));
router.get('/api/inspections/:id', requireUser(...ALL), asyncH(async (req, res) => {
  const r = await db.one(`SELECT x.*, e.name AS inspector_name, d.name AS decided_name, p.name AS phone_recorded_name
      FROM qc_inspection x LEFT JOIN employee e ON e.emp_no = x.inspector
      LEFT JOIN employee d ON d.emp_no = x.decided_by LEFT JOIN employee p ON p.emp_no = x.phone_recorded_by
     WHERE x.id = $1`, [req.params.id]);
  if (!r) throw httpError(404, '查無紀錄');
  const s = await getShipment(r.ship_no);
  if (!canViewShipment(req.user, s) || !(await canViewTruck(req.user, r))) throw httpError(403, '沒有權限');
  res.json({ ...(await withPhotos('inspection', [r]))[0], shipment: s });
}));
router.post('/api/inspections/:id/decide', requireUser('qc_manager'), asyncH(async (req, res) => {
  res.json(await inspection.decide(req.user, Number(req.params.id), req.body.value));
}));
router.post('/api/inspections/:id/phone-decision', requireUser('qc', 'qc_manager'), asyncH(async (req, res) => {
  res.json(await inspection.phoneDecide(req.user, Number(req.params.id), req.body));
}));
router.post('/api/inspections/:id/phone-confirm', requireUser('qc_manager'), asyncH(async (req, res) => {
  res.json(await inspection.confirmPhone(req.user, Number(req.params.id)));
}));
router.post('/api/inspections/:id/mixer-adjust', requireUser('mixer'), asyncH(async (req, res) => {
  res.json(await inspection.mixerAdjust(req.user, Number(req.params.id), req.body.note));
}));
router.post('/api/inspections/:id/resupply', requireUser('dispatch'), asyncH(async (req, res) => {
  res.json(await inspection.resupply(req.user, Number(req.params.id), req.body.note));
}));

// ── 現場回報 ──
router.post('/api/site-reports', requireUser('driver', 'qc', 'dispatch', 'sales'), asyncH(async (req, res) => {
  res.json(await site.create(req.user, req.body));
}));
router.get('/api/site-reports/:id', requireUser(...ALL), asyncH(async (req, res) => {
  const r = await db.one(`SELECT x.*, e.name AS reporter_name, e.role AS reporter_role FROM site_report x
    LEFT JOIN employee e ON e.emp_no = x.reporter WHERE x.id = $1`, [req.params.id]);
  if (!r) throw httpError(404, '查無紀錄');
  if (req.user.role === 'driver' && r.reporter !== req.user.emp_no) throw httpError(403, '沒有權限');
  const s = await getShipment(r.ship_no);
  if (req.user.role === 'sales' && !canViewShipment(req.user, s)) throw httpError(403, '沒有權限');
  res.json({ ...(await withPhotos('site_report', [r]))[0], shipment: s });
}));

// ── 坍度調整 ──
router.post('/api/adjusts', requireUser('sales', 'qc'), asyncH(async (req, res) => {
  res.json(await adjust.create(req.user, req.body));
}));
router.get('/api/adjusts/:id', requireUser(...ALL), asyncH(async (req, res) => {
  const r = await db.one(`SELECT x.*, e.name AS applicant_name FROM slump_adjust x
    LEFT JOIN employee e ON e.emp_no = x.applicant WHERE x.id = $1`, [req.params.id]);
  if (!r) throw httpError(404, '查無申請');
  const s = await getShipment(r.ship_no);
  if (!canViewShipment(req.user, s) || !(await canViewTruck(req.user, r))) throw httpError(403, '沒有權限');
  res.json({ ...(await withPhotos('slump_adjust', [r]))[0], shipment: s });
}));
router.post('/api/adjusts/:id/decide', requireUser(...ALL), asyncH(async (req, res) => {
  res.json(await adjust.decide(req.user, Number(req.params.id), req.body.value, req.body.reason));
}));
router.post('/api/adjusts/:id/execute', requireUser('mixer'), asyncH(async (req, res) => {
  res.json(await adjust.execute(req.user, Number(req.params.id), req.body));
}));

// ── 客訴 ──
router.post('/api/complaints', requireUser('sales', 'qc_manager', 'qc'), asyncH(async (req, res) => {
  res.json(await complaint.create(req.user, req.body));
}));
router.get('/api/complaints', requireUser('sales', 'qc_manager', 'qc', 'executive'), asyncH(async (req, res) => {
  const p = []; let w = 'NOT c.voided';
  if (req.query.open) w += ` AND c.status <> '結案'`;
  if (req.user.role === 'sales') { p.push(req.user.emp_no); w += ` AND (c.registered_by = $${p.length} OR c.handler = $${p.length})`; }
  if (req.user.role === 'qc') { p.push(req.user.emp_no); w += ` AND c.handler = $${p.length}`; }
  res.json(await db.many(`SELECT c.id, c.complaint_no, c.category, c.status, c.complainant, c.created_at, c.last_update_at,
      cu.name AS customer_name, e.name AS handler_name
    FROM complaint c LEFT JOIN customer cu ON cu.code = c.customer_code LEFT JOIN employee e ON e.emp_no = c.handler
    WHERE ${w} ORDER BY c.id DESC LIMIT 200`, p));
}));
router.get('/api/complaints/:id', requireUser(...ALL), asyncH(async (req, res) => {
  const c = await complaint.load(Number(req.params.id));
  const u = req.user;
  if (u.role === 'driver' || u.role === 'mixer') throw httpError(403, '沒有權限');
  if (u.role === 'sales' && ![c.registered_by, c.handler].includes(u.emp_no)) {
    const cu = c.customer_code && await db.one('SELECT sales_emp_no FROM customer WHERE code = $1', [c.customer_code]);
    if (!cu || cu.sales_emp_no !== u.emp_no) throw httpError(403, '沒有權限');
  }
  const ships = await db.many('SELECT ship_no FROM complaint_ship WHERE complaint_id = $1', [c.id]);
  const notes = await db.many(`SELECT n.*, e.name AS author_name FROM complaint_note n
    LEFT JOIN employee e ON e.emp_no = n.author WHERE complaint_id = $1 ORDER BY n.id`, [c.id]);
  // 帶出出廠時的檢測數據與照片
  const outgoing = await withPhotos('inspection', ships.length ? await db.many(
    `SELECT * FROM qc_inspection WHERE ship_no = ANY($1) AND NOT voided ORDER BY id`, [ships.map((s) => s.ship_no)]) : []);
  const photos = (await photosOf('complaint', [c.id]))[c.id] || [];
  res.json({ ...c, ship_nos: ships.map((s) => s.ship_no), notes, outgoing, photos });
}));
router.post('/api/complaints/:id/:action', requireUser(...ALL), asyncH(async (req, res) => {
  res.json(await complaint.update(req.user, Number(req.params.id), req.params.action, req.body));
}));

// ── 待辦與今日紀錄 ──
router.get('/api/todo', requireUser(...ALL), asyncH(async (req, res) => {
  const u = req.user; const out = [];
  const add = (type, title, rows) => rows.length && out.push({ type, title, rows });
  const today = ymd();
  if (['qc_manager', 'qc', 'dispatch', 'executive'].includes(u.role)) {
    add('inspection', '出廠不合格待決定', await db.many(
      `SELECT id, ship_no, truck_no, mix_code, created_at, result FROM qc_inspection
        WHERE result = '待決定' AND NOT voided ORDER BY id`));
  }
  if (u.role === 'qc') {
    add('retest', '退回待重新檢測', await db.many(
      `SELECT i.id, i.ship_no, i.truck_no, i.adjust_note, i.created_at FROM qc_inspection i
        WHERE i.result = '退回' AND NOT i.voided AND i.created_at::date >= $1::date - 1
          AND NOT EXISTS (SELECT 1 FROM qc_inspection r WHERE r.retest_of = i.id AND NOT r.voided) ORDER BY i.id`, [today]));
  }
  if (u.role === 'mixer') {
    add('mixer', '退回待登錄調整', await db.many(
      `SELECT id, ship_no, truck_no, mix_code, created_at FROM qc_inspection
        WHERE result = '退回' AND adjust_note IS NULL AND NOT voided ORDER BY id`));
    add('adjust-exec', '坍度調整待執行', await db.many(
      `SELECT id, ship_no, truck_no, target_slump, created_at FROM slump_adjust WHERE status = '已認可' AND NOT voided ORDER BY id`));
  }
  if (u.role === 'dispatch') {
    add('resupply', '退回待安排補車', await db.many(
      `SELECT id, ship_no, truck_no, created_at FROM qc_inspection
        WHERE result = '退回' AND dispatch_at IS NULL AND NOT voided ORDER BY id`));
  }
  if (u.role === 'qc_manager' || await adjust.canApprove(u)) {
    add('adjust', '坍度調整待認可', await db.many(
      `SELECT id, ship_no, truck_no, target_slump, reason, created_at FROM slump_adjust WHERE status = '待認可' AND NOT voided ORDER BY id`));
  }
  if (u.role === 'qc_manager') {
    add('phone', '電話決定待您確認', await db.many(
      `SELECT id, ship_no, truck_no, result, decided_at AS created_at FROM qc_inspection
        WHERE decide_channel = '電話' AND phone_confirmed_at IS NULL AND decided_by = $1 AND NOT voided ORDER BY id`, [u.emp_no]));
    add('complaint', '客訴待指派／待覆核', await db.many(
      `SELECT id, complaint_no, category, status, created_at FROM complaint
        WHERE status IN ('登錄','待覆核') AND NOT voided ORDER BY id`));
  }
  if (['qc', 'sales', 'qc_manager'].includes(u.role)) {
    add('complaint', '我處理中的客訴', await db.many(
      `SELECT id, complaint_no, category, status, created_at FROM complaint
        WHERE handler = $1 AND status IN ('指派','處理中') AND NOT voided ORDER BY id`, [u.emp_no]));
  }
  if (u.role === 'executive') {
    add('complaint', '重大客訴（未結案）', await db.many(
      `SELECT id, complaint_no, category, status, created_at FROM complaint
        WHERE (category IN ('強度不足','現場加水')
               OR from_site_report IN (SELECT id FROM site_report WHERE category = '要求加水'))
          AND status <> '結案' AND NOT voided ORDER BY id`));
  }
  if (['dispatch', 'sales', 'qc_manager', 'executive'].includes(u.role)) {
    const p = [today]; let extra = '';
    if (u.role === 'sales') { p.push(u.emp_no); extra = 'AND c.sales_emp_no = $2'; }
    add('site', '今日現場異常', await db.many(
      `SELECT r.id, r.ship_no, r.truck_no, r.category, r.created_at FROM site_report r
         JOIN shipment s ON s.ship_no = r.ship_no LEFT JOIN customer c ON c.code = s.customer_code
        WHERE r.category <> '正常' AND NOT r.voided AND r.created_at::date = $1 ${extra} ORDER BY r.id DESC`, p));
  }
  res.json(out);
}));

router.get('/api/records', requireUser(...ALL), asyncH(async (req, res) => {
  const u = req.user; const date = req.query.date || ymd();
  if (u.role === 'driver') {
    return res.json({ siteReports: await db.many(
      `SELECT id, ship_no, truck_no, category, pour_location, created_at FROM site_report
        WHERE reporter = $1 AND NOT voided AND created_at::date >= $2::date - 6 ORDER BY id DESC`, [u.emp_no, date]) });
  }
  const inspections = await db.many(
    `SELECT i.id, i.ship_no, i.truck_no, i.mix_code, i.slump_actual, i.flow_actual, i.temp_c, i.chloride,
            i.result, i.retest_of, i.trip_no, i.created_at, e.name AS inspector_name
       FROM qc_inspection i LEFT JOIN employee e ON e.emp_no = i.inspector
      WHERE NOT i.voided AND i.created_at::date = $1 ORDER BY i.id DESC`, [date]);
  const siteReports = u.role === 'mixer' ? [] : await db.many(
    `SELECT id, ship_no, truck_no, category, pour_location, created_at FROM site_report
      WHERE NOT voided AND created_at::date = $1 ORDER BY id DESC`, [date]);
  res.json({ inspections, siteReports });
}));

router.get('/api/summary', requireUser(...MANAGERS, 'dispatch'), asyncH(async (req, res) => {
  res.json({ daily: await reports.daily(req.query.date || ymd()), weekly: await reports.weekly() });
}));

router.get('/api/search', requireUser(...ALL), asyncH(async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json([]);
  const like = `%${q}%`;
  const ships = (await db.many(`${SHIP_SELECT} WHERE s.ship_no ILIKE $1 OR s.order_no ILIKE $1 OR c.name ILIKE $1 OR st.name ILIKE $1 OR s.address ILIKE $1
      OR s.truck_no ILIKE $1 OR EXISTS (SELECT 1 FROM qc_inspection i WHERE i.ship_no = s.ship_no AND NOT i.voided AND i.truck_no ILIKE $1)
      ORDER BY s.ship_date DESC, s.ship_no DESC LIMIT 30`, [like])).filter((s) => canViewShipment(req.user, s));
  res.json(ships);
}));

module.exports = router;
module.exports.shipmentBundle = shipmentBundle;
module.exports.withPhotos = withPhotos;
