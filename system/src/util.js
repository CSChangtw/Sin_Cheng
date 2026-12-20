const config = require('./config');

const fmt = (opts) => new Intl.DateTimeFormat('zh-TW', { timeZone: config.tz, hour12: false, ...opts });
const timeF = fmt({ hour: '2-digit', minute: '2-digit' });
const dateF = new Intl.DateTimeFormat('en-CA', { timeZone: config.tz, year: 'numeric', month: '2-digit', day: '2-digit' });
const dtF = fmt({ month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

const hhmm = (d) => timeF.format(new Date(d));
const ymd = (d = new Date()) => dateF.format(new Date(d));       // 2026-12-20
const mdhm = (d) => dtF.format(new Date(d));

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

const asyncH = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const ROLE_NAMES = {
  qc: '品管人員', driver: '司機、現場人員', mixer: '拌合人員', dispatch: '調度',
  sales: '業務、客服', qc_manager: '品管主管', executive: '高層主管',
};

module.exports = { hhmm, ymd, mdhm, shiftOf, liffUrl, asyncH, ROLE_NAMES };
