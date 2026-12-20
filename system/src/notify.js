// 推播對象解析：群組、個人、身分
const db = require('./db');
const line = require('./line');
const settings = require('./settings');

async function toGroup(messages, event) {
  const s = await settings.all();
  if (!s.alertGroupId) {
    console.warn('[notify] 尚未設定「品管異常通知」群組，略過', event);
    return false;
  }
  const n = (await line.getGroupMemberCount(s.alertGroupId)) || s.alertGroupSize;
  return line.push(s.alertGroupId, messages, { event, count: n });
}

async function toEmp(empNo, messages, event) {
  if (!empNo) return false;
  const b = await db.one(`SELECT line_user_id FROM line_binding WHERE emp_no = $1 AND status = 'active'`, [empNo]);
  return b ? line.push(b.line_user_id, messages, { event }) : false;
}

async function toRole(role, messages, event) {
  const rows = await db.many(
    `SELECT b.line_user_id FROM line_binding b JOIN employee e ON e.emp_no = b.emp_no
      WHERE e.role = $1 AND e.active AND b.status = 'active'`, [role]);
  for (const r of rows) await line.push(r.line_user_id, messages, { event });
  return rows.length;
}

async function toEmps(empNos, messages, event) {
  for (const e of [...new Set(empNos.filter(Boolean))]) await toEmp(e, messages, event);
}

/** 只通知一次（例如當日第 N 車不合格） */
async function once(key) {
  const r = await db.query('INSERT INTO notify_flag(key) VALUES ($1) ON CONFLICT DO NOTHING', [key]);
  return r.rowCount === 1;
}

module.exports = { toGroup, toEmp, toRole, toEmps, once };
