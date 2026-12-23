const config = require('./config');

// hourCycle h23：避免部分環境把午夜顯示成 24:05
const fmt = (opts) => new Intl.DateTimeFormat('zh-TW', { timeZone: config.tz, hourCycle: 'h23', ...opts });
const timeF = fmt({ hour: '2-digit', minute: '2-digit' });
const dateF = new Intl.DateTimeFormat('en-CA', { timeZone: config.tz, year: 'numeric', month: '2-digit', day: '2-digit' });
const dtF = fmt({ month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

const hhmm = (d) => timeF.format(new Date(d));
const ymd = (d = new Date()) => dateF.format(new Date(d));       // 2026-12-20
const mdhm = (d) => dtF.format(new Date(d));
const hourF = new Intl.DateTimeFormat('en-GB', { timeZone: config.tz, hour: '2-digit', hourCycle: 'h23' });
const hourOf = (d) => Number(hourF.format(new Date(d)));

/** 依班別設定判斷時間屬於哪一班 */
function shiftOf(d, shifts) {
  const t = hhmm(d);
  for (const s of shifts) {
    if (s.from <= s.to ? t >= s.from && t < s.to : t >= s.from || t < s.to) return s.name;
  }
  return '—';
}

function liffUrl(pathAndQuery) {
  const p = pathAndQuery.replace(/^\//, '');
  return config.liffId ? `https://liff.line.me/${config.liffId}/${p}` : `${config.baseUrl}/app/${p}`;
}

/** 卡片與訊息上的車號；同車第 2 趟以後註明車次 */
const truckLabel = (r) => `${r.truck_no || '—'}${r.trip_no > 1 ? `（第 ${r.trip_no} 車次）` : ''}`;

const asyncH = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const ROLE_NAMES = {
  qc: '品管人員', driver: '司機、現場人員', mixer: '拌合人員', dispatch: '調度',
  sales: '業務、客服', qc_manager: '品管主管', executive: '高層主管',
};

module.exports = { hhmm, ymd, mdhm, hourOf, shiftOf, liffUrl, asyncH, ROLE_NAMES, truckLabel };
