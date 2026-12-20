// Cloud Scheduler 定時工作（帶 X-Cron-Secret）
const express = require('express');
const config = require('../config');
const settings = require('../settings');
const notify = require('../notify');
const flex = require('../flex');
const reports = require('../services/reports');
const complaint = require('../services/complaint');
const { asyncH } = require('../util');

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

module.exports = router;
