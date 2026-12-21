// 出廠檢測：自動判定、不合格待決定、放行／退回、退回調整、補車
const db = require('../db');
const audit = require('../audit');
const settings = require('../settings');
const notify = require('../notify');
const flex = require('../flex');
const { judgeInspection } = require('../../public/shared/rules');
const { httpError } = require('../auth');
const { getShipment, empName, attachPhotos, num, requireFields } = require('./common');
const { ymd, liffUrl } = require('../util');

async function create(user, b) {
  requireFields(b, { ship_no: '出貨單號', temp_c: '混凝土溫度', chloride: '氯離子' });
  const ship = await getShipment(b.ship_no);
  const s = await settings.all();

  const mixCode = b.mix_code || ship.mix_code;
  const mix = await db.one('SELECT * FROM mix_design WHERE code = $1', [mixCode]);
  if (!mix) throw httpError(400, `查無配比 ${mixCode}`);
  const isScc = mix.is_scc;
  if (isScc) requireFields(b, { flow_actual: '實測坍流度' });
  else requireFields(b, { slump_actual: '實測坍度' });
  const photoIds = b.photo_ids || [];
  if (photoIds.length < 1) throw httpError(400, '請至少拍攝坍度試驗與氯離子讀數照片');

  const slumpDesign = num(b.slump_design) ?? mix.slump_design;
  const slumpChanged = !isScc && slumpDesign !== mix.slump_design;

  const retestOf = b.retest_of ? Number(b.retest_of) : null;

  const judge = judgeInspection({
    isScc, isRc: mix.is_rc, slumpDesign, slumpActual: b.slump_actual,
    flowDesign: mix.flow_design, flowActual: b.flow_actual,
    tempC: b.temp_c, chloride: b.chloride, tempMax: ship.site_temp_max,
  }, s.standards);
  judge.standards = s.standards;
  const result = judge.pass ? '合格' : '待決定';

  const rec = await db.tx(async (q) => {
    // 鎖住出貨單，避免同一車同時送出兩筆（例如離線補送與重新送出重疊）
    await q.query('SELECT 1 FROM shipment WHERE ship_no = $1 FOR UPDATE', [ship.ship_no]);
    if (retestOf) {
      const orig = (await q.query('SELECT * FROM qc_inspection WHERE id = $1', [retestOf])).rows[0];
      if (!orig || orig.voided || orig.result !== '退回') throw httpError(400, '只有「退回」且未作廢的紀錄可以重新檢測');
      if (orig.ship_no !== ship.ship_no) throw httpError(400, '重新檢測的出貨單號須與原紀錄相同');
      const dup = (await q.query('SELECT id FROM qc_inspection WHERE retest_of = $1 AND NOT voided', [retestOf])).rows[0];
      if (dup) throw httpError(409, `此退回紀錄已重新檢測（#${dup.id}），不可重複送出`);
    } else {
      const prev = (await q.query(
        `SELECT id, result FROM qc_inspection WHERE ship_no = $1 AND NOT voided ORDER BY id DESC LIMIT 1`, [ship.ship_no])).rows[0];
      if (prev) {
        throw httpError(409, prev.result === '退回'
          ? `${ship.ship_no} 已被退回（#${prev.id}），請從退回紀錄按「重新檢測」`
          : `${ship.ship_no} 已有出廠檢測紀錄（#${prev.id}，${prev.result}），不可重複送出；登錄錯誤請主管作廢後重填`);
      }
    }
    const r = (await q.query(
      `INSERT INTO qc_inspection(ship_no, truck_no, mix_code, slump_design, slump_design_changed, slump_actual,
         flow_design, flow_actual, temp_c, chloride, judge_detail, result, retest_of, inspector)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [ship.ship_no, ship.truck_no, mixCode, isScc ? null : slumpDesign, slumpChanged,
        isScc ? null : num(b.slump_actual), isScc ? mix.flow_design : null, isScc ? num(b.flow_actual) : null,
        num(b.temp_c), num(b.chloride), JSON.stringify(judge), result, retestOf, user.emp_no])).rows[0];
    await attachPhotos(q, 'inspection', r.id, photoIds, user.emp_no);
    await audit.log(q, { table: 'qc_inspection', id: r.id, action: 'insert', actor: user.emp_no, after: r });
    if (slumpChanged) {
      await audit.log(q, { table: 'qc_inspection', id: r.id, action: 'slump_design_change', actor: user.emp_no,
        before: { slump_design: mix.slump_design }, after: { slump_design: slumpDesign } });
    }
    return r;
  });

  if (result === '待決定') {
    await notify.toGroup(flex.inspectionFail(rec, ship, user.name), 'inspection_fail');
    await checkMajorFails();
  }
  return rec;
}

/** 當日不合格達設定車數，通知高層一次 */
async function checkMajorFails() {
  const s = await settings.all();
  const today = ymd();
  const r = await db.one(
    `SELECT count(DISTINCT ship_no)::int AS n FROM qc_inspection
      WHERE NOT voided AND result IN ('待決定','放行','退回') AND created_at::date = $1`, [today]);
  if (r.n >= s.majorFailCount && await notify.once(`major-fail-${today}`)) {
    await notify.toRole('executive', flex.majorAlert(`當日不合格達 ${r.n} 車`,
      [['日期', today], ['不合格', `${r.n} 車`], ['說明', '請品管主管說明原因與處置']]), 'major_alert');
  }
}

async function decide(user, id, value) {
  if (user.role !== 'qc_manager') throw httpError(403, '只有品管主管可以放行或退回');
  if (!['放行', '退回'].includes(value)) throw httpError(400, '無效的決定');
  const rec = await db.tx(async (q) => {
    const before = (await q.query('SELECT * FROM qc_inspection WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!before) throw httpError(404, '查無紀錄');
    if (before.voided) throw httpError(409, '此紀錄已作廢');
    if (before.result !== '待決定') {
      throw httpError(409, `此車已由 ${await empName(before.decided_by)} 決定為「${before.result}」`);
    }
    const r = (await q.query(
      `UPDATE qc_inspection SET result = $2, decided_by = $3, decided_at = now() WHERE id = $1 RETURNING *`,
      [id, value, user.emp_no])).rows[0];
    await audit.log(q, { table: 'qc_inspection', id, action: 'decide', actor: user.emp_no,
      before: { result: before.result }, after: { result: value } });
    return r;
  });
  await notify.toEmp(rec.inspector, flex.inspectionResultToInspector(rec, user.name), 'inspection_result');
  if (value === '退回') await notify.toRole('mixer', flex.mixerAdjustRequest(rec), 'mixer_adjust');
  return rec;
}

async function mixerAdjust(user, id, note) {
  if (user.role !== 'mixer') throw httpError(403, '只有拌合人員可以登錄調整內容');
  if (!note || !note.trim()) throw httpError(400, '請填寫調整內容');
  const rec = await db.tx(async (q) => {
    const before = (await q.query('SELECT * FROM qc_inspection WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!before || before.voided || before.result !== '退回') throw httpError(400, '只有「退回」且未作廢的紀錄可以登錄調整');
    const r = (await q.query(
      `UPDATE qc_inspection SET adjust_note = $2, adjusted_by = $3, adjusted_at = now() WHERE id = $1 RETURNING *`,
      [id, note.trim(), user.emp_no])).rows[0];
    await audit.log(q, { table: 'qc_inspection', id, action: 'mixer_adjust', actor: user.emp_no,
      before: { adjust_note: before.adjust_note }, after: { adjust_note: r.adjust_note } });
    return r;
  });
  await notify.toEmp(rec.inspector, {
    type: 'text', text: `拌合人員 ${user.name} 已登錄 ${rec.ship_no} 的調整內容：${rec.adjust_note}\n請重新檢測。`,
    quickReply: { items: [{ type: 'action', action: { type: 'uri', label: '重新檢測',
      uri: liffUrl(`inspection?retest=${rec.id}`) } }] },
  }, 'mixer_adjusted');
  return rec;
}

async function resupply(user, id, note) {
  if (user.role !== 'dispatch') throw httpError(403, '只有調度可以登錄補車');
  const rec = await db.tx(async (q) => {
    const before = (await q.query('SELECT * FROM qc_inspection WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!before || before.voided || before.result !== '退回') throw httpError(400, '只有「退回」且未作廢的車輛需要安排補車');
    if (before.dispatch_at) throw httpError(409, `已由 ${await empName(before.dispatch_by)} 安排補車`);
    const r = (await q.query(
      `UPDATE qc_inspection SET dispatch_note = $2, dispatch_by = $3, dispatch_at = now() WHERE id = $1 RETURNING *`,
      [id, note || '已安排補車', user.emp_no])).rows[0];
    await audit.log(q, { table: 'qc_inspection', id, action: 'resupply', actor: user.emp_no, after: { dispatch_note: r.dispatch_note } });
    return r;
  });
  const ship = await getShipment(rec.ship_no);
  const card = flex.resupplyNotice(rec, user.name, rec.dispatch_note);
  await notify.toEmps([rec.inspector, ship.driver_emp_no], card, 'resupply');
  return rec;
}

module.exports = { create, decide, mixerAdjust, resupply, checkMajorFails };
