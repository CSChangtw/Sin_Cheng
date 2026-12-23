// 出廠檢測：自動判定、不合格待決定、放行／退回、退回調整、補車
const db = require('../db');
const audit = require('../audit');
const settings = require('../settings');
const notify = require('../notify');
const flex = require('../flex');
const { judgeInspection } = require('../../public/shared/rules');
const { httpError } = require('../auth');
const { getShipment, empName, attachPhotos, num, requireFields, resolveTruck, driverOf } = require('./common');
const { ymd, liffUrl, truckLabel } = require('../util');

// ── 主管電話決定的事後補登 ──
// 系統或網路故障時，不合格車輛以電話請品管主管決定，事後由品管人員或主管本人補登。
// 品管人員補登時，記錄為「電話決定（待主管確認）」，並請該主管在 LINE 確認。
const PHONE_REASONS = ['系統故障', '網路中斷', '主管無法使用 LINE', '其他'];
const LATE_DAYS = 7;          // 事後補登最多回溯天數
const CLOCK_SKEW = 2 * 60_000; // 容許手機時鐘誤差

function parseTime(v, label) {
  const d = v ? new Date(v) : null;
  if (!d || isNaN(d.getTime())) throw httpError(400, `請填寫${label}`);
  if (d.getTime() > Date.now() + CLOCK_SKEW) throw httpError(400, `${label}不可晚於現在`);
  if (d.getTime() < Date.now() - LATE_DAYS * 86400_000) throw httpError(400, `${label}超過 ${LATE_DAYS} 天，無法補登，請洽品管主管`);
  return d.getTime() > Date.now() ? new Date() : d;
}

/** 檢查電話決定內容；notBefore 為檢測時間（決定不可早於檢測） */
async function parsePhone(p, notBefore) {
  if (!p || typeof p !== 'object') throw httpError(400, '請填寫電話決定內容');
  if (!['放行', '退回'].includes(p.value)) throw httpError(400, '請選擇主管決定（放行或退回）');
  const mgr = await db.one(`SELECT emp_no, name FROM employee WHERE emp_no = $1 AND role = 'qc_manager' AND active`, [p.decided_by]);
  if (!mgr) throw httpError(400, '請選擇做決定的品管主管');
  const at = parseTime(p.decided_at, '主管決定時間');
  if (at.getTime() < new Date(notBefore).getTime() - CLOCK_SKEW) throw httpError(400, '主管決定時間不可早於檢測時間');
  const reason = String(p.reason || '').trim();
  if (!reason) throw httpError(400, '請選擇改用電話的原因');
  const note = String(p.note || '').trim();
  if (reason === '其他' && !note) throw httpError(400, '原因選「其他」時請填寫說明');
  return { value: p.value, mgr, at, reason: note ? `${reason}：${note}` : reason };
}

/** 寫入電話決定（呼叫端已鎖定紀錄） */
async function writePhone(q, id, ph, user) {
  const self = user.role === 'qc_manager' && user.emp_no === ph.mgr.emp_no; // 主管本人補登即視為已確認
  return (await q.query(
    `UPDATE qc_inspection SET result = $2, decided_by = $3, decided_at = $4, decide_channel = '電話',
       phone_reason = $5, phone_recorded_by = $6, phone_recorded_at = now(),
       phone_confirmed_by = $7::varchar, phone_confirmed_at = CASE WHEN $8 THEN now() END
     WHERE id = $1 RETURNING *`,
    [id, ph.value, ph.mgr.emp_no, ph.at, ph.reason, user.emp_no, self ? user.emp_no : null, self])).rows[0];
}

