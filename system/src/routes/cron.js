// Cloud Scheduler 定時工作（帶 X-Cron-Secret）
const express = require('express');
const config = require('../config');
const settings = require('../settings');
const notify = require('../notify');
const flex = require('../flex');
const reports = require('../services/reports');
const complaint = require('../services/complaint');
const { asyncH, ROLE_NAMES } = require('../util');

const router = express.Router();
router.use('/cron', (req, res, next) => {
  if (!config.cronSecret || req.get('x-cron-secret') !== config.cronSecret) return res.sendStatus(403);
  next();
});

// 每日 17:00 品管彙總 → 品管主管
router.post('/cron/daily-summary', asyncH(async (req, res) => {
  const s = await settings.all();
  if (!s.dailySummaryPush) return res.json({ skipped: '已改為點選單查詢' });
  const d = await reports.daily();
  const n = await notify.toRole('qc_manager', flex.dailySummary(d), 'daily_summary');
  res.json({ sent: n, summary: d });
}));

// 每日 08:00 客訴逾期提醒
router.post('/cron/complaint-overdue', asyncH(async (req, res) => {
  res.json({ overdue: await complaint.remindOverdue() });
}));

// 每週一 08:00 品質週報 → 高層主管
router.post('/cron/weekly-report', asyncH(async (req, res) => {
  const w = await reports.weekly();
  const n = await notify.toRole('executive', flex.weeklyReport(w), 'weekly_report');
  res.json({ sent: n, report: w });
}));

// 建立第一位系統管理者（部署時用，帶 X-Cron-Secret）：
// 1. 建立員工（品管主管＋系統管理者）；2. 若此員工已在官方帳號送出綁定申請，直接核准
router.post('/cron/bootstrap-admin', express.json(), asyncH(async (req, res) => {
  const db = require('../db');
  const line = require('../line');
  const { emp_no: empNo, name } = req.body || {};
  if (!empNo || !name) return res.status(400).json({ error: '請提供 emp_no 與 name' });
  await db.query(
    `INSERT INTO employee(emp_no, name, role, is_admin) VALUES ($1, $2, 'qc_manager', true)
     ON CONFLICT (emp_no) DO UPDATE SET is_admin = true, active = true`, [empNo, name]);
  const b = await db.one(
    `SELECT line_user_id FROM line_binding WHERE emp_no = $1 AND status IN ('pending','active')
      ORDER BY requested_at DESC LIMIT 1`, [empNo]);
  if (!b) return res.json({ employee: empNo, binding: '尚未申請：請用 LINE 加入官方帳號並輸入員工編號後，再執行一次' });
  await db.tx(async (q) => {
    // 同一員工只能有一個有效綁定（與後台核准相同規則）
    await q.query(`UPDATE line_binding SET status = 'revoked' WHERE emp_no = $1 AND status = 'active' AND line_user_id <> $2`, [empNo, b.line_user_id]);
    await q.query(`UPDATE line_binding SET status = 'active', approved_by = 'bootstrap', approved_at = now() WHERE line_user_id = $1`, [b.line_user_id]);
    await q.query(`INSERT INTO audit_log(table_name, record_id, action, actor, after_data) VALUES ('line_binding', $1, 'approve', 'bootstrap', $2)`,
      [b.line_user_id, JSON.stringify({ emp_no: empNo })]);
  });
  // 員工已存在時保留原身分（只加上系統管理者），選單與訊息依實際身分
  const emp = await db.one('SELECT name, role FROM employee WHERE emp_no = $1', [empNo]);
  await line.linkRoleMenu(b.line_user_id, emp.role);
  await line.push(b.line_user_id, { type: 'text', text: `${emp.name} 您好，您已是系統管理者（${ROLE_NAMES[emp.role]}）。請點下方選單開始作業。` }, { event: 'bind_approved' });
  res.json({ employee: empNo, binding: '已核准' });
}));

module.exports = router;
