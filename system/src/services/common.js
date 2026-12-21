const db = require('../db');
const { httpError } = require('../auth');
const { ymd } = require('../util');

const SHIP_SELECT = `
  SELECT s.ship_no, s.ship_date, s.truck_no, s.mix_code, s.customer_code, s.site_code, s.volume_m3,
         c.name AS customer_name, st.name AS site_name, st.temp_max AS site_temp_max,
         m.slump_design, m.flow_design, m.is_scc, m.is_rc, m.strength,
         t.driver_emp_no, c.sales_emp_no
    FROM shipment s
    LEFT JOIN customer c ON c.code = s.customer_code
    LEFT JOIN site st ON st.code = s.site_code
    LEFT JOIN mix_design m ON m.code = s.mix_code
    LEFT JOIN truck t ON t.truck_no = s.truck_no`;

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

/** 司機只看得到自己車輛的出貨單：清單限今日；單筆與回報另容許昨日（離線補登跨過午夜） */
function driverCanSee(user, ship) {
  if (ship.driver_emp_no !== user.emp_no) return false;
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

module.exports = { SHIP_SELECT, getShipment, empName, attachPhotos, num, requireFields, driverCanSee };
