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

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isInt = (v, min) => Number.isInteger(v) && v >= min;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 檢查設定值，避免存入錯誤格式後判定或通知失效 */
async function validate(key, v) {
  switch (key) {
    case 'standards': {
      if (!v || typeof v !== 'object') throw bad('判定標準格式不正確');
      const t = v.slumpTiers;
      if (!Array.isArray(t) || !t.length) throw bad('請至少設定一級坍度允差');
      let prev = -Infinity;
      t.forEach((x, i) => {
        if (!isNum(x.tol) || x.tol < 0) throw bad(`第 ${i + 1} 級允差須為 0 以上的數字`);
        const last = i === t.length - 1;
        if (last ? x.upTo != null : !isNum(x.upTo)) throw bad('坍度分級的上限須由小到大填寫，最後一級留空（代表以上）');
        if (!last && x.upTo <= prev) throw bad('坍度分級的上限須由小到大');
        if (!last) prev = x.upTo;
      });
      for (const [k, l] of [['flowTol', '坍流度允差'], ['tempMax', '溫度上限'], ['chlorideMaxRC', '氯離子上限（鋼筋）'], ['chlorideMaxPlain', '氯離子上限（無筋）']]) {
        if (!isNum(v[k]) || v[k] <= 0) throw bad(`${l}須為大於 0 的數字`);
      }
      return;
    }
    case 'deputies': {
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw bad('代理人須為員工編號清單');
      if (!v.length) return;
      const rows = await db.many('SELECT emp_no FROM employee WHERE emp_no = ANY($1) AND active', [v]);
      const missing = v.filter((x) => !rows.some((r) => r.emp_no === x));
      if (missing.length) throw bad(`查無員工編號或已停用：${missing.join('、')}`);
      return;
    }
    case 'doseLimitL': if (!isNum(v) || v < 0) throw bad('藥劑上限須為 0 以上的數字'); return;
    case 'complaintOverdueDays': if (!isInt(v, 1)) throw bad('客訴逾期天數須為 1 以上的整數'); return;
    case 'majorFailCount': if (!isInt(v, 1)) throw bad('不合格車數須為 1 以上的整數'); return;
    case 'alertGroupSize': if (!isInt(v, 1)) throw bad('群組人數須為 1 以上的整數'); return;
    case 'dailySummaryPush': if (typeof v !== 'boolean') throw bad('每日彙總設定須為是或否'); return;
    case 'alertGroupId': if (v !== null && typeof v !== 'string') throw bad('群組 ID 格式不正確'); return;
    case 'shifts':
      if (!Array.isArray(v) || !v.length || v.some((s) => !s || !s.name || !HHMM.test(s.from) || !HHMM.test(s.to))) {
        throw bad('班別須填名稱與 HH:MM 格式的起訖時間');
      }
      return;
    default: return;
  }
}

async function set(key, value, actor) {
  if (!(key in DEFAULTS)) throw bad(`未知的設定 ${key}`);
  if (key === 'deputies' && Array.isArray(value)) value = [...new Set(value.map((x) => String(x).trim()).filter(Boolean))];
  await validate(key, value);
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