async function notifyPhone(rec, ship, user) {
  const mgrName = await empName(rec.decided_by);
  await notify.toGroup(flex.phoneDecided(rec, ship, mgrName, user.name), 'phone_decision');
  if (!rec.phone_confirmed_at) {
    await notify.toEmp(rec.decided_by, flex.phoneConfirmRequest(rec, ship, user.name), 'phone_confirm_request');
  }
  if (rec.inspector !== user.emp_no) {
    await notify.toEmp(rec.inspector, flex.inspectionResultToInspector(rec, `${mgrName}（電話）`), 'inspection_result');
  }
  if (rec.result === '退回') await notify.toRole('mixer', flex.mixerAdjustRequest(rec), 'mixer_adjust');
}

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

  // 設計坍度以出貨單（訂單坍度）為準，出貨單沒有時用配比主檔
  const orderSlump = ship.order_slump ?? mix.slump_design;
  const slumpDesign = num(b.slump_design) ?? orderSlump;
  const slumpChanged = !isScc && slumpDesign !== orderSlump;

  const retestOf = b.retest_of ? Number(b.retest_of) : null;
  const newTrip = b.new_trip === true || b.new_trip === 'true' || b.new_trip === '1';
  let truckNo = retestOf ? null : (await resolveTruck(b, ship)).truck_no;
  let tripNo = 1;

  // 事後補登：實際檢測時間寫入 created_at（統計與當日彙總依此日期），實際輸入時間寫入 entered_at
  const late = b.late_entry === true || b.late_entry === 'true' || b.late_entry === '1';
  const inspectedAt = late ? parseTime(b.occurred_at, '實際檢測時間') : null;
  if (b.phone_decision && !late) throw httpError(400, '電話決定只能隨事後補登一起送出；已在系統中的待決定紀錄請用「補登電話決定」');

  const judge = judgeInspection({
    isScc, isRc: mix.is_rc, slumpDesign, slumpActual: b.slump_actual,
    flowDesign: mix.flow_design, flowActual: b.flow_actual,
    tempC: b.temp_c, chloride: b.chloride, tempMax: ship.site_temp_max,
  }, s.standards);
  judge.standards = s.standards;
  const result = judge.pass ? '合格' : '待決定';
  const phone = late && !judge.pass && b.phone_decision ? await parsePhone(b.phone_decision, inspectedAt) : null;

  const rec = await db.tx(async (q) => {
    // 一張出貨單可出多車，以「出貨單＋車號＋車次」區分；鎖住出貨單，避免同一車同時送出兩筆（例如離線補送與重新送出重疊）
    await q.query('SELECT 1 FROM shipment WHERE ship_no = $1 FOR UPDATE', [ship.ship_no]);
    if (retestOf) {
      const orig = (await q.query('SELECT * FROM qc_inspection WHERE id = $1', [retestOf])).rows[0];
      if (!orig || orig.voided || orig.result !== '退回') throw httpError(400, '只有「退回」且未作廢的紀錄可以重新檢測');
      if (orig.ship_no !== ship.ship_no) throw httpError(400, '重新檢測的出貨單號須與原紀錄相同');
      const dup = (await q.query('SELECT id FROM qc_inspection WHERE retest_of = $1 AND NOT voided', [retestOf])).rows[0];
      if (dup) throw httpError(409, `此退回紀錄已重新檢測（#${dup.id}），不可重複送出`);
      truckNo = orig.truck_no; tripNo = orig.trip_no; // 重新檢測沿用原紀錄的車號與車次
    } else {
      const prev = (await q.query(
        `SELECT id, result, trip_no FROM qc_inspection WHERE ship_no = $1 AND truck_no = $2 AND NOT voided ORDER BY id DESC LIMIT 1`,
        [ship.ship_no, truckNo])).rows[0];
      if (prev) {
        const which = `${ship.ship_no} 的 ${truckNo} `;
        if (prev.result === '退回') throw httpError(409, `${which}已被退回（#${prev.id}），請從退回紀錄按「重新檢測」`);
        if (prev.result === '待決定') throw httpError(409, `${which}前一筆檢測（#${prev.id}）還在等主管決定，不可重複送出`);
        if (!newTrip) {
          throw httpError(409, `${which}已有出廠檢測紀錄（#${prev.id}，${prev.result}），不可重複送出。同一台車再載一趟時請勾選「同一台車的下一車次」；登錄錯誤請主管作廢後重填`);
        }
        // 離線補送與重新送出重疊時照片相同，不可當成下一車次
        const used = (await q.query(
          `SELECT record_id FROM photo WHERE id = ANY($1) AND record_type = 'inspection' AND record_id IS NOT NULL LIMIT 1`,
          [photoIds.map(Number).filter(Boolean)])).rows[0];
        if (used) throw httpError(409, `${which}這筆檢測已送出過（#${used.record_id}），不可重複送出`);
        tripNo = prev.trip_no + 1;
      }
    }
    const r = (await q.query(
      `INSERT INTO qc_inspection(ship_no, truck_no, mix_code, slump_design, slump_design_changed, slump_actual,
         flow_design, flow_actual, temp_c, chloride, judge_detail, result, retest_of, inspector,
         late_entry, entered_at, created_at, trip_no)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, coalesce($17, now()), $18) RETURNING *`,
      [ship.ship_no, truckNo, mixCode, isScc ? null : slumpDesign, slumpChanged,
        isScc ? null : num(b.slump_actual), isScc ? mix.flow_design : null, isScc ? num(b.flow_actual) : null,
        num(b.temp_c), num(b.chloride), JSON.stringify(judge), result, retestOf, user.emp_no,
        late, late ? new Date() : null, inspectedAt, tripNo])).rows[0];
    await attachPhotos(q, 'inspection', r.id, photoIds, user.emp_no);
    await audit.log(q, { table: 'qc_inspection', id: r.id, action: 'insert', actor: user.emp_no, after: r });
    if (slumpChanged) {
      await audit.log(q, { table: 'qc_inspection', id: r.id, action: 'slump_design_change', actor: user.emp_no,
        before: { slump_design: orderSlump }, after: { slump_design: slumpDesign } });
    }
    if (phone) {
      const p = await writePhone(q, r.id, phone, user);
      await audit.log(q, { table: 'qc_inspection', id: r.id, action: 'phone_decide', actor: user.emp_no,
        before: { result: r.result }, after: { result: p.result, decided_by: p.decided_by, decided_at: p.decided_at, reason: p.phone_reason } });
      return p;
    }
    return r;
  });

  if (rec.decide_channel === '電話') await notifyPhone(rec, ship, user);
  else if (result === '待決定') await notify.toGroup(flex.inspectionFail(rec, ship, user.name), 'inspection_fail');
  if (result !== '合格' && ymd(rec.created_at) === ymd()) await checkMajorFails();
  return rec;
}

