const db = require('../db');
const { httpError } = require('../auth');
const { ymd } = require('../util');

const SHIP_SELECT = `
  SELECT s.ship_no, s.ship_date, s.order_no, s.truck_no, s.mix_code, s.customer_code, s.site_code, s.volume_m3,
         s.address, s.agg_size, s.slump_design AS order_slump,
         c.name AS customer_name, coalesce(st.name, s.address) AS site_name, st.temp_max AS site_temp_max,
         CASE WHEN m.is_scc THEN NULL ELSE coalesce(s.slump_design, m.slump_design) END AS slump_design,
         m.flow_design, m.is_scc, m.is_rc, coalesce(s.strength, m.strength::text) AS strength, c.sales_emp_no,
         (SELECT count(*)::int FROM qc_inspection i
           WHERE i.ship_no = s.ship_no AND NOT i.voided AND i.retest_of IS NULL) AS inspected_trucks
    FROM shipment s
    LEFT JOIN customer c ON c.code = s.customer_code
    LEFT JOIN site st ON st.code = s.site_code
    LEFT JOIN mix_design m ON m.code = s.mix_code`;

async function getShipment(shipNo, q = db) {
  const r = await q.query(`${SHIP_SELECT} WHERE s.ship_no = $1`, [shipNo]);
  if (!r.rows[0]) throw httpError(404, `查無出貨單 ${shipNo}`);
  return r.rows[0];
}

async function empName(empNo) {
  if (!empNo) return '';
  const r = await db.one('SELECT name FROM employee WHERE emp_no = $1', [empNo]);
  return r ? r.name : empNo;
}

/** 把先上傳的照片綁定到紀錄（只能綁定自己上傳、尚未綁定的照片） */
async function attachPhotos(q, recordType, recordId, photoIds, empNo) {
  const ids = (photoIds || []).map(Number).filter(Boolean);
  if (!ids.length) return 0;
  const r = await q.query(
    `UPDATE photo SET record_id = $1 WHERE id = ANY($2) AND record_type = $3
        AND record_id IS NULL AND uploaded_by = $4`,
    [recordId, ids, recordType, empNo]);
  return r.rowCount;
}

/** 決定紀錄的車號：表單所選優先，舊資料沿用出貨單上的車號；須為使用中的車輛 */
async function resolveTruck(b, ship) {
  const no = String(b.truck_no || ship.truck_no || '').trim();
  if (!no) throw httpError(400, '請選擇車號');
  const t = await db.one('SELECT truck_no, driver_emp_no FROM truck WHERE truck_no = $1 AND active', [no]);
  if (!t) throw httpError(400, `車號 ${no} 不在主檔中或已停用`);
  return t;
}
/** 車輛主檔上的司機（通知用） */
async function driverOf(truckNo) {
  const t = truckNo && await db.one('SELECT driver_emp_no FROM truck WHERE truck_no = $1', [truckNo]);
  return t ? t.driver_emp_no : null;
}
async function trucksOf(empNo) {
  return (await db.many('SELECT truck_no FROM truck WHERE driver_emp_no = $1', [empNo])).map((t) => t.truck_no);
}
/** 出貨單匯入時沒有車號，司機看得到當日所有出貨單；單筆與回報另容許昨日（離線補登跨過午夜） */
function driverCanSee(user, ship) {
  const today = ymd();
  const yesterday = ymd(new Date(Date.now() - 86400_000));
  return ship.ship_date === today || ship.ship_date === yesterday;
}

const num = (v) => (v === '' || v == null ? null : Number(v));
function requireFields(body, fields) {
  for (const [k, label] of Object.entries(fields)) {
    if (body[k] === undefined || body[k] === null || String(body[k]).trim() === '') {
      throw httpError(400, `請填寫「${label}」`);
    }
  }
}

module.exports = { SHIP_SELECT, getShipment, empName, attachPhotos, num, requireFields, driverCanSee,
  resolveTruck, driverOf, trucksOf };
