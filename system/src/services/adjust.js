// 坍度調整申請 → 品管主管（或代理人）認可 → 拌合人員執行
const db = require('../db');
const audit = require('../audit');
const settings = require('../settings');
const notify = require('../notify');
const flex = require('../flex');
const { httpError } = require('../auth');
const { getShipment, empName, attachPhotos, num, requireFields, resolveTruck, driverOf } = require('./common');

const BUYER_SOURCES = ['買方工程人員', '工地主任', '監造'];
const METHODS = ['現場加強塑劑', '回廠調整', '未調整退回'];

async function canApprove(user) {
  if (user.role === 'qc_manager') return true;
  const s = await settings.all();
  return (s.deputies || []).includes(user.emp_no);
}

async function create(user, b) {
  if (!['sales', 'qc'].includes(user.role)) throw httpError(403, '坍度調整申請由業務或品管人員提出');
  requireFields(b, { ship_no: '出貨單號', field_slump: '現場實測坍度', source: '要求來源',
    reason: '調整原因', target_slump: '目標坍度', note: '說明' });
  if (BUYER_SOURCES.includes(b.source)) {
    throw httpError(422, '買方工程人員、工地主任或監造要求調整，須由業務登錄客訴（類別「坍度調整要求」）');
  }
  if (!['坍度損失', '施工需要放大坍度'].includes(b.reason)) throw httpError(400, '調整原因不正確');
  const ship = await getShipment(b.ship_no);
  let siteReportId = null; let reportTruck = null;
  if (b.site_report_id) {
    const sr = await db.one('SELECT id, ship_no, truck_no FROM site_report WHERE id = $1 AND NOT voided', [b.site_report_id]);
    if (!sr || sr.ship_no !== ship.ship_no) throw httpError(400, '現場回報與出貨單號不符');
    siteReportId = sr.id; reportTruck = sr.truck_no;
  }
  // 由現場回報帶入時以回報的車號為準
  const { truck_no: truckNo } = await resolveTruck({ truck_no: reportTruck || b.truck_no }, ship);
  const rec = await db.tx(async (q) => {
    const r = (await q.query(
      `INSERT INTO slump_adjust(ship_no, site_report_id, applicant, field_slump, source, reason, target_slump,
         suggest_method, note, truck_no) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [ship.ship_no, siteReportId, user.emp_no, num(b.field_slump), b.source, b.reason,
        num(b.target_slump), b.suggest_method || null, b.note, truckNo])).rows[0];
    await attachPhotos(q, 'slump_adjust', r.id, b.photo_ids, user.emp_no);
    await audit.log(q, { table: 'slump_adjust', id: r.id, action: 'insert', actor: user.emp_no, after: r });
    return r;
  });
  await notify.toGroup(flex.adjustRequest(rec, ship, user.name), 'adjust_request');
  return rec;
}

async function decide(user, id, value, rejectReason) {
  if (!(await canApprove(user))) throw httpError(403, '只有品管主管或指定代理人可以認可坍度調整');
  if (!['認可', '駁回'].includes(value)) throw httpError(400, '無效的決定');
  const status = value === '認可' ? '已認可' : '駁回';
  const rec = await db.tx(async (q) => {
    const before = (await q.query('SELECT * FROM slump_adjust WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!before) throw httpError(404, '查無申請');
    if (before.voided) throw httpError(409, '此申請已作廢');
    if (before.status !== '待認可') {
      throw httpError(409, `此申請已由 ${await empName(before.approved_by)} 處理（${before.status}）`);
    }
    const r = (await q.query(
      `UPDATE slump_adjust SET status = $2, approved_by = $3, approved_at = now(), reject_reason = $4
        WHERE id = $1 RETURNING *`, [id, status, user.emp_no, rejectReason || null])).rows[0];
    await audit.log(q, { table: 'slump_adjust', id, action: 'decide', actor: user.emp_no,
      before: { status: before.status }, after: { status } });
    return r;
  });
  if (status === '已認可') await notify.toRole('mixer', flex.adjustExecRequest(rec), 'adjust_exec_request');
  await notify.toEmp(rec.applicant, flex.adjustDecided(rec, user.name), 'adjust_decided');
  return rec;
}

async function execute(user, id, b) {
  if (user.role !== 'mixer') throw httpError(403, '只有拌合人員可以登錄執行結果');
  if (!METHODS.includes(b.method)) throw httpError(400, '請選擇調整方式');
  const s = await settings.all();
  // 藥劑添加量只在現場加強塑劑時記錄（改選其他方式時，表單上殘留的數字不存）
  const dose = b.method === '現場加強塑劑' ? num(b.dose_l) : null;
  if (b.method === '現場加強塑劑') {
    if (dose == null || isNaN(dose) || dose <= 0) throw httpError(400, '請填寫藥劑添加量');
    if (dose > s.doseLimitL) {
      throw httpError(400, `藥劑添加量超過上限 ${s.doseLimitL} L，不得在現場調整，請改為回廠調整或退回`);
    }
  }
  const after = num(b.after_slump);
  const photoIds = b.photo_ids || [];
  if (after == null && !photoIds.length) throw httpError(400, '調整後坍度與調整後狀態照片至少要填一項');

  const rec = await db.tx(async (q) => {
    const before = (await q.query('SELECT * FROM slump_adjust WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!before) throw httpError(404, '查無申請');
    if (before.voided) throw httpError(409, '此申請已作廢');
    if (before.status !== '已認可') throw httpError(409, `此申請目前為「${before.status}」，未經認可不得調整`);
    const r = (await q.query(
      `UPDATE slump_adjust SET status = '已執行', operator = $2, method = $3, dose_l = $4, after_slump = $5,
         exec_note = $6, executed_at = now() WHERE id = $1 RETURNING *`,
      [id, user.emp_no, b.method, dose, after, b.exec_note || null])).rows[0];
    await attachPhotos(q, 'slump_adjust', r.id, photoIds, user.emp_no);
    await audit.log(q, { table: 'slump_adjust', id, action: 'execute', actor: user.emp_no,
      before: { status: before.status }, after: r });
    return r;
  });
  const card = flex.adjustExecuted(rec, user.name);
  await notify.toEmps([rec.applicant, await driverOf(rec.truck_no)], card, 'adjust_executed');
  await notify.toGroup(card, 'adjust_executed');
  return rec;
}

module.exports = { create, decide, execute, canApprove, BUYER_SOURCES, METHODS };
