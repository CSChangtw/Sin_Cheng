// 彙總與統計
const db = require('../db');
const settings = require('../settings');
const { ymd, shiftOf } = require('../util');

async function daily(date = ymd()) {
  const r = await db.one(`
    WITH i AS (SELECT * FROM qc_inspection WHERE NOT voided AND created_at::date = $1)
    SELECT
      (SELECT count(*)::int FROM shipment WHERE ship_date = $1) AS trucks,
      (SELECT count(*)::int FROM i) AS inspections,
      (SELECT count(DISTINCT ship_no)::int FROM i WHERE result <> '合格') AS fails,
      (SELECT count(*)::int FROM i WHERE result = '放行') AS released,
      (SELECT count(*)::int FROM i WHERE result = '退回') AS rejected,
      (SELECT count(*)::int FROM i WHERE result = '待決定') AS pending,
      (SELECT count(*)::int FROM site_report WHERE NOT voided AND created_at::date = $1 AND category <> '正常') AS "siteIssues",
      (SELECT count(*)::int FROM slump_adjust WHERE NOT voided AND created_at::date = $1) AS adjusts,
      (SELECT count(*)::int FROM complaint WHERE NOT voided AND status <> '結案') AS "openComplaints"`, [date]);
  return { date, ...r };
}

async function weekly(to = ymd()) {
  const from = ymd(new Date(new Date(to).getTime() - 6 * 86400_000));
  const r = await db.one(`
    WITH i AS (SELECT * FROM qc_inspection WHERE NOT voided AND created_at::date BETWEEN $1 AND $2 AND retest_of IS NULL)
    SELECT
      (SELECT count(*)::int FROM shipment WHERE ship_date BETWEEN $1 AND $2) AS trucks,
      (SELECT count(*)::int FROM i) AS n,
      (SELECT count(*)::int FROM i WHERE result = '合格') AS pass,
      (SELECT count(*)::int FROM i WHERE result <> '合格') AS fails,
      (SELECT count(*)::int FROM site_report WHERE NOT voided AND created_at::date BETWEEN $1 AND $2 AND category <> '正常') AS "siteIssues",
      (SELECT count(*)::int FROM complaint WHERE NOT voided AND created_at::date BETWEEN $1 AND $2) AS "newComplaints",
      (SELECT count(*)::int FROM complaint WHERE NOT voided AND closed_date BETWEEN $1 AND $2) AS closed,
      (SELECT count(*)::int FROM complaint WHERE NOT voided AND status <> '結案') AS "openComplaints",
      (SELECT round(avg(closed_date - created_at::date), 1) FROM complaint
        WHERE NOT voided AND closed_date BETWEEN $1 AND $2) AS "avgCloseDays"`, [from, to]);
  return { from, to, ...r, passRate: r.n ? ((r.pass / r.n) * 100).toFixed(1) : '—' };
}

/** 後台統計：合格率（配比、班別、人員）、坍度偏差趨勢、溫度與時段、客訴類別與結案天數 */
async function stats({ from, to }) {
  const s = await settings.all();
  const rows = await db.many(`
    SELECT i.id, i.created_at, i.mix_code, i.result, i.slump_design, i.slump_actual, i.temp_c, i.chloride,
           e.name AS inspector_name
      FROM qc_inspection i LEFT JOIN employee e ON e.emp_no = i.inspector
     WHERE NOT i.voided AND i.retest_of IS NULL AND i.created_at::date BETWEEN $1 AND $2
     ORDER BY i.created_at`, [from, to]);

  const group = (keyFn) => {
    const m = new Map();
    for (const r of rows) {
      const k = keyFn(r);
      const g = m.get(k) || { key: k, n: 0, pass: 0 };
      g.n++; if (r.result === '合格') g.pass++;
      m.set(k, g);
    }
    return [...m.values()].map((g) => ({ ...g, rate: +(g.pass / g.n * 100).toFixed(1) }))
      .sort((a, b) => b.n - a.n);
  };

  const byDay = new Map();
  for (const r of rows) {
    const d = ymd(r.created_at);
    const g = byDay.get(d) || { date: d, n: 0, pass: 0, devSum: 0, devN: 0, tempSum: 0 };
    g.n++; if (r.result === '合格') g.pass++;
    if (r.slump_design != null && r.slump_actual != null) { g.devSum += r.slump_actual - r.slump_design; g.devN++; }
    g.tempSum += r.temp_c;
    byDay.set(d, g);
  }
  const trend = [...byDay.values()].map((g) => ({
    date: g.date, n: g.n, rate: +(g.pass / g.n * 100).toFixed(1),
    slumpDev: g.devN ? +(g.devSum / g.devN).toFixed(2) : null, temp: +(g.tempSum / g.n).toFixed(1),
  }));

  const byHour = new Map();
  for (const r of rows) {
    const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', hour12: false }).format(r.created_at));
    const g = byHour.get(h) || { hour: h, n: 0, tempSum: 0, fail: 0 };
    g.n++; g.tempSum += r.temp_c; if (r.result !== '合格') g.fail++;
    byHour.set(h, g);
  }
  const tempByHour = [...byHour.values()].sort((a, b) => a.hour - b.hour)
    .map((g) => ({ hour: g.hour, n: g.n, temp: +(g.tempSum / g.n).toFixed(1), fail: g.fail }));

  const complaints = await db.many(`
    SELECT category, count(*)::int AS n,
           count(*) FILTER (WHERE status = '結案')::int AS closed,
           round(avg(closed_date - created_at::date) FILTER (WHERE status = '結案'), 1) AS avg_days
      FROM complaint WHERE NOT voided AND created_at::date BETWEEN $1 AND $2
     GROUP BY category ORDER BY n DESC`, [from, to]);
  const site = await db.many(`
    SELECT category, count(*)::int AS n FROM site_report
     WHERE NOT voided AND created_at::date BETWEEN $1 AND $2 GROUP BY category ORDER BY n DESC`, [from, to]);

  const total = rows.length, pass = rows.filter((r) => r.result === '合格').length;
  return {
    from, to, total, pass, rate: total ? +(pass / total * 100).toFixed(1) : null,
    byMix: group((r) => r.mix_code),
    byShift: group((r) => shiftOf(r.created_at, s.shifts)),
    byInspector: group((r) => r.inspector_name || '—'),
    trend, tempByHour, complaints, site,
  };
}

module.exports = { daily, weekly, stats };
