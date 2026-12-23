// 現場回報
const db = require('../db');
const audit = require('../audit');
const notify = require('../notify');
const flex = require('../flex');
const { httpError } = require('../auth');
const { getShipment, attachPhotos, num, requireFields, driverCanSee, resolveTruck } = require('./common');

const CATEGORIES = ['正常', '等候過久', '要求加水', '坍度不符', '泵送問題', '其他'];

async function create(user, b) {
  requireFields(b, { ship_no: '出貨單號', pour_location: '澆置位置', category: '狀況類別' });
  if (!CATEGORIES.includes(b.category)) throw httpError(400, '狀況類別不正確');
  const ship = await getShipment(b.ship_no);
  if (user.role === 'driver' && !driverCanSee(user, ship)) {
    throw httpError(403, '只能回報今日（或昨日補登）的出貨單');
  }
  const truck = await resolveTruck(b, ship);
  if (user.role === 'driver' && truck.driver_emp_no !== user.emp_no) throw httpError(403, '只能回報自己的車輛；臨時換車請洽調度或系統管理者更新車輛主檔');
  const photoIds = b.photo_ids || [];
  if (b.category === '要求加水') {
    if (!b.water_requester || !String(b.water_requester).trim()) throw httpError(400, '現場要求加水，必須填寫要求人');
    if (!photoIds.length) throw httpError(400, '現場要求加水，必須拍照');
  }
  if (b.category === '坍度不符' && num(b.field_slump) == null) throw httpError(400, '請填寫現場實測坍度');

  // 離線暫存後補送：發生時間與送出時間差超過 10 分鐘視為補登
  let occurred = b.occurred_at ? new Date(b.occurred_at) : new Date();
  if (isNaN(occurred.getTime())) throw httpError(400, '發生時間格式不正確');
  if (occurred.getTime() > Date.now()) occurred = new Date(); // 手機時鐘超前時以伺服器時間為準
  const late = Date.now() - occurred.getTime() > 10 * 60_000;

  const rec = await db.tx(async (q) => {
    const r = (await q.query(
      `INSERT INTO site_report(ship_no, pour_location, category, field_slump, water_requester, description,
         gps_lat, gps_lng, reporter, late_entry, occurred_at, truck_no)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [ship.ship_no, b.pour_location.trim(), b.category, num(b.field_slump),
        b.category === '要求加水' ? b.water_requester.trim() : (b.water_requester || null),
        b.description || null, num(b.gps_lat), num(b.gps_lng), user.emp_no, late, occurred, truck.truck_no])).rows[0];
    await attachPhotos(q, 'site_report', r.id, photoIds, user.emp_no);
    await audit.log(q, { table: 'site_report', id: r.id, action: 'insert', actor: user.emp_no, after: r });
    return r;
  });

  if (rec.category !== '正常') {
    await notify.toGroup(flex.siteReport(rec, ship, user.name), 'site_report');
  }
  return rec;
}

module.exports = { create, CATEGORIES };
