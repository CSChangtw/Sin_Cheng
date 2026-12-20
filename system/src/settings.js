// 後台可調整的設定值（存在 setting 表）
const db = require('./db');
const { DEFAULT_STANDARDS } = require('../public/shared/rules');

const DEFAULTS = {
  standards: DEFAULT_STANDARDS,
  alertGroupId: null,          // 「品管異常通知」群組 ID
  alertGroupSize: 5,           // 估算推播則數用（群組人數）
  deputies: [],                // 品管主管代理人（員工編號，廠長核定）
  doseLimitL: 3.0,             // 現場加強塑劑上限（L/車），超過須回廠調整或退回
  complaintOverdueDays: 3,     // 指派後幾天未更新即每日提醒
  majorFailCount: 2,           // 當日不合格達幾車通知高層
  dailySummaryPush: true,      // 17:00 推播每日彙總（false 時改點選單查詢）
  shifts: [                    // 班別（統計用）
    { name: '早班', from: '06:00', to: '14:00' },
    { name: '中班', from: '14:00', to: '22:00' },
    { name: '夜班', from: '22:00', to: '06:00' },
  ],
};

let cache = null;
let cacheAt = 0;

async function all() {
  if (cache && Date.now() - cacheAt < 30_000) return cache;
  const rows = await db.many('SELECT key, value FROM setting');
  const s = JSON.parse(JSON.stringify(DEFAULTS));
  for (const r of rows) s[r.key] = r.value;
  s.standards = Object.assign({}, DEFAULT_STANDARDS, s.standards || {});
  cache = s;
  cacheAt = Date.now();
  return s;
}

async function set(key, value, actor) {
  if (!(key in DEFAULTS)) throw Object.assign(new Error(`未知的設定 ${key}`), { status: 400 });
  const before = (await all())[key];
  await db.query(
    `INSERT INTO setting(key, value, updated_by, updated_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [key, JSON.stringify(value), actor]
  );
  await db.query(
    `INSERT INTO audit_log(table_name, record_id, action, actor, before_data, after_data)
     VALUES ('setting', $1, 'update', $2, $3, $4)`,
    [key, actor, JSON.stringify({ value: before }), JSON.stringify({ value })]
  );
  cache = null;
}

function invalidate() { cache = null; }
module.exports = { all, set, invalidate, DEFAULTS };
