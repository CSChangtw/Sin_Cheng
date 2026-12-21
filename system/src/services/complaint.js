// 客訴處理：登錄 → 指派 → 處理中 → 待覆核 → 結案（品管主管覆核）
const db = require('../db');
const audit = require('../audit');
const notify = require('../notify');
const flex = require('../flex');
const settings = require('../settings');
const { httpError } = require('../auth');
const { empName, attachPhotos, requireFields } = require('./common');
const { ymd } = require('../util');

const CATEGORIES = ['裂縫', '強度不足', '坍度不符', '坍度調整要求', '送貨延遲', '數量不足', '服務態度', '現場加水', '其他'];
const MAJOR = ['強度不足', '現場加水'];

async function load(id, q = db) {
  const c = (await q.query(
    `SELECT c.*, cu.name AS customer_name, e.name AS handler_name, r.name AS registered_name
       FROM complaint c LEFT JOIN customer cu ON cu.code = c.customer_code
       LEFT JOIN employee e ON e.emp_no = c.handler LEFT JOIN employee r ON r.emp_no = c.registered_by
      WHERE c.id = $1`, [id])).rows[0];
  if (!c) throw httpError(404, '查無客訴');
  return c;
}

async function create(user, b) {
  if (!['sales', 'qc_manager', 'qc'].includes(user.role)) throw httpError(403, '客訴由業務、客服登錄');
  requireFields(b, { complainant: '提訴人', category: '問題類別', description: '問題簡述' });
  if (!CATEGORIES.includes(b.category)) throw httpError(400, '問題類別不正確');
  const shipNos = [...new Set((b.ship_nos || []).filter(Boolean))];
  let customer = b.customer_code || null;
  let fromReport = null;

  if (b.from_site_report) {
    const sr = await db.one('SELECT * FROM site_report WHERE id = $1', [b.from_site_report]);
    if (!sr || sr.voided) throw httpError(400, '查無現場回報或已作廢');
    fromReport = sr.id;
    if (!shipNos.includes(sr.ship_no)) shipNos.unshift(sr.ship_no);
  }
  if (shipNos.length) {
    const ships = await db.many('SELECT ship_no, customer_code FROM shipment WHERE ship_no = ANY($1)', [shipNos]);
    if (ships.length !== shipNos.length) throw httpError(400, '部分出貨單號不存在');
    customer = customer || ships[0].customer_code;
  }

  const rec = await db.tx(async (q) => {
    const d = ymd().replace(/-/g, '');
    await q.query('SELECT pg_advisory_xact_lock(20261220)');
    const n = (await q.query(`SELECT count(*)::int AS n FROM complaint WHERE complaint_no LIKE $1`, [`C-${d}-%`])).rows[0].n;
    const no = `C-${d}-${String(n + 1).padStart(3, '0')}`;
    const r = (await q.query(
      `INSERT INTO complaint(complaint_no, complainant, phone, customer_code, category, description,
         from_site_report, registered_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [no, b.complainant.trim(), b.phone || null, customer, b.category, b.description.trim(), fromReport, user.emp_no])).rows[0];
    for (const s of shipNos) await q.query('INSERT INTO complaint_ship VALUES ($1,$2)', [r.id, s]);
    await attachPhotos(q, 'complaint', r.id, b.photo_ids, user.emp_no);
    // 由現場回報轉入時，沿用現場照片
    if (fromReport) {
      await q.query(`INSERT INTO photo(record_type, record_id, path, tag, uploaded_by)
        SELECT 'complaint', $1, path, '現場回報', uploaded_by FROM photo WHERE record_type = 'site_report' AND record_id = $2`,
        [r.id, fromReport]);
    }
    await audit.log(q, { table: 'complaint', id: r.id, action: 'insert', actor: user.emp_no, after: { ...r, shipNos } });
    return r;
  });

  const c = await load(rec.id);
  await notify.toRole('qc_manager', flex.complaintCard(c, '📝 新客訴，請指派處理人'), 'complaint_new');
  const fromWater = fromReport && (await db.one('SELECT category FROM site_report WHERE id=$1', [fromReport])).category === '要求加水';
  if (MAJOR.includes(c.category) || fromWater) {
    await notify.toRole('executive', flex.majorAlert(`客訴（${c.category}）`,
      [['客訴編號', c.complaint_no], ['客戶', c.customer_name || '—'], ['出貨單', shipNos.join('、') || '—'],
        ['簡述', c.description]]), 'major_alert');
  }
  return c;
}

async function update(user, id, action, b = {}) {
  const c0 = await load(id);
  if (c0.voided) throw httpError(409, '此客訴已作廢');
  const isMgr = user.role === 'qc_manager';
  const isHandler = c0.handler === user.emp_no;
  let set = {}; let notifyFn = null;

  switch (action) {
    case 'assign': {
      if (!isMgr) throw httpError(403, '只有品管主管可以指派');
      if (c0.status === '結案') throw httpError(409, '已結案');
      const h = await db.one('SELECT emp_no, name FROM employee WHERE emp_no = $1 AND active', [b.handler]);
      if (!h) throw httpError(400, '請選擇處理人');
      set = { handler: h.emp_no, status: '指派', assigned_at: new Date() };
      notifyFn = async (c) => notify.toEmp(c.handler, flex.complaintCard(c, '📌 您被指派處理客訴'), 'complaint_assign');
      break;
    }
    case 'note': {
      if (!isMgr && !isHandler && c0.registered_by !== user.emp_no) throw httpError(403, '只有處理人、登錄人或品管主管可以補記');
      if (!b.note || !b.note.trim()) throw httpError(400, '請填寫處理情形');
      if (c0.status === '結案') throw httpError(409, '已結案');
      if (c0.status === '指派' && isHandler) set.status = '處理中';
      break;
    }
    case 'review': {
      if (!isHandler) throw httpError(403, '只有處理人可以送出覆核');
      if (!['指派', '處理中'].includes(c0.status)) throw httpError(409, `目前狀態為「${c0.status}」`);
      const cnt = await db.one('SELECT count(*)::int AS n FROM complaint_note WHERE complaint_id = $1', [id]);
      if (!cnt.n && !(b.note && b.note.trim())) throw httpError(400, '送出覆核前請填寫處理情形');
      set = { status: '待覆核' };
      notifyFn = async (c) => notify.toRole('qc_manager', flex.complaintCard(c, '🔎 客訴待覆核'), 'complaint_review');
      break;
    }
    case 'close': {
      if (!isMgr) throw httpError(403, '須經品管主管確認才能結案');
      if (c0.status !== '待覆核') throw httpError(409, '處理人送出「待覆核」後才能結案');
      set = { status: '結案', closed_by: user.emp_no, closed_date: ymd() };
      notifyFn = async (c) => notify.toEmp(c.registered_by, flex.complaintCard(c, '✔ 客訴已結案，請回覆客戶', flex.C.green), 'complaint_closed');
      break;
    }
    case 'return': {
      if (!isMgr) throw httpError(403, '只有品管主管可以退回');
      if (c0.status !== '待覆核') throw httpError(409, '只有待覆核可以退回');
      set = { status: '處理中' };
      notifyFn = async (c) => notify.toEmp(c.handler, flex.complaintCard(c, '↩ 客訴覆核退回，請補充處理'), 'complaint_return');
      break;
    }
    default: throw httpError(400, '未知的操作');
  }

  await db.tx(async (q) => {
    const keys = Object.keys(set);
    const vals = keys.map((k) => set[k]);
    await q.query(
      `UPDATE complaint SET ${keys.map((k, i) => `${k} = $${i + 2}, `).join('')} last_update_at = now() WHERE id = $1`,
      [id, ...vals]);
    if (b.note && b.note.trim()) {
      await q.query('INSERT INTO complaint_note(complaint_id, note, author) VALUES ($1,$2,$3)', [id, b.note.trim(), user.emp_no]);
    }
    await attachPhotos(q, 'complaint', id, b.photo_ids, user.emp_no);
    await audit.log(q, { table: 'complaint', id, action, actor: user.emp_no,
      before: { status: c0.status, handler: c0.handler }, after: { ...set, note: b.note || undefined } });
  });
  const c = await load(id);
  if (notifyFn) await notifyFn(c);
  return c;
}

/** 每日 08:00：指派後超過設定天數未更新者，提醒處理人與品管主管 */
async function remindOverdue() {
  const s = await settings.all();
  const rows = await db.many(
    `SELECT id FROM complaint WHERE NOT voided AND status IN ('指派','處理中')
        AND last_update_at < now() - ($1 || ' days')::interval`, [String(s.complaintOverdueDays)]);
  for (const { id } of rows) {
    const c = await load(id);
    const card = flex.complaintCard(c, `⏰ 客訴逾期（${s.complaintOverdueDays} 天未更新）`, flex.C.red);
    await notify.toEmp(c.handler, card, 'complaint_overdue');
    await notify.toRole('qc_manager', card, 'complaint_overdue');
  }
  return rows.length;
}

module.exports = { create, update, load, remindOverdue, CATEGORIES };