/** 已在系統中的「待決定」紀錄，補登主管的電話決定 */
async function phoneDecide(user, id, b) {
  if (!['qc', 'qc_manager'].includes(user.role)) throw httpError(403, '電話決定由品管人員或品管主管補登');
  const rec = await db.tx(async (q) => {
    const before = (await q.query('SELECT * FROM qc_inspection WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!before) throw httpError(404, '查無紀錄');
    if (before.voided) throw httpError(409, '此紀錄已作廢');
    if (before.result !== '待決定') {
      throw httpError(409, `此車已由 ${await empName(before.decided_by)} 決定為「${before.result}」${before.decide_channel === '電話' ? '（電話）' : ''}`);
    }
    const ph = await parsePhone(b, before.created_at);
    const r = await writePhone(q, id, ph, user);
    await audit.log(q, { table: 'qc_inspection', id, action: 'phone_decide', actor: user.emp_no,
      before: { result: before.result }, after: { result: r.result, decided_by: r.decided_by, decided_at: r.decided_at, reason: r.phone_reason } });
    return r;
  });
  await notifyPhone(rec, await getShipment(rec.ship_no), user);
  return rec;
}

/** 主管確認別人代為補登的電話決定 */
async function confirmPhone(user, id) {
  const rec = await db.tx(async (q) => {
    const before = (await q.query('SELECT * FROM qc_inspection WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!before || before.decide_channel !== '電話') throw httpError(404, '查無電話決定紀錄');
    if (before.voided) throw httpError(409, '此紀錄已作廢');
    if (before.decided_by !== user.emp_no) throw httpError(403, '只有做決定的品管主管本人可以確認');
    if (before.phone_confirmed_at) throw httpError(409, '已確認過');
    const r = (await q.query(
      `UPDATE qc_inspection SET phone_confirmed_by = $2, phone_confirmed_at = now() WHERE id = $1 RETURNING *`,
      [id, user.emp_no])).rows[0];
    await audit.log(q, { table: 'qc_inspection', id, action: 'phone_confirm', actor: user.emp_no,
      after: { result: r.result, decided_at: r.decided_at } });
    return r;
  });
  return rec;
}

/** 當日不合格達設定車數，通知高層一次 */
async function checkMajorFails() {
  const s = await settings.all();
  const today = ymd();
  const r = await db.one(
    `SELECT count(DISTINCT (ship_no, truck_no, trip_no))::int AS n FROM qc_inspection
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
      throw httpError(409, `此車已由 ${await empName(before.decided_by)} 決定為「${before.result}」${before.decide_channel === '電話' ? '（電話）' : ''}`);
    }
    const r = (await q.query(
      `UPDATE qc_inspection SET result = $2, decided_by = $3, decided_at = now(), decide_channel = 'LINE' WHERE id = $1 RETURNING *`,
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
    type: 'text', text: `拌合人員 ${user.name} 已登錄 ${rec.ship_no} 車號 ${truckLabel(rec)} 的調整內容：${rec.adjust_note}\n請重新檢測。`,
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
  const card = flex.resupplyNotice(rec, user.name, rec.dispatch_note);
  await notify.toEmps([rec.inspector, await driverOf(rec.truck_no)], card, 'resupply');
  return rec;
}

module.exports = { create, decide, phoneDecide, confirmPhone, mixerAdjust, resupply, checkMajorFails, PHONE_REASONS };
